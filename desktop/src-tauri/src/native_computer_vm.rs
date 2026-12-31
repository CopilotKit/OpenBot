//! Managed Computer in an owned Linux guest: Apple Silicon under HVF, Windows x64 under WHPX.

mod app_relays;
pub(crate) mod size;

#[cfg(windows)]
pub(super) use self::windows_host::random_hex;
#[cfg(windows)]
use self::windows_host::{credential, free_port, pair, run};
#[cfg(windows)]
pub(crate) use crate::native_intelligence::recorder::RecorderEndpoint;
use crate::native_intelligence::recorder::{CarrierRoute, GuestForward};
#[cfg(windows)]
use crate::native_intelligence::recorder::{GuestRecorderRelay, GUEST_PORT};
#[cfg(unix)]
use crate::native_intelligence::{
    credential, free_port, pair, random_hex,
    recorder::{GuestRecorderRelay, RecorderEndpoint, GUEST_PORT},
    run,
};
use crate::{
    native_host_access::{self, GuestPorts, PortStream},
    native_lifecycle::{create_private, make_active, part_store, parts_problem, private_record},
    native_qemu_egress::{self, EgressCarrier},
    native_qemu_guest_ready::GuestReadiness,
    native_vnext::{NativeHost, Runtime},
};
use openbot_desktop_lib::{
    early_downloads::Progress,
    native_log,
    native_part_progress::{self, Part, Phase, Step},
    native_parts::{Counted, DeliveryError, PartKind, PartStore, ReadyPart, VerifyContext},
    native_vnext_process::{Launch, OwnedChild},
    problem::Problem,
};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
#[cfg(unix)]
use std::os::unix::{
    fs::{MetadataExt, PermissionsExt},
    net::UnixStream,
};
use std::{
    ffi::OsString,
    fs,
    io::{self, BufRead, BufReader, Read, Write},
    net::{Ipv4Addr, TcpListener},
    path::{Path, PathBuf},
    process::Command,
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Mutex,
    },
    thread,
    time::{Duration, Instant},
};
use tokio::{sync::oneshot, task::JoinSet};
use uuid::Uuid;
use zeroize::Zeroizing;

const READY: &str = "/health/working";
#[cfg(unix)]
const QMP_SOCKET: &str = "monitor.sock";
/// Windows: the run directory's AF_UNIX sockets QEMU listens on. Short names, because the whole
/// path must fit `sun_path`: QMP, the folder-share agent's control port, and `p<n>.sock` for each
/// hot-plugged share port.
const WINDOWS_QMP_SOCKET: &str = "qmp.sock";
const WINDOWS_SHARE_SOCKET: &str = "share.sock";
/// The longest hot-plugged share socket name the length check allows for (`p` and a u32).
const WINDOWS_PLUG_SOCKET_MAX: &str = "p4294967295.sock";
/// Windows `sun_path`, its terminating NUL included (`native_vnext_process::UNIX_PATH_BYTES`).
const WINDOWS_UNIX_PATH_BYTES: usize = 108;
const GUEST_POLICY_MARKER: &str = "computer-vm/guest-policy-runtime";
const GUEST_POLICY_VERSION: &[u8] = b"stock-qemu-egress-v1\n";
// Sparse: the data disk only holds what the stock workspace and browser profiles write.
const DATA_DISK_SIZE: &str = "16G";
/// The governed egress NIC, pinned to its own PCI slot. The guest image's cloud-init netplan
/// renames the primary NIC (QEMU's default MAC) to `enp0s4` at boot. Left to the default slot
/// order, the egress NIC sat in slot 4 and so was briefly `enp0s4` itself, until its own link file
/// renamed it `openbot-egress`. When udev handled the primary NIC first, its rename failed with
/// "File exists", the primary NIC never got its address, and the Computer's port forward never
/// answered ("native sidecar did not become ready"). Slot 0x10 is never `enp0s4`, and the egress
/// NIC is still found by its MAC.
const EGRESS_NIC: &str = "virtio-net-pci,netdev=egress,mac=52:54:00:51:13:fa,romfile=,addr=0x10";
/// The guest's virtio-serial bus, on every boot: the governed readiness port, the folder-share
/// agent's control port, and each folder operation's hot-plugged share port.
const VIRTIO_SERIAL_BUS: &str = "virtio-serial-pci,id=guest-policy-bus";
/// The name the guest image's netplan gives the primary NIC.
#[cfg(test)]
const PRIMARY_NIC_NAME: &str = "enp0s4";

#[cfg(unix)]
mod host {
    pub(super) const QEMU: &str = "computer-vm/bin/qemu-system-aarch64";
    pub(super) const QEMU_IMG: &str = "computer-vm/bin/qemu-img";
    pub(super) const FIRMWARE: &str = "computer-vm/share/edk2-aarch64-code.fd";
    pub(super) const VARIABLES: &str = "computer-vm/share/edk2-arm-vars.fd";
    pub(super) const RESOURCE_DIRECTORIES: &[&str] =
        &["computer-vm/bin", "computer-vm/lib", "computer-vm/share"];
    pub(super) const MACHINE: [&str; 4] = ["-machine", "virt,accel=hvf", "-cpu", "host"];
}

#[cfg(windows)]
mod host {
    pub(super) const QEMU: &str = "computer-vm/bin/qemu-system-x86_64.exe";
    pub(super) const QEMU_IMG: &str = "computer-vm/bin/qemu-img.exe";
    pub(super) const FIRMWARE: &str = "computer-vm/share/edk2-x86_64-code.fd";
    pub(super) const VARIABLES: &str = "computer-vm/share/edk2-i386-vars.fd";
    // Windows QEMU keeps its DLLs beside the executables.
    pub(super) const RESOURCE_DIRECTORIES: &[&str] = &["computer-vm/bin", "computer-vm/share"];
    // SSE4.2 is the stock Computer's floor; Nehalem is the oldest model WHPX exposes with it.
    pub(super) const MACHINE: [&str; 4] = ["-machine", "q35,accel=whpx", "-cpu", "Nehalem-v1"];
}

/// Where the Computer's system image comes from: bundled in the app, or downloaded into the
/// installation's verified guest cache (by Start on a cache miss, or by an update check).
enum GuestSource {
    Bundled,
    Delivered,
}

pub(super) struct ManagedComputer {
    child: Arc<Mutex<OwnedChild>>,
    listener: Option<ComputerListener>,
    egress: Option<Mutex<EgressCarrier>>,
    _recorder: Option<GuestRecorderRelay>,
    scratch: Scratch,
    stopped: bool,
    /// One set per running guest, so every broker shares its one control connection and monitor.
    ports: Arc<ComputerPorts>,
    /// The picked engine's settings disk and relay: taken by `stop` only once QEMU has ended.
    engine: Option<EngineAttached>,
}

/// The picked engine, when it runs in the guest from its own image (every engine but LangGraph's).
pub(super) struct EngineLaunch {
    /// The image flattened to one tar (`native_engine_image::ensure_engine_tar`).
    pub(super) tar: PathBuf,
    /// The engine's port in the guest, from `shared/harnesses.json` (4200-4299).
    pub(super) guest_port: u16,
    /// This start's settings document for the guest (`native_engine_config`).
    pub(super) document: zeroize::Zeroizing<Vec<u8>>,
    /// The server's port on 127.0.0.1, which the engine's relay reaches.
    pub(super) server_port: u16,
}

struct EngineAttached {
    host_port: u16,
    config: crate::native_engine_config::EngineConfig,
    _relay: crate::native_engine_relay::EngineRelay,
}

/// How this host's guest reaches the engine's relay: a Unix socket in the run's scratch folder on
/// the Mac (slirp's guestfwd); on Windows the governed carrier, to a token-checked loopback port.
type RelayStart =
    fn(&Path, u16) -> io::Result<(crate::native_engine_relay::EngineRelay, GuestForward)>;

#[cfg(unix)]
const ENGINE_RELAY: RelayStart = |scratch, server_port| {
    crate::native_engine_relay::EngineRelay::start(&scratch.join("engine-relay"), server_port)
};

#[cfg_attr(unix, allow(dead_code))]
const CARRIED_ENGINE_RELAY: RelayStart =
    |_scratch, server_port| crate::native_engine_relay::EngineRelay::start_carried(server_port);

#[cfg(windows)]
const ENGINE_RELAY: RelayStart = CARRIED_ENGINE_RELAY;

/// A relay's forward: slirp's guestfwd joins the primary network's options; a carrier route goes
/// to the governed carrier, which must take it (`carry_guest_relays`).
fn split_forward(forward: GuestForward) -> (Option<String>, Option<CarrierRoute>) {
    match forward {
        GuestForward::Netdev(forward) => (Some(forward), None),
        GuestForward::Carrier(route) => (None, Some(route)),
    }
}

/// The engine's QEMU arguments, its forwards on the primary network (the host's forward to the
/// engine's port, on 127.0.0.1 only, and on the Mac the guest's one way out, to the relay), and on
/// Windows the carrier's route to the relay (`relay`).
#[allow(clippy::type_complexity)]
fn attach_engine(
    state: &Path,
    scratch: &Path,
    engine: EngineLaunch,
    relay: RelayStart,
) -> Result<
    (
        EngineAttached,
        Vec<String>,
        Vec<OsString>,
        Option<CarrierRoute>,
    ),
    Problem,
> {
    if !(4200..=4299).contains(&engine.guest_port) {
        return Err(problem("The engine's port is outside 4200-4299."));
    }
    if !fs::symlink_metadata(&engine.tar)
        .map_err(problem)?
        .file_type()
        .is_file()
    {
        return Err(problem("The engine's image is not a file."));
    }
    let config = crate::native_engine_config::EngineConfig::write(state, &engine.document)?;
    let host_port = free_port()?;
    let (relay, relay_forward) = relay(scratch, engine.server_port)
        .map_err(|error| problem(format!("Start the engine's relay: {error}")))?;
    let (relay_forward, route) = split_forward(relay_forward);
    let mut args = vec![
        "-drive".into(),
        drive("if=none,id=engine,format=raw,readonly=on", &engine.tar)?,
        "-device".into(),
        "virtio-blk-pci,drive=engine,serial=openbot-engine-v1".into(),
    ];
    args.extend(config.drive_args()?);
    let mut forwards = vec![format!(
        "hostfwd=tcp:127.0.0.1:{host_port}-:{}",
        engine.guest_port
    )];
    forwards.extend(relay_forward);
    Ok((
        EngineAttached {
            host_port,
            config,
            _relay: relay,
        },
        forwards,
        args,
        route,
    ))
}

impl ManagedComputer {
    /// Launch the Computer from `profile`, the runtime this Start launched from. A runtime without
    /// a bundled image takes it from this build's parts store (`select_guest`). Tests only: a Start
    /// uses `launch_relaying`.
    #[cfg(test)]
    pub(super) fn launch(
        profile: &Runtime,
        root: &Path,
        token: &str,
        recorder: Option<&RecorderEndpoint>,
    ) -> Result<Self, Problem> {
        Self::launch_on(None, profile, root, token, recorder)
    }

    /// As `launch`, with the Bot's browser able to open the app at its own address: each of
    /// `app_ports` is relayed from the guest's 127.0.0.1 to the same port on this computer
    /// (`app_relays`).
    /// With `engine`, the picked engine runs in the guest from its own image.
    pub(super) fn launch_relaying(
        profile: &Runtime,
        root: &Path,
        token: &str,
        recorder: Option<&RecorderEndpoint>,
        app_ports: &[u16],
        engine: Option<EngineLaunch>,
    ) -> Result<Self, Problem> {
        Self::launch_with(None, profile, root, token, recorder, app_ports, engine)
    }

    /// As `launch`, with the parts store of `native` (tests) in place of this build's.
    #[cfg(test)]
    pub(super) fn launch_on(
        native: Option<&NativeHost>,
        profile: &Runtime,
        root: &Path,
        token: &str,
        recorder: Option<&RecorderEndpoint>,
    ) -> Result<Self, Problem> {
        Self::launch_with(native, profile, root, token, recorder, &[], None)
    }

    fn launch_with(
        native: Option<&NativeHost>,
        profile: &Runtime,
        root: &Path,
        token: &str,
        recorder: Option<&RecorderEndpoint>,
        app_ports: &[u16],
        engine: Option<EngineLaunch>,
    ) -> Result<Self, Problem> {
        // The setup window's step: the image downloaded, checked and installed (`Part::Guest`).
        native_part_progress::step(Step::ComputerParts);
        let qemu = profile.verified_resource(host::QEMU, true)?;
        let image_tool = profile.verified_resource(host::QEMU_IMG, true)?;
        let firmware = profile.verified_resource(host::FIRMWARE, false)?;
        let variables = profile.verified_resource(host::VARIABLES, false)?;
        let (kind, source, base_digest) = if profile.declares_resource("computer-vm/base.qcow2")? {
            let (source, digest) =
                profile.verified_resource_with_digest("computer-vm/base.qcow2", false)?;
            (GuestSource::Bundled, source, digest)
        } else {
            let built;
            let native = match native {
                Some(native) => native,
                None => {
                    built = NativeHost::from_build()?
                        .ok_or_else(|| problem("This build has no native parts policy."))?;
                    &built
                }
            };
            let image = select_guest(native, profile, &image_tool, root)?;
            log::info!(
                "[guest] starting the Computer image sequence {} ({})",
                image.sequence,
                image.identity
            );
            (GuestSource::Delivered, image.path, image.identity)
        };
        for directory in host::RESOURCE_DIRECTORIES {
            profile.verify_resource_directory(directory)?;
        }
        let governed = profile.declares_resource(GUEST_POLICY_MARKER)?;
        if governed != profile.declares_resource(native_qemu_egress::RESOURCE)? {
            return Err(problem(
                "The native bundle must pair its guest policy and QEMU egress carrier.",
            ));
        }
        let carrier_executable = if governed {
            let marker = profile.verified_resource(GUEST_POLICY_MARKER, false)?;
            if fs::read(marker).map_err(problem)? != GUEST_POLICY_VERSION {
                return Err(problem(
                    "The native bundle has an unsupported QEMU guest policy.",
                ));
            }
            let carrier = profile.verified_resource(native_qemu_egress::RESOURCE, true)?;
            // Windows starts its programs from a plain path, never a `\\?\` one (see `plain`).
            Some(plain(&carrier))
        } else {
            None
        };
        if token.len() != 64 || !token.bytes().all(|byte| byte.is_ascii_hexdigit()) {
            return Err(problem(
                "The installation's Computer credential is invalid.",
            ));
        }
        let state = root.join("computer-vm");
        create_private(&state, true)?;
        if !safe_directory(&state).map_err(problem)? {
            return Err(problem("Unsafe managed Computer state directory."));
        }
        let base = prepare_base(&state, &source, &base_digest)?;
        // A delivered guest gets its own root overlay per verified image, and keeps the stock
        // workspace and browser profiles on a separate data disk that outlives the image.
        let (disk, initialized, data) = match kind {
            GuestSource::Bundled => (
                prepare_disk(&state, &image_tool, &base, "state.qcow2")?,
                state.join("initialized"),
                bundled_data_disk(&state, &image_tool)?,
            ),
            GuestSource::Delivered => {
                let root = format!("root-{base_digest}.qcow2");
                let initialized = state.join(format!("root-{base_digest}.initialized"));
                drop_unrecorded_root(&state, &root, &initialized)?;
                let data = prepare_data_disk(&state, &image_tool)?;
                (
                    prepare_disk(&state, &image_tool, &base, &root)?,
                    initialized,
                    Some(data),
                )
            }
        };
        // The image is checked and in place: the setup page says the Computer is starting, with the
        // time it has taken (the boot says nothing of how far it has got).
        native_part_progress::step(Step::Computer);
        // Mac (HVF): the Computer's own persistent firmware variables, a pflash unit. Windows (WHPX)
        // never makes or reads this file: it boots from `WHPX_BIOS`, built from the shipped
        // variables, whose variables don't persist (WHPX can't run pflash firmware).
        let vars = state.join("firmware-vars.fd");
        #[cfg(unix)]
        prepare_firmware_vars(&state, &vars, &variables)?;
        #[cfg(unix)]
        let scratch = Scratch::new()?;
        // Windows: the VM's control sockets live in the per-run directory, so it is created fresh,
        // with a protected owner-only DACL read back before use, in the machine's program data
        // folder, whose short path leaves room for them under any profile folder name.
        #[cfg(windows)]
        let scratch = {
            windows_host::require_unix_sockets()?;
            Scratch::for_sockets(root)?
        };
        let pending_egress = carrier_executable
            .as_deref()
            .map(|executable| {
                let readiness = GuestReadiness::listen(&scratch.0)?;
                let carrier = EgressCarrier::launch(executable, &scratch.0)?;
                Ok::<_, io::Error>((carrier, readiness))
            })
            .transpose()
            .map_err(|error| problem(format!("Prepare governed QEMU egress: {error}")))?;
        let boot_seed = !private_file_exists(&initialized)?;
        let recorder_configuration = recorder_record(&initialized);
        recorder_seeded(&recorder_configuration, recorder.is_some(), boot_seed)?;
        let guest_recorder = recorder
            .map(|endpoint| GuestRecorderRelay::start(endpoint, &scratch.0.join("recorder-sock")))
            .transpose()
            .map_err(problem)?;
        let relays_marker = app_relays::marker(&initialized);
        let relays = app_relays::ports(
            app_ports,
            governed,
            boot_seed || private_file_exists(&relays_marker)?,
        );
        if boot_seed {
            let instance = credential(root, "NATIVE_OPENBOT_COMPUTER_INSTANCE", random_hex)?;
            if instance.len() != 64 || !instance.bytes().all(|byte| byte.is_ascii_hexdigit()) {
                return Err(problem(
                    "The managed Computer installation identifier is invalid.",
                ));
            }
            scratch.seed(token, &instance, guest_recorder.is_some(), governed)?;
        }
        // The engine's settings disk, its relay to the server and its host forward. Declared before
        // the QEMU child, so a failed start ends QEMU before the settings file goes.
        let engine = engine
            .map(|engine| attach_engine(&state, &scratch.0, engine, ENGINE_RELAY))
            .transpose()?;
        let port = free_port()?;
        // On Windows the guest's Recorder and engine relays are the carrier's routes, never a
        // guestfwd (whose `cmd:` can't start there); the Start fails without the carrier.
        let (guest_recorder, recorder_route) = match guest_recorder {
            Some((relay, forward)) => {
                let (forward, route) = split_forward(forward);
                (Some((relay, forward)), route)
            }
            None => (None, None),
        };
        let mut guest_routes: Vec<CarrierRoute> = recorder_route.into_iter().collect();
        if let Some((_, _, _, Some(route))) = &engine {
            guest_routes.push(route.clone());
        }
        if !guest_routes.is_empty() && pending_egress.is_none() {
            return Err(problem(
                "The guest's Recorder and engine relays need the governed QEMU carrier, which this runtime does not have.",
            ));
        }
        let mut extras: Vec<&str> = Vec::new();
        if let Some((_, Some(forward))) = &guest_recorder {
            extras.push(forward);
        }
        if let Some((_, forwards, _, _)) = &engine {
            extras.extend(forwards.iter().map(String::as_str));
        }
        let extras = extras.join(",");
        let network = primary_network(port, (!extras.is_empty()).then_some(extras.as_str()));
        let mut args: Vec<OsString> = host::MACHINE.into_iter().map(OsString::from).collect();
        // Sized from this computer, as Regular sizes its Podman machine, or as the person resized it.
        let size = size::chosen(root);
        args.extend([
            "-smp".into(),
            size.cpus.to_string().into(),
            "-m".into(),
            size.memory_mib.to_string().into(),
        ]);
        args.extend(
            [
                "-display",
                "none",
                "-monitor",
                "none",
                // The guest's console, with QEMU's own words, goes to the Agent Computer's log.
                "-serial",
                "stdio",
                "-nodefaults",
            ]
            .into_iter()
            .map(OsString::from),
        );
        // Windows: the private Job Object ends QEMU with Desktop, and QMP is an AF_UNIX socket in the
        // private run directory, as on the Mac.
        #[cfg(unix)]
        args.extend(
            [
                "-run-with",
                "exit-with-parent=on",
                "-qmp",
                "unix:monitor.sock,server=on,wait=off",
            ]
            .into_iter()
            .map(OsString::from),
        );
        #[cfg(windows)]
        let [qmp_flag, qmp, share_flag, share] =
            windows_control_args(&plain(&scratch.0).to_string_lossy()).map_err(problem)?;
        #[cfg(windows)]
        args.extend(["-no-user-config".into(), qmp_flag.into(), qmp.into()]);
        args.extend(
            [
                "-device",
                "virtio-blk-pci,drive=primary,bootindex=0",
                "-device",
                "virtio-net-pci,netdev=network,romfile=",
            ]
            .into_iter()
            .map(OsString::from),
        );
        let whpx_bios = state.join(WHPX_BIOS);
        #[cfg(windows)]
        write_whpx_bios(&whpx_bios, &variables, &firmware)?;
        args.extend(firmware_args(cfg!(windows), &firmware, &vars, &whpx_bios)?);
        args.extend([
            "-drive".into(),
            drive("if=none,id=primary,format=qcow2", &disk)?,
            "-netdev".into(),
            network.into(),
        ]);
        if let Some((data, initialized)) = &data {
            // The sealed guest formats the disk only when it carries the initialization serial.
            let serial = if *initialized {
                "openbot-data-v1"
            } else {
                "openbot-init-v1"
            };
            args.extend([
                "-drive".into(),
                drive("if=none,id=data,format=qcow2", data)?,
                "-device".into(),
                format!("virtio-blk-pci,drive=data,serial={serial}").into(),
            ]);
        }
        if let Some((_, _, engine_args, _)) = &engine {
            args.extend(engine_args.iter().cloned());
        }
        if let Some((_carrier, readiness)) = &pending_egress {
            #[cfg(unix)]
            let (egress_address, ready_chardev) = {
                let ready_socket = readiness
                    .socket_path()
                    .file_name()
                    .and_then(|socket| socket.to_str())
                    .ok_or_else(|| problem("Invalid QEMU guest readiness socket."))?;
                (
                    format!("addr.type=unix,addr.path={}", native_qemu_egress::SOCKET),
                    format!("socket,id=guestready,path={ready_socket},server=off"),
                )
            };
            #[cfg(windows)]
            let (egress_address, ready_chardev) = (
                format!(
                    "addr.type=inet,addr.host=127.0.0.1,addr.port={}",
                    _carrier.port()
                ),
                format!(
                    "socket,id=guestready,host=127.0.0.1,port={},server=off",
                    readiness.port()
                ),
            );
            args.extend([
                "-netdev".into(),
                format!("stream,id=egress,server=off,{egress_address}").into(),
                "-device".into(),
                EGRESS_NIC.into(),
                "-device".into(),
                VIRTIO_SERIAL_BUS.into(),
                "-chardev".into(),
                ready_chardev.into(),
                "-device".into(),
                "virtserialport,bus=guest-policy-bus.0,chardev=guestready,name=openbot-vnext.ready"
                    .into(),
            ]);
        } else {
            // Every boot has the bus: the folder share's ports are plugged into it while the guest
            // runs (`native_host_access`).
            args.extend(["-device".into(), VIRTIO_SERIAL_BUS.into()]);
        }
        // The folder-share agent's control port (`native_host_access`): QEMU listens, Desktop
        // connects. A guest without the agent never opens it.
        #[cfg(unix)]
        let (share_flag, share) = (
            "-chardev",
            format!(
                "socket,id=hostshare,path={},server=on,wait=off",
                native_host_access::CONTROL_SOCKET
            ),
        );
        args.extend([
            share_flag.into(),
            share.into(),
            "-device".into(),
            format!(
                "virtserialport,bus=guest-policy-bus.0,chardev=hostshare,name={}",
                native_host_access::GUEST_AGENT_PORT
            )
            .into(),
        ]);
        // The app ports for the guest's relay unit, on the same bus (`app_relays`).
        let mut port_list = app_relays::PortList::listen(&scratch.0, &relays)
            .map_err(|error| problem(format!("Prepare the app relays: {error}")))?;
        if let Some(port_list) = &port_list {
            args.extend(port_list.arguments());
        }
        if boot_seed {
            args.extend([
                "-device".into(),
                "virtio-scsi-pci,id=seed-bus".into(),
                "-drive".into(),
                drive(
                    "if=none,id=seed,format=raw,media=cdrom,readonly=on",
                    &scratch.0.join("seed.iso"),
                )?,
                "-device".into(),
                "scsi-cd,drive=seed,id=seed-device,bus=seed-bus.0".into(),
            ]);
        }
        #[cfg(unix)]
        let environment = [pair("HOME", &state)];
        // Winsock needs SystemRoot; nothing else of the caller's environment reaches QEMU.
        #[cfg(windows)]
        let environment = [
            pair(
                "SystemRoot",
                std::env::var_os("SystemRoot").unwrap_or_default(),
            ),
            pair("TEMP", plain(&scratch.0)),
            pair("TMP", plain(&scratch.0)),
        ];
        // Windows QEMU finds its own files beside a plain executable path, never a `\\?\` one,
        // and runs from a plain working directory: a Start root is canonical, so `\\?\`.
        let qemu = plain(&qemu);
        let directory = plain(&scratch.0);
        let log = native_log::Log::open(root, native_log::Part::Computer).map_err(problem)?;
        let from = log.end();
        let spec = Launch {
            executable: &qemu,
            directory: &directory,
            args: &args,
            env: &environment,
            port,
            health_path: READY,
            timeout: boot_limit(boot_seed),
            log: Some(&log),
        };
        // The loopback port the stock Computer must hold: the Recorder's. The app relays' ports
        // are allowed, not required: a guest that never reads its list starts without them.
        let recorder_ports: Vec<u16> = guest_recorder.iter().map(|_| GUEST_PORT).collect();
        let (child, egress) = if let Some((mut carrier, readiness)) = pending_egress {
            let (child, verified) =
                OwnedChild::launch_with_vm_registration(spec, |pid, deadline| {
                    // The one host relay (qemu-egress), open only for these ports.
                    carrier.relay_host_ports(&relays);
                    carrier.carry_guest_relays(std::mem::take(&mut guest_routes))?;
                    carrier.expect_owned_qemu(pid)?;
                    carrier.wait_for_link(deadline.min(Instant::now() + LINK_LIMIT))?;
                    if let Some(port_list) = port_list.take() {
                        if let Err(error) = port_list.deliver(pid, deadline) {
                            log::warn!("[guest] the Bot's browser has no app relay: {error}");
                        }
                    }
                    readiness.verify(pid, deadline, &recorder_ports, &relays)
                })
                .map_err(|error| start_problem("Verify governed QEMU guest", error, &log, from))?;
            (child, Some((carrier, verified)))
        } else {
            let child = OwnedChild::launch(spec)
                .map_err(|error| start_problem("Guest health", error, &log, from))?;
            (child, None)
        };
        let child = Arc::new(Mutex::new(child));
        let ports = Arc::new(ComputerPorts {
            child: Arc::clone(&child),
            scratch: scratch.0.clone(),
            monitor: Mutex::new(()),
            agent: Mutex::new(None),
            #[cfg(windows)]
            plugged: AtomicU64::new(0),
        });
        let mut managed = Self {
            child,
            listener: None,
            egress: None,
            _recorder: guest_recorder.map(|(relay, _)| relay),
            scratch,
            stopped: false,
            ports,
            engine: engine.map(|(attached, _, _, _)| attached),
        };
        {
            let mut child = managed
                .child
                .lock()
                .map_err(|_| problem("Computer ownership was interrupted."))?;
            let denied = check_access(&mut child, None)?;
            let authorized = check_access(&mut child, Some(token))?;
            if denied != 401 || authorized != 404 {
                return Err(problem(format!(
                    "Computer credential checks returned {denied}/{authorized} instead of 401/404."
                )));
            }
        }
        if boot_seed {
            let mut monitor = {
                let mut child = managed
                    .child
                    .lock()
                    .map_err(|_| problem("Computer ownership was interrupted."))?;
                open_monitor(&managed.scratch.0, &mut child)
            }
            .map_err(|error| problem(format!("Open the guest monitor: {error}")))?;
            monitor
                .command("eject", json!({"id": "seed-device", "force": true}))
                .map_err(|error| problem(format!("Eject the initialization media: {error}")))?;
            let drives = monitor.command("query-block", json!({})).map_err(problem)?;
            let ejected = drives.as_array().is_some_and(|drives| {
                drives.iter().any(|drive| {
                    drive["qdev"] == "seed-device"
                        && drive["removable"] == true
                        && drive.get("inserted").is_none()
                })
            });
            if !ejected {
                return Err(problem(
                    "The Computer initialization media remained attached.",
                ));
            }
            fs::remove_file(managed.scratch.0.join("seed.iso")).map_err(problem)?;
            // This root's seed holds the relay unit (`app_relays::seed`), so later Starts relay too.
            record_first_boot(
                &recorder_configuration,
                recorder.is_some(),
                &relays_marker,
                governed,
                &initialized,
            )?;
        }
        if let Some((data, false)) = &data {
            private_record(&data_marker(data))?
                .sync_all()
                .map_err(problem)?;
        }
        managed.settle_engine_config(&state)?;
        managed.listener = Some(ComputerListener::start(Arc::clone(&managed.child))?);
        if let Some((mut carrier, verified)) = egress {
            carrier
                .admit_after_guest_policy(verified.pid())
                .map_err(|error| problem(format!("Admit governed QEMU guest: {error}")))?;
            managed.egress = Some(Mutex::new(carrier));
        }
        Ok(managed)
    }

    /// This QEMU is up and holds the Computer's disks, so no earlier QEMU of this state is alive:
    /// the settings files earlier starts left behind go now (a failure is logged, never blocks the
    /// start). This start's own goes too on macOS, once QEMU's monitor shows it holds the file
    /// read-only; on Windows it goes when QEMU has ended (`stop`).
    fn settle_engine_config(&mut self, state: &Path) -> Result<(), Problem> {
        if let Some(engine) = &mut self.engine {
            let path = engine.config.path().to_path_buf();
            let mut child = self
                .child
                .lock()
                .map_err(|_| problem("Computer ownership was interrupted."))?;
            let drives = open_monitor(&self.scratch.0, &mut child)
                .and_then(|mut monitor| monitor.command("query-block", json!({})))
                .map_err(|error| problem(format!("Read the guest monitor's disks: {error}")))?;
            if !holds_read_only(&drives, "enginecfg", &path) {
                return Err(problem("QEMU does not hold the engine's settings disk."));
            }
            #[cfg(unix)]
            engine.config.release_after_open()?;
        }
        let keep = self
            .engine
            .as_ref()
            .filter(|_| cfg!(windows))
            .map(|engine| engine.config.path().to_path_buf());
        if let Err(error) = crate::native_engine_config::EngineConfig::sweep(state, keep.as_deref())
        {
            log::warn!(
                "[engine] an earlier start's settings file was not removed: {}",
                error.detail.unwrap_or(error.said)
            );
        }
        Ok(())
    }

    /// Where the host reaches the picked engine: its forward on 127.0.0.1.
    pub(super) fn engine_origin(&self) -> Option<String> {
        self.engine
            .as_ref()
            .map(|engine| format!("http://127.0.0.1:{}", engine.host_port))
    }

    pub(super) fn origin(&self) -> String {
        format!("http://127.0.0.1:{}", self.listener.as_ref().unwrap().port)
    }

    pub(super) fn prove(&self, token: &str) -> Result<(), Problem> {
        if !self
            .listener
            .as_ref()
            .and_then(|listener| listener.worker.as_ref())
            .is_some_and(|worker| !worker.is_finished())
        {
            return Err(unavailable(
                "The managed Computer listener is no longer accepting connections.",
            ));
        }
        if let Some(carrier) = &self.egress {
            carrier
                .lock()
                .map_err(|_| unavailable("QEMU carrier ownership was interrupted."))?
                .prove_admitted()
                .map_err(|error| unavailable(error.to_string()))?;
        }
        let mut child = self
            .child
            .lock()
            .map_err(|_| unavailable("Computer ownership was interrupted."))?;
        let status = check_access(&mut child, Some(token))
            .map_err(|error| unavailable(error.detail.unwrap_or(error.said)))?;
        if status != 404 {
            return Err(unavailable(format!(
                "The owned Computer probe returned HTTP {status} instead of 404."
            )));
        }
        Ok(())
    }

    /// The running guest's monitor and serial ports, for the folder share (`native_host_access`).
    pub(super) fn ports(&self) -> Arc<dyn GuestPorts> {
        Arc::clone(&self.ports) as Arc<dyn GuestPorts>
    }

    /**
    From now on QEMU counts what is written to the data disk (the Bots' files and browser profiles),
    in a dirty bitmap of its own (`move_look::WRITES_BITMAP`), kept in QEMU's memory only: a guest
    started again has none, so its writes can't be counted. A count left from an earlier move in
    this guest starts again from zero.
    */
    pub(super) fn count_data_writes(&self) -> Result<(), String> {
        let bitmap = json!({"node": "data", "name": openbot_desktop_lib::move_look::WRITES_BITMAP});
        let _ = self.ports.qmp("block-dirty-bitmap-remove", bitmap.clone());
        self.ports
            .qmp("block-dirty-bitmap-add", bitmap)
            .map(|_| ())
            .map_err(|error| format!("the Computer's disk can't count its writes: {error}"))
    }

    /**
    The Computer ended in the guest, the Bots' programs with it, and the data disk written through
    there (`native_host_access::settle_data_disk`); then how many blocks were written to the data
    disk since `count_data_writes`; then the guest shut down as Stop shuts it down, whose own writes
    come after the count. Err when the disk's settling isn't confirmed or the count can't be read:
    the guest shuts down all the same.
    */
    pub(super) fn end_counting_data_writes(&mut self) -> Result<u64, String> {
        let counted = native_host_access::settle_data_disk(self.ports())
            .and_then(|()| {
                self.ports
                    .qmp("query-block", json!({}))
                    .map_err(|error| format!("the Computer's disk couldn't be asked: {error}"))
            })
            .and_then(|drives| openbot_desktop_lib::move_look::writes_in(&drives, "data"));
        if let Err(problem) = self.stop() {
            log::warn!(
                "[stop] the managed Computer did not end after the move's look: {}",
                problem.said
            );
        }
        counted
    }

    /// Its QEMU's process id, while this run owns it; Err when it can't be asked.
    pub(super) fn qemu_pid(&self) -> Result<u32, String> {
        let child = self
            .child
            .lock()
            .map_err(|_| "the Computer's process can't be asked".to_owned())?;
        #[cfg(unix)]
        let pid = child.id();
        #[cfg(windows)]
        let pid = child.pid();
        Ok(pid)
    }

    pub(super) fn stop(&mut self) -> Result<(), Problem> {
        if self.stopped {
            return Ok(());
        }
        self.listener.take();
        if let Some(carrier) = self.egress.take() {
            let mut carrier = carrier
                .into_inner()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if let Err(error) = carrier.stop() {
                log::warn!("[stop] the managed QEMU egress carrier did not stop cleanly: {error}");
            }
        }
        let mut child = self
            .child
            .lock()
            .map_err(|_| problem("Computer ownership was interrupted."))?;
        if !child.wait_for_exit(Duration::ZERO).map_err(problem)? {
            let requested = open_monitor(&self.scratch.0, &mut child)
                .and_then(|mut monitor| monitor.command("system_powerdown", json!({})));
            if requested.is_err()
                || !child
                    .wait_for_exit(Duration::from_secs(35))
                    .map_err(problem)?
            {
                child.stop().map_err(problem)?;
                log::warn!("[stop] the managed Computer required an immediate stop");
            }
        }
        // QEMU has ended: the engine's settings file and relay go now, never before.
        self.engine.take();
        self.stopped = true;
        Ok(())
    }
}

impl Drop for ManagedComputer {
    fn drop(&mut self) {
        if self.stop().is_err() {
            // QEMU may still run: its settings file stays for the next start's sweep.
            if let Some(engine) = self.engine.take() {
                std::mem::forget(engine.config);
            }
        }
    }
}

/// Whether QEMU's `query-block` answer shows drive `id` inserted, read-only, from `file`.
fn holds_read_only(drives: &serde_json::Value, id: &str, file: &Path) -> bool {
    let file = plain(file);
    drives.as_array().is_some_and(|drives| {
        drives.iter().any(|drive| {
            drive["device"] == id
                && drive["inserted"]["ro"] == true
                && drive["inserted"]["file"].as_str() == file.to_str()
        })
    })
}

fn drive(options: &str, file: &Path) -> Result<OsString, Problem> {
    let file = plain(file);
    let path = file
        .to_str()
        .ok_or_else(|| problem("Invalid managed Computer file path."))?;
    Ok(format!("{options},file={}", path.replace(',', ",,")).into())
}

/// Windows' firmware file: the shipped variables followed by the shipped code, the OVMF.fd layout.
/// Under WHPX, QEMU aborts on any pflash firmware ("WHPX: Failed to emulate MMIO access"), and the
/// same bytes boot when loaded with `-bios`. As `-bios` the variable store is read-only ROM, so on
/// Windows the firmware's variables live in memory and don't persist between boots; the guest boots
/// by the removable-media fallback path.
const WHPX_BIOS: &str = "firmware-whpx.fd";
/// The size QEMU loads as `-bios` here: the 4 MiB OVMF.fd image.
const WHPX_BIOS_SIZE: u64 = 4 * 1024 * 1024;

/// QEMU's firmware arguments: `-L` and the shipped UEFI firmware. The Mac maps it as pflash units
/// with the Computer's own variables copy; Windows loads the combined `whpx_bios` (see `WHPX_BIOS`).
fn firmware_args(
    windows: bool,
    firmware: &Path,
    vars: &Path,
    whpx_bios: &Path,
) -> Result<Vec<OsString>, Problem> {
    let mut args = vec![
        "-L".into(),
        plain(firmware.parent().unwrap()).into_os_string(),
    ];
    if windows {
        args.extend(["-bios".into(), plain(whpx_bios).into_os_string()]);
    } else {
        args.extend([
            "-drive".into(),
            drive("if=pflash,format=raw,readonly=on", firmware)?,
            "-drive".into(),
            drive("if=pflash,format=raw", vars)?,
        ]);
    }
    Ok(args)
}

/// The Mac's `vars` copy of the shipped `variables`, made once and kept between boots.
#[cfg(unix)]
fn prepare_firmware_vars(state: &Path, vars: &Path, variables: &Path) -> Result<(), Problem> {
    if !private_file_exists(vars)? {
        let staged = Scratch::new_in(state)?;
        let path = staged.0.join("firmware-vars.fd");
        let mut source = fs::File::open(variables).map_err(problem)?;
        let mut destination = private_record(&path)?;
        io::copy(&mut source, &mut destination).map_err(problem)?;
        destination.sync_all().map_err(problem)?;
        fs::rename(path, vars).map_err(problem)?;
    }
    if fs::metadata(vars).map_err(problem)?.len() != fs::metadata(variables).map_err(problem)?.len()
    {
        return Err(problem("The managed Computer firmware state is damaged."));
    }
    Ok(())
}

/// Writes `destination` (see `WHPX_BIOS`) from the verified shipped `variables` and `firmware`.
#[cfg_attr(unix, allow(dead_code))]
fn write_whpx_bios(destination: &Path, variables: &Path, firmware: &Path) -> Result<(), Problem> {
    let staged = Scratch::new_in(destination.parent().unwrap())?;
    let path = staged.0.join(WHPX_BIOS);
    let mut output = private_record(&path)?;
    for part in [variables, firmware] {
        io::copy(&mut fs::File::open(part).map_err(problem)?, &mut output).map_err(problem)?;
    }
    output.sync_all().map_err(problem)?;
    let size = output.metadata().map_err(problem)?.len();
    drop(output);
    if size != WHPX_BIOS_SIZE {
        return Err(problem(format!(
            "The Computer's firmware is {size} bytes; Windows QEMU needs {WHPX_BIOS_SIZE}."
        )));
    }
    fs::rename(path, destination).map_err(problem)
}

/// The Windows firmware file is the variables then the code, exactly 4 MiB; any other size fails.
#[test]
fn the_windows_firmware_file_is_the_variables_then_the_code() {
    #[cfg(unix)]
    let scratch = Scratch::new().unwrap();
    #[cfg(windows)]
    let scratch = Scratch::new_in(&std::env::temp_dir()).unwrap();
    let variables = scratch.0.join("vars.fd");
    let firmware = scratch.0.join("code.fd");
    let destination = scratch.0.join(WHPX_BIOS);
    let vars_bytes = vec![0x5a; 540_672];
    let code_bytes = vec![0xc3; WHPX_BIOS_SIZE as usize - vars_bytes.len()];
    fs::write(&variables, &vars_bytes).unwrap();
    fs::write(&firmware, &code_bytes).unwrap();

    write_whpx_bios(&destination, &variables, &firmware).unwrap();
    let combined = fs::read(&destination).unwrap();
    assert_eq!(combined.len() as u64, WHPX_BIOS_SIZE);
    assert_eq!(combined, [vars_bytes, code_bytes.clone()].concat());

    fs::write(&firmware, &code_bytes[1..]).unwrap();
    let error = write_whpx_bios(&destination, &variables, &firmware).unwrap_err();
    assert!(
        format!("{error:?}").contains("Windows QEMU needs"),
        "{error:?}"
    );
    assert_eq!(fs::read(&destination).unwrap().len() as u64, WHPX_BIOS_SIZE);
}

/// Windows (WHPX) loads the firmware as one `-bios` file, never as pflash; the Mac keeps pflash.
#[test]
fn windows_loads_the_firmware_as_bios_and_the_mac_as_pflash() {
    let resources = Path::new("/resources");
    let firmware = resources.join("edk2-code.fd");
    let vars = Path::new("/state/firmware-vars.fd");
    let whpx_bios = Path::new("/state/firmware-whpx.fd");
    let text = |args: Vec<OsString>| -> Vec<String> {
        args.into_iter()
            .map(|arg| arg.to_string_lossy().into_owned())
            .collect()
    };
    let resources_arg = plain(resources).to_string_lossy().into_owned();

    let windows = text(firmware_args(true, &firmware, vars, whpx_bios).unwrap());
    assert_eq!(
        windows,
        [
            "-L".to_string(),
            resources_arg.clone(),
            "-bios".into(),
            plain(whpx_bios).to_string_lossy().into_owned(),
        ],
        "{windows:?}"
    );
    assert!(
        !windows
            .iter()
            .any(|arg| arg.contains("pflash") || arg.contains("firmware-vars.fd")),
        "{windows:?}"
    );

    let mac = text(firmware_args(false, &firmware, vars, whpx_bios).unwrap());
    assert_eq!(
        mac,
        [
            "-L".to_string(),
            resources_arg,
            "-drive".into(),
            format!(
                "if=pflash,format=raw,readonly=on,file={}",
                plain(&firmware).display()
            ),
            "-drive".into(),
            format!("if=pflash,format=raw,file={}", plain(vars).display()),
        ],
        "{mac:?}"
    );
}

#[cfg(unix)]
fn boot_limit(_seeded: bool) -> Duration {
    Duration::from_secs(120)
}

/// Under WHPX the sealed AMD64 guest's seeded first boot reached governed readiness in 224 s, and
/// a later boot on the same disk was still booting at 120 s. Every boot gets the same bound.
#[cfg(windows)]
const fn boot_limit(_seeded: bool) -> Duration {
    openbot_desktop_lib::native_vnext_process::FIRST_BOOT_LIMIT
}

/// How long QEMU gets to connect to its carrier, which it does as it starts, before its guest
/// boots. A QEMU that ends before that is noticed only when this wait ends, so the wait is
/// shorter than a Windows boot's.
const LINK_LIMIT: Duration = Duration::from_secs(120);

/// The spelling QEMU is given for a local path. Windows QEMU does not take `\\?\` paths.
#[cfg(unix)]
fn plain(path: &Path) -> PathBuf {
    path.to_path_buf()
}

#[cfg(windows)]
pub(super) fn plain(path: &Path) -> PathBuf {
    use std::path::{Component, Prefix};
    let mut components = path.components();
    match components.next() {
        Some(Component::Prefix(prefix)) => match prefix.kind() {
            Prefix::VerbatimDisk(drive) => {
                let mut result = PathBuf::from(format!("{}:\\", drive as char));
                result.extend(components.filter(|part| !matches!(part, Component::RootDir)));
                result
            }
            _ => path.to_path_buf(),
        },
        _ => path.to_path_buf(),
    }
}

#[cfg(unix)]
fn seal_read_only(file: &fs::File) -> io::Result<()> {
    file.set_permissions(fs::Permissions::from_mode(0o400))
}

#[cfg(windows)]
fn seal_read_only(file: &fs::File) -> io::Result<()> {
    let mut permissions = file.metadata()?.permissions();
    permissions.set_readonly(true);
    file.set_permissions(permissions)
}

#[cfg(unix)]
fn writable(metadata: &fs::Metadata) -> bool {
    metadata.mode() & 0o222 != 0
}

#[cfg(windows)]
fn writable(metadata: &fs::Metadata) -> bool {
    !metadata.permissions().readonly()
}

/// Windows: a file created in the private staging directory already inherits its owner-only DACL.
#[cfg(unix)]
fn make_private(path: &Path) -> Result<(), Problem> {
    fs::set_permissions(path, fs::Permissions::from_mode(0o600)).map_err(problem)
}

#[cfg(windows)]
fn make_private(path: &Path) -> Result<(), Problem> {
    private_file_exists(path)?
        .then_some(())
        .ok_or_else(|| problem("The private Computer disk was not created."))
}

fn prepare_base(state: &Path, source: &Path, digest: &str) -> Result<PathBuf, Problem> {
    // The backing file is part of the installation, so moving the app cannot strand an overlay.
    let base = state.join(format!("base-{digest}.qcow2"));
    let present = private_file_exists(&base)?;
    if present {
        match verify_base(&base, digest) {
            Ok(()) => return Ok(base),
            // The source is the image this Start verified: copied again, the copy is the same
            // bytes, and the root overlay on it stays as it was.
            Err(error) => log::warn!(
                "[guest] the Computer base copy {} failed its check and is copied again: {}",
                base.display(),
                error.detail.as_deref().unwrap_or(&error.said)
            ),
        }
    }
    let scratch = Scratch::new_in(state)?;
    let staged = scratch.0.join("base.qcow2");
    let input = fs::File::open(source).map_err(problem)?;
    let size = input.metadata().map_err(problem)?.len();
    // The setup page's Installing stage: the image copied into the installation.
    let progress = GuestProgress::stoppable();
    let mut input = Counted::new(input, Phase::Installing, size, &progress);
    let mut output = private_record(&staged)?;
    io::copy(&mut input, &mut output).map_err(problem)?;
    seal_read_only(&output).map_err(problem)?;
    output.sync_all().map_err(problem)?;
    drop(output);
    verify_base(&staged, digest)?;
    if present {
        // Moved aside, not renamed over: Windows cannot replace a read-only file. A Start stopped
        // here leaves no base copy, and the next one copies it again.
        let aside = scratch.0.join("damaged.qcow2");
        fs::rename(&base, &aside).map_err(problem)?;
        fs::rename(&staged, &base).map_err(problem)?;
        if let Err(error) = remove_sealed(&aside) {
            log::warn!(
                "[guest] the damaged Computer base copy stays in {} until the next Start: {error}",
                aside.display()
            );
        }
    } else {
        fs::rename(staged, &base).map_err(problem)?;
    }
    Ok(base)
}

/// Delete a file `seal_read_only` sealed: Windows refuses to delete a read-only file.
fn remove_sealed(path: &Path) -> io::Result<()> {
    #[cfg(windows)]
    {
        let mut permissions = fs::metadata(path)?.permissions();
        #[allow(clippy::permissions_set_readonly_false)]
        permissions.set_readonly(false);
        fs::set_permissions(path, permissions)?;
    }
    fs::remove_file(path)
}

fn verify_base(base: &Path, digest: &str) -> Result<(), Problem> {
    if !private_file_exists(base)? {
        return Err(problem("The managed Computer base image is missing."));
    }
    let file = fs::File::open(base).map_err(problem)?;
    let metadata = file.metadata().map_err(problem)?;
    if writable(&metadata) {
        return Err(problem("The managed Computer base image is writable."));
    }
    // The setup page's Checking stage: every Start hashes the image it boots.
    let progress = GuestProgress::stoppable();
    let mut file = Counted::new(file, Phase::Checking, metadata.len(), &progress);
    let mut hash = Sha256::new();
    io::copy(&mut file, &mut hash).map_err(problem)?;
    if format!("{:x}", hash.finalize()) != digest {
        return Err(problem("The managed Computer base image digest changed."));
    }
    Ok(())
}

fn prepare_disk(state: &Path, tool: &Path, base: &Path, name: &str) -> Result<PathBuf, Problem> {
    let disk = state.join(name);
    let base_info = image_info(tool, base)?;
    if base_info.get("backing-filename").is_some()
        || base_info["format-specific"]["data"]
            .get("data-file")
            .is_some()
    {
        return Err(problem(
            "The managed Computer base image depends on another disk.",
        ));
    }
    if !private_file_exists(&disk)? {
        let scratch = Scratch::new_in(state)?;
        let stage = scratch.0.join("stage.qcow2");
        run(
            Command::new(tool)
                .env_clear()
                .args(["create", "-q", "-f", "qcow2", "-F", "qcow2", "-b"])
                .arg(plain(base))
                .arg(plain(&stage)),
            "Create the private Computer disk",
        )?;
        make_private(&stage)?;
        // An interrupted provisioning command only leaves a private staging directory.
        fs::rename(stage, &disk).map_err(problem)?;
    }
    let mut info = image_info(tool, &disk)?;
    if moved_backing(&info, base) {
        // The overlay names the same verified base at another path (the installation's folder
        // was moved, or an earlier build kept it elsewhere). Point it at the base where it is
        // now; only the header changes.
        run(
            Command::new(tool)
                .env_clear()
                .args(["rebase", "-u", "-f", "qcow2", "-F", "qcow2", "-b"])
                .arg(plain(base))
                .arg(plain(&disk)),
            "Point the private Computer disk at its moved base",
        )?;
        log::info!(
            "[guest] the Computer disk {} now backs onto {}",
            disk.display(),
            base.display()
        );
        info = image_info(tool, &disk)?;
    }
    if info["backing-filename"].as_str().map(Path::new) != Some(plain(base).as_path())
        || info["backing-filename-format"] != "qcow2"
        || info["virtual-size"] != base_info["virtual-size"]
        || info["format-specific"]["data"].get("data-file").is_some()
    {
        return Err(problem(
            "The managed Computer disk does not match this verified base.",
        ));
    }
    Ok(disk)
}

/// The overlay `info` describes names `base` where it used to be: a backing file of the same name
/// (the verified image's digest is in it), at a path that no longer exists, in qcow2. Anything else
/// is left for the check that follows to refuse.
fn moved_backing(info: &Value, base: &Path) -> bool {
    let Some(recorded) = info["backing-filename"].as_str().map(Path::new) else {
        return false;
    };
    recorded != plain(base).as_path()
        && recorded.is_absolute()
        && recorded.file_name() == base.file_name()
        && info["backing-filename-format"] == "qcow2"
        && matches!(fs::symlink_metadata(recorded), Err(error) if error.kind() == io::ErrorKind::NotFound)
}

/// The private durable data disk, and whether the guest has already initialized it.
fn prepare_data_disk(state: &Path, tool: &Path) -> Result<(PathBuf, bool), Problem> {
    let disk = state.join("data.qcow2");
    let initialized = private_file_exists(&data_marker(&disk))?;
    // The guest formats only a blank disk sent with the initialization serial, and the marker is
    // recorded before any Start hands the Computer out. So an unmarked disk holds no user data:
    // a first Start cut off after the guest formatted it gets a fresh blank disk next time.
    if !initialized {
        let scratch = Scratch::new_in(state)?;
        let stage = scratch.0.join("data.qcow2");
        run(
            Command::new(tool)
                .env_clear()
                .args(["create", "-q", "-f", "qcow2"])
                .arg(plain(&stage))
                .arg(DATA_DISK_SIZE),
            "Create the private Computer data disk",
        )?;
        make_private(&stage)?;
        fs::rename(stage, &disk).map_err(problem)?;
    }
    let info = image_info(tool, &disk)?;
    if info.get("backing-filename").is_some()
        || info["format-specific"]["data"].get("data-file").is_some()
    {
        return Err(problem(
            "The managed Computer data disk depends on another disk.",
        ));
    }
    Ok((disk, initialized))
}

/// A bundled image has no data disk in a shipped build.
#[cfg(not(test))]
fn bundled_data_disk(_: &Path, _: &Path) -> Result<Option<(PathBuf, bool)>, Problem> {
    Ok(None)
}

/// Tests: a test bundle's base image is a sealed guest (the one a Start is delivered), and a
/// sealed guest starts its Computer only on its data disk. So a test boots it with the same data
/// disk a delivered guest gets (`prepare_data_disk`).
#[cfg(test)]
fn bundled_data_disk(state: &Path, tool: &Path) -> Result<Option<(PathBuf, bool)>, Problem> {
    prepare_data_disk(state, tool).map(Some)
}

/// The records of a root's first boot from its seed: the Recorder's record, the app relays'
/// marker, and `initialized` last. Each says what this boot's seed holds: written when it holds
/// the Recorder's configuration (with the Recorder) or the relay unit (governed), and gone when
/// it does not.
fn record_first_boot(
    recorder_configuration: &Path,
    with_recorder: bool,
    relays_marker: &Path,
    governed: bool,
    initialized: &Path,
) -> Result<(), Problem> {
    if !governed {
        remove_if_present(relays_marker)?;
    }
    if !with_recorder {
        remove_if_present(recorder_configuration)?;
    }
    let recorder_configuration = with_recorder.then_some(recorder_configuration);
    let relays_marker = governed.then_some(relays_marker);
    for record in recorder_configuration.into_iter().chain(relays_marker) {
        if !private_file_exists(record)? {
            private_record(record)?.sync_all().map_err(problem)?;
        }
    }
    private_record(initialized)?.sync_all().map_err(problem)
}

/// The record beside a root's `initialized` that its seed held the Recorder's configuration. The
/// Computer-wide `recorder-v1` of earlier builds is never read: a Start with the Recorder on a
/// root seeded before this record existed asks for a fresh workspace.
fn recorder_record(initialized: &Path) -> PathBuf {
    let mut name = initialized.file_name().unwrap_or_default().to_os_string();
    name.push(".recorder-v1");
    initialized.with_file_name(name)
}

/// A Start with the Recorder boots a root whose seed held the Recorder, or seeds one now.
fn recorder_seeded(record: &Path, with_recorder: bool, boot_seed: bool) -> Result<(), Problem> {
    if with_recorder && !boot_seed && !private_file_exists(record)? {
        return Err(problem(
            "Prepare a fresh managed Computer workspace for native Recorder.",
        ));
    }
    Ok(())
}

/// A root overlay whose first boot was never recorded holds only a cut-off guest initialization:
/// it goes, with its relay marker and Recorder record, and this image boots from its verified base
/// again.
fn drop_unrecorded_root(state: &Path, root: &str, initialized: &Path) -> Result<(), Problem> {
    if private_file_exists(initialized)? {
        return Ok(());
    }
    remove_if_present(&state.join(root))?;
    remove_if_present(&app_relays::marker(initialized))?;
    remove_if_present(&recorder_record(initialized))
}

fn remove_if_present(path: &Path) -> Result<(), Problem> {
    match fs::remove_file(path) {
        Err(error) if error.kind() != io::ErrorKind::NotFound => Err(problem(error)),
        _ => Ok(()),
    }
}

fn data_marker(disk: &Path) -> PathBuf {
    disk.with_extension("initialized")
}

/// Start: the Computer image for `runtime`, the backend runtime this Start launched from. The
/// active ready image if it still verifies (with the runtime's own `qemu-img`, against what the
/// runtime provides), else the newest ready compatible one, else a download with progress
/// ("Downloading Agent Computer") that Stop and Quit end. The image it selects becomes active.
fn select_guest(
    host: &NativeHost,
    runtime: &Runtime,
    image_tool: &Path,
    root: &Path,
) -> Result<ReadyPart, Problem> {
    let provides = runtime_provides(host, runtime)?;
    let store = guest_store(host, root)?;
    let image = store
        .select(
            &VerifyContext::Guest {
                qemu_img: image_tool,
                runtime: &provides,
            },
            &GuestProgress::stoppable(),
        )
        .map_err(|error| parts_problem(PartKind::Guest, error))?;
    make_active(&store, &image)?;
    Ok(image)
}

/// Before a Start (spec §5): make the newest ready Computer image that is compatible with
/// `runtime`, at or above the floor and not marked failed, the active one. No network: an image
/// the update check made ready is switched to here, and `select_guest` then boots it. Returns the
/// image it made active when that changed the active record. A runtime with a bundled image has no
/// parts-store guest.
pub(super) fn switch_guest_to_newest(
    host: &NativeHost,
    runtime: &Runtime,
    root: &Path,
) -> Result<Option<ReadyPart>, Problem> {
    if runtime.declares_resource("computer-vm/base.qcow2")? {
        return Ok(None);
    }
    let image_tool = runtime.verified_resource(host::QEMU_IMG, true)?;
    let provides = runtime_provides(host, runtime)?;
    let store = guest_store(host, root)?;
    let newest = store
        .cached(&VerifyContext::Guest {
            qemu_img: &image_tool,
            runtime: &provides,
        })
        .map_err(|error| parts_problem(PartKind::Guest, error))?;
    let Some(newest) = newest else {
        return Ok(None);
    };
    let current = store
        .active()
        .map_err(|error| parts_problem(PartKind::Guest, error))?
        .map(|record| record.current);
    if current.as_ref() == Some(&newest.reference()) {
        return Ok(None);
    }
    make_active(&store, &newest)?;
    Ok(Some(newest))
}

/// The guest parts store. An image it clears as damaged leaves the files a Start derived from it
/// (`per_image_files`) in place: its repair is the same bytes, and the root boots on it as it was.
fn guest_store(host: &NativeHost, _root: &Path) -> Result<PartStore, Problem> {
    part_store(host, PartKind::Guest)
}

/// The files a Start derived from the Computer image `identity` in the installation `root`: its
/// private base copy, its root overlay and its root's first-boot records (spec §5 "Keep and clean
/// up"). The data disk is never one of them.
pub(super) fn per_image_files(root: &Path, identity: &str) -> Vec<PathBuf> {
    let state = root.join("computer-vm");
    let initialized = state.join(format!("root-{identity}.initialized"));
    // In the order they are deleted: `initialized` first, so a clear stopped at any file leaves a
    // root the next Start boots from its seed (`drop_unrecorded_root`).
    vec![
        initialized.clone(),
        app_relays::marker(&initialized),
        recorder_record(&initialized),
        state.join(format!("root-{identity}.qcow2")),
        state.join(format!("base-{identity}.qcow2")),
    ]
}

/// What the runtime `runtime` provides its guest (firmware, boot policy), from its own signed
/// descriptor in the parts store: verified again, without the network or hashing the runtime.
fn runtime_provides(
    host: &NativeHost,
    runtime: &Runtime,
) -> Result<openbot_desktop_lib::native_parts::RuntimeProvides, Problem> {
    part_store(host, PartKind::Runtime)?
        .ready_descriptor(runtime.manifest_sha256())
        .map_err(|error| parts_problem(PartKind::Runtime, error))?
        .and_then(|descriptor| descriptor.runtime)
        .map(|runtime| runtime.provides)
        .ok_or_else(|| {
            parts_problem(
                PartKind::Runtime,
                DeliveryError::Unsafe(
                    "the running backend runtime has no signed descriptor in the parts store"
                        .into(),
                ),
            )
        })
}

/// Update time: for a prepared installation that already has a ready Computer image, download a
/// newer signed image into the parts store while any running Computer keeps its image. Returns
/// the sequence it made ready, if any. The active runtime is resolved here, at each check, with
/// its manifest checked and each file hashed as it is used: this check never hashes the whole
/// runtime.
pub(super) fn refresh_guest(host: &NativeHost, root: &Path) -> Result<Option<u64>, Problem> {
    let Some(runtime) = Runtime::active_manifest_only(host)? else {
        return Ok(None);
    };
    if runtime.declares_resource("computer-vm/base.qcow2")?
        || !crate::native_lifecycle::prepared_at(root, host, None)?
    {
        return Ok(None);
    }
    let image_tool = runtime.verified_resource(host::QEMU_IMG, true)?;
    let provides = runtime_provides(host, &runtime)?;
    let image = part_store(host, PartKind::Guest)?
        .refresh(
            &VerifyContext::Guest {
                qemu_img: &image_tool,
                runtime: &provides,
            },
            &GuestProgress::default(),
        )
        .map_err(|error| parts_problem(PartKind::Guest, error))?;
    Ok(image.map(|image| image.sequence))
}

/// The progress label of the Computer image download at Start.
pub(super) const GUEST_LABEL: &str = "Downloading Agent Computer";

static GUEST_SIZE: AtomicU64 = AtomicU64::new(0);
static GUEST_BYTES: AtomicU64 = AtomicU64::new(0);

/// Bytes of the current Computer image download, and its signed size.
#[cfg_attr(not(test), allow(dead_code))]
pub(super) fn guest_download_progress() -> (u64, u64) {
    (
        GUEST_BYTES.load(Ordering::SeqCst),
        GUEST_SIZE.load(Ordering::SeqCst),
    )
}

/// Stops and Quits asked in this run. Each counts here before it waits for the startup lock, so
/// the Start holding that lock gives up its Computer image download instead of keeping them
/// waiting for every byte.
static GUEST_STOPS: AtomicU64 = AtomicU64::new(0);
/// The count the Start now holding the startup lock was asked under (`guest_download_for`).
static GUEST_STOPS_AT_START: AtomicU64 = AtomicU64::new(0);

/// Read when a Start is asked, before it waits for the startup lock.
pub(super) fn guest_stops() -> u64 {
    GUEST_STOPS.load(Ordering::SeqCst)
}

/// Stop and Quit, before they wait for the startup lock.
pub(super) fn stop_guest_download() {
    GUEST_STOPS.fetch_add(1, Ordering::SeqCst);
}

/// Under the startup lock: the Start's download stops once a Stop counts past `stops`.
pub(super) fn guest_download_for(stops: u64) {
    GUEST_STOPS_AT_START.store(stops, Ordering::SeqCst);
}

/// The Computer image download's progress, logged under "Downloading Agent Computer".
#[derive(Default)]
struct GuestProgress {
    logged: AtomicU64,
    /// Start's download, which Stop and Quit end; an update check's is left to finish.
    stoppable: bool,
}

impl GuestProgress {
    fn stoppable() -> Self {
        Self {
            stoppable: true,
            ..Self::default()
        }
    }
}

impl Progress for GuestProgress {
    fn stopped(&self) -> bool {
        self.stoppable
            && GUEST_STOPS.load(Ordering::SeqCst) != GUEST_STOPS_AT_START.load(Ordering::SeqCst)
    }

    fn size(&self, size: u64) {
        GUEST_SIZE.store(size, Ordering::SeqCst);
        GUEST_BYTES.store(0, Ordering::SeqCst);
        log::info!("[native parts] {GUEST_LABEL}: {size} bytes");
        if self.stoppable {
            native_part_progress::report(Part::Guest, Phase::Downloading, 0, size);
        }
    }

    fn stage(&self, phase: Phase, done: u64, total: u64) {
        if self.stoppable {
            native_part_progress::report(Part::Guest, phase, done, total);
        }
    }

    fn bytes(&self, bytes: u64) {
        GUEST_BYTES.store(bytes, Ordering::SeqCst);
        let size = GUEST_SIZE.load(Ordering::SeqCst);
        if self.stoppable {
            native_part_progress::report(Part::Guest, Phase::Downloading, bytes, size);
        }
        let logged = self.logged.load(Ordering::SeqCst);
        if bytes >= logged.saturating_add(256 << 20) || (bytes == size && logged != size) {
            self.logged.store(bytes, Ordering::SeqCst);
            log::info!("[native parts] {GUEST_LABEL}: {bytes} of {size} bytes");
        }
    }
}

fn image_info(tool: &Path, path: &Path) -> Result<Value, Problem> {
    let output = run(
        Command::new(tool)
            .env_clear()
            .args(["info", "--output=json", "-f", "qcow2"])
            .arg(path),
        "Verify the Computer disk",
    )?;
    let result: Value = serde_json::from_slice(&output.stdout).map_err(problem)?;
    if result["format"] != "qcow2" {
        return Err(problem("Invalid managed Computer disk format."));
    }
    Ok(result)
}

#[cfg(windows)]
fn private_file_exists(path: &Path) -> Result<bool, Problem> {
    use openbot_desktop_lib::native_vnext_process::open_private_file;
    match open_private_file(path, false) {
        Ok(_) => Ok(true),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(_) => Err(problem("Unsafe managed Computer state file.")),
    }
}

#[cfg(windows)]
fn safe_directory(path: &Path) -> io::Result<bool> {
    Ok(openbot_desktop_lib::native_vnext_process::require_private_directory(path).is_ok())
}

#[cfg(unix)]
fn private_file_exists(path: &Path) -> Result<bool, Problem> {
    match fs::symlink_metadata(path) {
        Ok(metadata) if metadata.is_file() && metadata.nlink() == 1 && private_owner(&metadata) => {
            Ok(true)
        }
        Ok(_) => Err(problem("Unsafe managed Computer state file.")),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(problem(error)),
    }
}

#[cfg(unix)]
fn safe_directory(path: &Path) -> io::Result<bool> {
    let metadata = fs::symlink_metadata(path)?;
    Ok(metadata.is_dir() && private_owner(&metadata) && path.canonicalize()? == path)
}

#[cfg(unix)]
fn private_owner(metadata: &fs::Metadata) -> bool {
    metadata.uid() == unsafe { libc::geteuid() } && metadata.mode() & 0o077 == 0
}

/// The run's own folder. On Windows, the run folder for the control sockets is also held open
/// (`for_sockets`), so it cannot be renamed or removed while the run lasts. A run's folder also
/// holds its lock (`native_dirs::RUN_FOLDER_LOCK`), which tells a later Start this run is alive.
struct Scratch(PathBuf, Held, Option<fs::File>);

#[cfg(windows)]
type Held = Option<openbot_desktop_lib::native_vnext_process::HeldDirectory>;
#[cfg(unix)]
type Held = ();

impl Scratch {
    /// macOS: the run's folder, `ob-vm-<uuid>` in `/private/tmp`, held for the run. Run folders an
    /// earlier run left (a crash of the app or of the Mac), which can hold the initialization media
    /// with the Computer's token, are removed first.
    #[cfg(unix)]
    fn new() -> Result<Self, Problem> {
        let parent = Path::new(openbot_desktop_lib::native_dirs::MAC_RUN_FOLDER_PARENT);
        openbot_desktop_lib::native_dirs::remove_leftover_run_folders(parent);
        let mut scratch = Self::new_in(parent)?;
        scratch.2 = Some(
            openbot_desktop_lib::native_dirs::hold_run_folder(&scratch.0)
                .map_err(|error| problem(format!("The Computer's private run folder: {error}")))?,
        );
        Ok(scratch)
    }

    // On the Mac, `Held` is ().
    #[cfg_attr(unix, allow(clippy::unit_arg))]
    fn new_in(parent: &Path) -> Result<Self, Problem> {
        let path = parent.join(format!("ob-vm-{}", Uuid::new_v4().simple()));
        create_private(&path, false)?;
        Ok(Self(path, Held::default(), None))
    }

    /// Windows: the run's directory for QEMU's control sockets, `ob-vm-<uuid>` in the machine's
    /// program data folder, as the Mac's is in `/private/tmp`. Not under the installation `root`:
    /// a socket path has at most 107 bytes, and the profile folder's name is in that path (a name
    /// over 28 bytes left no room). Every user may create a folder there, none may remove or rename
    /// another's. Created only if the name is new (never an existing folder, junction or link), with
    /// a protected DACL for the current user alone, read back here and again by the launch before
    /// QEMU starts. Held open without delete sharing for the whole run, so it cannot be renamed or
    /// removed, whatever the program data folder's own permissions allow. Run folders an earlier
    /// run left (a crash of the app or of Windows) are removed first, and this run's is held
    /// (`native_dirs::hold_run_folder`) so a later Start leaves it alone.
    #[cfg(windows)]
    fn for_sockets(_root: &Path) -> Result<Self, Problem> {
        let parent = openbot_desktop_lib::native_vnext_process::program_data()
            .map_err(|error| problem(format!("The Computer's private run folder: {error}")))?;
        openbot_desktop_lib::native_dirs::remove_leftover_run_folders(&parent);
        let mut scratch = Self::new_in(&parent)?;
        scratch.1 = Some(
            openbot_desktop_lib::native_vnext_process::hold_private_directory(&scratch.0)
                .map_err(|error| problem(format!("The Computer's private run folder: {error}")))?,
        );
        scratch.2 = Some(
            openbot_desktop_lib::native_dirs::hold_run_folder(&scratch.0)
                .map_err(|error| problem(format!("The Computer's private run folder: {error}")))?,
        );
        Ok(scratch)
    }

    fn seed(
        &self,
        token: &str,
        instance: &str,
        recorder: bool,
        governed: bool,
    ) -> Result<(), Problem> {
        let user = Self::user_data(token, recorder, governed)?;
        let mut metadata = serde_json::to_vec(&json!({
            "instance-id": instance, "local-hostname": "openbot-computer"
        }))
        .map_err(problem)?;
        metadata.push(b'\n');
        self.write_seed(&user, &metadata)
    }

    /// The seed's cloud-config: the Computer's environment, its unit drop-ins, and its first start.
    fn user_data(
        token: &str,
        recorder: bool,
        governed: bool,
    ) -> Result<Zeroizing<Vec<u8>>, Problem> {
        let mut environment = Zeroizing::new(format!(
            "PORT=4100\nCOMPUTER_BROWSER_MODE=headed\nOPENBOT_EDITION=personal\nCOMPUTER_PERSON_ID=personal\nCOMPUTER_SEPARATE_WORKSPACES=on\nCOMPUTER_TOKEN={token}\n"
        ));
        if recorder {
            environment.push_str(&format!(
                "COMPUTER_LOOPBACK_RELAYS={}\n",
                GuestRecorderRelay::seed_relay()
            ));
        }
        let governed_recorder = recorder && governed;
        let environment_path = "/etc/openbot-computer/managed.env";
        let pending_environment_path = "/etc/openbot-computer/managed.env.pending";
        // A governed guest always gets the app relays' unit, so its Computer starts after it.
        let pending = governed;
        let mut write_files = vec![json!({
            "path": if pending { pending_environment_path } else { environment_path },
            "owner": "root:root",
            "permissions": "0600",
            "content": &*environment
        })];
        let mut start = Vec::new();
        guest_journal_to_console(&mut write_files, &mut start);
        if governed_recorder {
            // The sealed policy creates a fresh map per systemd invocation. Register only the
            // owned relay port after the policy loader and before stock Computer binds it.
            let key = u32::from(GUEST_PORT)
                .to_le_bytes()
                .map(|byte| format!("{byte:02x}"))
                .join(" ");
            write_files.push(json!({
                "path": "/etc/systemd/system/openbot-managed-computer.service.d/30-vnext-recorder.conf",
                "owner": "root:root",
                "permissions": "0644",
                "content": format!(
                    "[Service]\nExecStartPre=+/usr/sbin/bpftool map update pinned /sys/fs/bpf/openbot-vnext/${{INVOCATION_ID}}/maps/openbot_rec key hex {key} value hex 01 00 00 00\n"
                )
            }));
        }
        if governed {
            write_files.extend(app_relays::seed(
                recorder.then(GuestRecorderRelay::seed_relay).as_deref(),
            ));
        }
        if pending {
            start.push(vec!["systemctl", "daemon-reload"]);
            // The enabled stock unit can start as soon as its environment path exists.
            start.push(vec![
                "/usr/bin/mv",
                "--",
                pending_environment_path,
                environment_path,
            ]);
        }
        start.push(vec![
            "systemctl",
            "start",
            "openbot-managed-computer.service",
        ]);
        let mut user = Zeroizing::new(b"#cloud-config\n".to_vec());
        serde_json::to_writer(
            &mut *user,
            &json!({
                "write_files": write_files,
                "runcmd": start
            }),
        )
        .map_err(problem)?;
        user.push(b'\n');
        Ok(user)
    }
}

/// A shipped build's guest keeps its journal to itself.
#[cfg(not(test))]
fn guest_journal_to_console(_: &mut Vec<serde_json::Value>, _: &mut Vec<Vec<&'static str>>) {}

/// Tests, with OPENBOT_TEST_GUEST_JOURNAL set: the guest's journal (the engine's own output among
/// it) also goes to its serial console, which is the Agent Computer's log on this computer.
#[cfg(test)]
fn guest_journal_to_console(
    write_files: &mut Vec<serde_json::Value>,
    start: &mut Vec<Vec<&'static str>>,
) {
    if std::env::var_os("OPENBOT_TEST_GUEST_JOURNAL").is_none() {
        return;
    }
    let console = if cfg!(target_arch = "aarch64") {
        "/dev/ttyAMA0"
    } else {
        "/dev/ttyS0"
    };
    write_files.push(json!({
        "path": "/etc/systemd/journald.conf.d/90-openbot-test-console.conf",
        "owner": "root:root",
        "permissions": "0644",
        "content": format!("[Journal]\nForwardToConsole=yes\nTTYPath={console}\nMaxLevelConsole=info\n")
    }));
    start.push(vec!["systemctl", "restart", "systemd-journald.service"]);
    // The guest's network as the engine and `openbot-apt` see it, on the console at first boot and
    // again around the first turn.
    write_files.push(json!({
        "path": "/etc/openbot-test-network.sh",
        "owner": "root:root",
        "permissions": "0700",
        "content": format!("#!/bin/sh\nexec >{console} 2>&1\n{GUEST_NETWORK_REPORT}")
    }));
    start.push(vec!["/bin/sh", "/etc/openbot-test-network.sh"]);
    start.push(vec![
        "systemd-run",
        "--on-active=40",
        "/bin/sh",
        "/etc/openbot-test-network.sh",
    ]);
    start.push(vec![
        "systemd-run",
        "--on-active=100",
        "/bin/sh",
        "/etc/openbot-test-network.sh",
    ]);
}

/// Tests: what the guest's network report prints (`guest_journal_to_console`). Only the engine's
/// `*_URL` settings are shown, never its keys.
#[cfg(test)]
const GUEST_NETWORK_REPORT: &str = r#"echo "=== openbot-test-network $(date +%s) uptime $(cut -d' ' -f1 /proc/uptime)"
echo "--- /etc/resolv.conf"; ls -l /etc/resolv.conf; cat /etc/resolv.conf
echo "--- resolvectl"; resolvectl status 2>&1 | head -40
echo "--- ip addr"; ip addr
echo "--- ip route"; ip route
echo "--- ip rule"; ip rule
echo "--- Computer route table 121"; ip route show table 121; ip -6 route show table 121
echo "--- Computer resolv.conf"; cat /usr/lib/openbot-vnext-qemu/resolv.conf
echo "--- stock root openbot-apt"; ls -l /opt/openbot-managed-stock/usr/local/bin/openbot-apt /opt/openbot-managed-stock/usr/local/sbin/openbot-apt /opt/openbot-managed-stock/usr/sbin/openbot-apt /opt/openbot-managed-stock/usr/bin/openbot-apt 2>&1
echo "--- stock root sudoers"; grep -r -h openbot-apt /opt/openbot-managed-stock/etc/sudoers /opt/openbot-managed-stock/etc/sudoers.d 2>&1
echo "--- stock root apt lists"; ls /opt/openbot-managed-stock/var/lib/apt/lists 2>&1 | head -20
echo "--- stock root apt sources"; cat /opt/openbot-managed-stock/etc/apt/sources.list /opt/openbot-managed-stock/etc/apt/sources.list.d/* 2>&1 | grep -v -e '^#' -e '^$'
echo "--- getent hosts"
for name in openbot-computer localhost archive.ubuntu.com ports.ubuntu.com security.ubuntu.com deb.debian.org registry.npmjs.org pypi.org api.openai.com; do printf '%s: ' "$name"; getent hosts "$name" || echo "(none, exit $?)"; done
echo "--- /etc/hosts"; cat /etc/hosts
echo "--- apt sources"; ls -la /etc/apt/sources.list.d; cat /etc/apt/sources.list /etc/apt/sources.list.d/* 2>&1
echo "--- apt lists"; ls /var/lib/apt/lists 2>&1 | head -40
echo "--- apt config"; apt-config dump 2>&1 | grep -i -E 'proxy|Acquire::|Dir::Etc|Dir::State'
echo "--- openbot-apt"; command -v openbot-apt; ls -l "$(command -v openbot-apt)"; head -80 "$(command -v openbot-apt)"
echo "--- sudoers openbot-apt"; grep -r -h openbot-apt /etc/sudoers /etc/sudoers.d 2>&1
echo "--- engine URLs"; grep -E '^[A-Z_]*_URL=' /run/openbot-engine/env 2>&1
echo "--- engine units"; systemctl --no-pager status 'openbot-engine*' 2>&1 | head -60
echo "--- nft"; nft list ruleset 2>&1 | head -120
echo "=== end openbot-test-network"
"#;

impl Scratch {
    /// NoCloud media: an ISO 9660 volume labelled `cidata` holding the two documents.
    #[cfg(windows)]
    fn write_seed(&self, user: &[u8], metadata: &[u8]) -> Result<(), Problem> {
        let image = Zeroizing::new(iso9660(
            "cidata",
            &[("META-DATA", metadata), ("USER-DATA", user)],
        ));
        private_record(&self.0.join("seed.iso"))?
            .write_all(&image)
            .map_err(problem)
    }

    #[cfg(unix)]
    fn write_seed(&self, user: &[u8], metadata: &[u8]) -> Result<(), Problem> {
        let inputs = self.0.join("inputs");
        create_private(&inputs, false)?;
        private_record(&inputs.join("user-data"))?
            .write_all(user)
            .map_err(problem)?;
        private_record(&inputs.join("meta-data"))?
            .write_all(metadata)
            .map_err(problem)?;
        let seed = self.0.join("seed.iso");
        run(
            Command::new("/usr/bin/hdiutil")
                .env_clear()
                .args([
                    "makehybrid",
                    "-quiet",
                    "-iso",
                    "-joliet",
                    "-default-volume-name",
                    "cidata",
                    "-o",
                ])
                .arg(&seed)
                .arg(&inputs),
            "Create the private Computer initialization disk",
        )?;
        fs::set_permissions(&seed, fs::Permissions::from_mode(0o600)).map_err(problem)?;
        fs::remove_dir_all(&inputs).map_err(problem)
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        // Let go of the run folder first: held, it cannot be removed. The lock too: Windows does
        // not delete a file open without sharing.
        drop(self.2.take());
        self.1 = Held::default();
        if keep_scratch() {
            return;
        }
        let _ = fs::remove_dir_all(&self.0);
    }
}

/// A shipped build always clears its scratch.
#[cfg(not(test))]
fn keep_scratch() -> bool {
    false
}

/// Tests, with OPENBOT_TEST_KEEP_SCRATCH set: keep it (the Agent Computer's log among it).
#[cfg(test)]
fn keep_scratch() -> bool {
    std::env::var_os("OPENBOT_TEST_KEEP_SCRATCH").is_some()
}

#[cfg(unix)]
type MonitorStream = UnixStream;
#[cfg(windows)]
type MonitorStream = std::net::TcpStream;

/// The owned QEMU's monitor: its private socket in the run directory.
#[cfg(unix)]
fn open_monitor(scratch: &Path, _child: &mut OwnedChild) -> io::Result<Qmp> {
    Qmp::connect(&scratch.join(QMP_SOCKET))
}

#[cfg(windows)]
fn open_monitor(scratch: &Path, _child: &mut OwnedChild) -> io::Result<Qmp> {
    Qmp::with(windows_host::connect_unix(
        &scratch.join(WINDOWS_QMP_SOCKET),
    )?)
}

/// Windows QEMU's control channels: QMP and the folder-share agent's control chardev, each an
/// AF_UNIX socket QEMU listens on in the run's private `directory` (a plain path). Its owner-only
/// DACL is what keeps other users out: these channels take commands with no login, so neither may
/// ever be a TCP port. A path that does not fit `sun_path` is refused, never moved to TCP.
#[cfg_attr(unix, allow(dead_code))]
fn windows_control_args(directory: &str) -> Result<[String; 4], String> {
    windows_socket_path(directory, WINDOWS_PLUG_SOCKET_MAX)?;
    let qmp = windows_socket_path(directory, WINDOWS_QMP_SOCKET)?;
    let share = windows_socket_path(directory, WINDOWS_SHARE_SOCKET)?;
    // QEMU's option syntax: a comma in a value is written twice.
    let value = |path: &str| path.replace(',', ",,");
    Ok([
        "-qmp".into(),
        format!("unix:{},server=on,wait=off", value(&qmp)),
        "-chardev".into(),
        format!(
            "socket,id=hostshare,path={},server=on,wait=off",
            value(&share)
        ),
    ])
}

/// The path of the AF_UNIX socket `name` in the run's `directory`, if it fits `sun_path`.
#[cfg_attr(unix, allow(dead_code))]
fn windows_socket_path(directory: &str, name: &str) -> Result<String, String> {
    if directory.starts_with(r"\\?\") || !directory.contains(":\\") {
        return Err(format!(
            "The Computer's run folder is not a plain local path: {directory}"
        ));
    }
    let path = format!("{}\\{name}", directory.trim_end_matches('\\'));
    if path.len() >= WINDOWS_UNIX_PATH_BYTES {
        return Err(format!(
            "The Computer's run folder path is too long for its private control socket ({} of at most {} bytes): {directory}",
            path.len(),
            WINDOWS_UNIX_PATH_BYTES - 1
        ));
    }
    Ok(path)
}

struct Qmp(BufReader<MonitorStream>);

impl Qmp {
    #[cfg(unix)]
    fn connect(path: &Path) -> io::Result<Self> {
        Self::with(UnixStream::connect(path)?)
    }

    fn with(socket: MonitorStream) -> io::Result<Self> {
        socket.set_read_timeout(Some(Duration::from_secs(5)))?;
        socket.set_write_timeout(Some(Duration::from_secs(5)))?;
        let mut monitor = Self(BufReader::new(socket));
        if monitor.read()?.get("QMP").is_none() {
            return Err(io::Error::other(
                "Unexpected managed Computer monitor greeting.",
            ));
        }
        monitor.command("qmp_capabilities", json!({}))?;
        Ok(monitor)
    }

    fn read(&mut self) -> io::Result<Value> {
        let mut frame = Vec::new();
        // FOUND ON A MAC: `info qtree` of a running guest (the folder share's check) is larger
        // than 16 KiB. Still bounded.
        (&mut self.0).take(1 << 20).read_until(b'\n', &mut frame)?;
        if frame.last() != Some(&b'\n') {
            return Err(io::Error::other(
                "Incomplete managed Computer monitor response.",
            ));
        }
        Ok(serde_json::from_slice(&frame)?)
    }

    fn command(&mut self, command: &str, arguments: Value) -> io::Result<Value> {
        let socket = self.0.get_mut();
        serde_json::to_writer(
            &mut *socket,
            &json!({
                "execute": command, "arguments": arguments, "id": command
            }),
        )?;
        socket.write_all(b"\n")?;
        for _ in 0..16 {
            let mut result = self.read()?;
            if result["id"] == command {
                return if let Some(value) = result.get_mut("return") {
                    Ok(value.take())
                } else {
                    Err(io::Error::other(
                        "The managed Computer monitor refused its operation.",
                    ))
                };
            }
        }
        Err(io::Error::other(
            "Missing managed Computer monitor response.",
        ))
    }
}

/// The owned guest's monitor and its serial chardevs, as the folder share uses them.
struct ComputerPorts {
    child: Arc<Mutex<OwnedChild>>,
    scratch: PathBuf,
    /// One monitor conversation at a time: QEMU's monitor socket serves one client.
    monitor: Mutex<()>,
    /// The folder-share agent's control connection: QEMU's chardev serves one client.
    agent: Mutex<Option<Arc<native_host_access::Control>>>,
    /// Windows: numbers the hot-plugged share sockets (`p<n>.sock`).
    #[cfg(windows)]
    plugged: AtomicU64,
}

impl ComputerPorts {
    fn monitor(&self) -> io::Result<Qmp> {
        let mut child = self
            .child
            .lock()
            .map_err(|_| io::Error::other("Computer ownership was interrupted."))?;
        open_monitor(&self.scratch, &mut child)
    }

    /// A connection to a chardev QEMU listens on: its private socket on the Mac.
    #[cfg(unix)]
    fn connect(&self, socket: &str) -> io::Result<PortStream> {
        PortStream::connect(self.scratch.join(socket))
    }

    /// On Windows, its AF_UNIX socket in the private run directory.
    #[cfg(windows)]
    fn connect(&self, socket: &str) -> io::Result<PortStream> {
        windows_host::connect_unix(&self.scratch.join(socket))
    }
}

impl GuestPorts for ComputerPorts {
    fn qmp(&self, command: &str, arguments: Value) -> io::Result<Value> {
        let _turn = self
            .monitor
            .lock()
            .map_err(|_| io::Error::other("The guest monitor was interrupted."))?;
        self.monitor()?.command(command, arguments)
    }

    fn plug(&self, id: &str) -> io::Result<PortStream> {
        #[cfg(unix)]
        {
            let socket = format!("{id}.sock");
            let path = self.scratch.join(&socket);
            self.qmp(
                "chardev-add",
                native_host_access::socket_chardev(id, &path.to_string_lossy()),
            )?;
            self.connect(&socket)
        }
        #[cfg(windows)]
        {
            let number = self.plugged.fetch_add(1, Ordering::Relaxed);
            let socket = format!("p{}.sock", u32::try_from(number).map_err(io::Error::other)?);
            let path = windows_socket_path(&plain(&self.scratch).to_string_lossy(), &socket)
                .map_err(io::Error::other)?;
            self.qmp("chardev-add", native_host_access::socket_chardev(id, &path))?;
            self.connect(&socket)
        }
    }

    fn agent_slot(&self) -> &Mutex<Option<Arc<native_host_access::Control>>> {
        &self.agent
    }

    fn control(&self) -> io::Result<PortStream> {
        #[cfg(unix)]
        {
            self.connect(native_host_access::CONTROL_SOCKET)
        }
        #[cfg(windows)]
        {
            self.connect(WINDOWS_SHARE_SOCKET)
        }
    }
}

fn check_access(child: &mut OwnedChild, token: Option<&str>) -> Result<u16, Problem> {
    let mut stream = child
        .open_owned_connection(Instant::now() + Duration::from_secs(5))
        .map_err(problem)?;
    stream
        .set_read_timeout(Some(Duration::from_secs(5)))
        .map_err(problem)?;
    stream
        .set_write_timeout(Some(Duration::from_secs(5)))
        .map_err(problem)?;
    let host = stream.peer_addr().map_err(problem)?;
    let missing_file =
        json!({"path": format!(".openbot-readiness-{}", Uuid::new_v4().simple())}).to_string();
    write!(
        stream, "POST /files/read HTTP/1.0\r\nHost: {host}\r\nX-OpenBot-Bot-Id: native-readiness\r\nX-OpenBot-Person-Id: personal\r\nContent-Type: application/json\r\nContent-Length: {}\r\n",
        missing_file.len()
    ).map_err(problem)?;
    if let Some(token) = token {
        write!(stream, "X-OpenBot-Computer-Token: {token}\r\n").map_err(problem)?;
    }
    write!(stream, "Connection: close\r\n\r\n{missing_file}").map_err(problem)?;
    let mut prefix = [0u8; 13];
    stream.read_exact(&mut prefix).map_err(problem)?;
    if !prefix.starts_with(b"HTTP/1.") {
        return Err(problem("Invalid managed Computer response."));
    }
    std::str::from_utf8(&prefix[9..12])
        .map_err(problem)?
        .parse()
        .map_err(problem)
}

struct ComputerListener {
    port: u16,
    _reservation: Option<TcpListener>,
    stop: Option<oneshot::Sender<()>>,
    worker: Option<thread::JoinHandle<()>>,
}

impl ComputerListener {
    fn start(child: Arc<Mutex<OwnedChild>>) -> Result<Self, Problem> {
        let reservation = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).map_err(problem)?;
        let port = reservation.local_addr().map_err(problem)?.port();
        reservation.set_nonblocking(true).map_err(problem)?;
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .map_err(problem)?;
        // The owner keeps the address reserved even if the accept worker exits.
        #[cfg(unix)]
        let (reservation, accepting) = {
            let accepting = reservation.try_clone().map_err(problem)?;
            (Some(reservation), accepting)
        };
        // Windows: tokio does not see accepts on a duplicated socket, so the worker owns the
        // original and the address is held for as long as the worker runs.
        #[cfg(windows)]
        let (reservation, accepting) = (None::<TcpListener>, reservation);
        let listener = {
            let _entered = runtime.enter();
            tokio::net::TcpListener::from_std(accepting).map_err(problem)?
        };
        let (stop, mut stopped) = oneshot::channel();
        let worker = thread::Builder::new().name("native-computer-listener".into()).spawn(move || {
            runtime.block_on(async move {
                let mut connections = JoinSet::new();
                loop {
                    tokio::select! {
                        _ = &mut stopped => break,
                        _ = connections.join_next(), if !connections.is_empty() => (),
                        accepted = listener.accept(), if connections.len() < 32 => {
                            let Ok((mut incoming, peer)) = accepted else { break; };
                            if !peer.ip().is_loopback() { continue; }
                            let child = Arc::clone(&child);
                            connections.spawn(async move {
                                let deadline = Instant::now() + Duration::from_secs(2);
                                let upstream = tokio::task::spawn_blocking(move || {
                                    let mut child = child.lock().ok()?;
                                    let stream = child.open_owned_connection(deadline).ok()?;
                                    stream.set_nonblocking(true).ok()?;
                                    Some(stream)
                                }).await;
                                if let Ok(Some(stream)) = upstream {
                                    if let Ok(mut outgoing) = tokio::net::TcpStream::from_std(stream) {
                                        let _ = tokio::io::copy_bidirectional(&mut incoming, &mut outgoing).await;
                                    }
                                }
                            });
                        }
                    }
                }
                connections.shutdown().await;
            });
        }).map_err(problem)?;
        Ok(Self {
            port,
            _reservation: reservation,
            stop: Some(stop),
            worker: Some(worker),
        })
    }
}

impl Drop for ComputerListener {
    fn drop(&mut self) {
        if let Some(stop) = self.stop.take() {
            let _ = stop.send(());
        }
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
    }
}

fn problem(detail: impl std::fmt::Display) -> Problem {
    Problem::with(
        "OpenBot could not start its owned managed Computer.",
        detail.to_string(),
    )
}

/// A failed QEMU launch. When QEMU itself stopped (`StoppedWhileStarting`), the details and the main
/// log say so first, with its exit status and the last lines it printed to agent-computer.log since
/// `from` (a reset connection alone does not show that), less any line that could hold a key or token.
/// Only QEMU's lines: other sidecars' output stays in their own logs.
fn start_problem(
    step: &str,
    error: io::Error,
    log: &native_log::Log,
    from: native_log::Mark,
) -> Problem {
    let stopped = error
        .get_ref()
        .and_then(|inner| inner.downcast_ref::<native_log::StoppedWhileStarting>());
    let Some(stopped) = stopped else {
        return problem(format!("{step}: {error}"));
    };
    let mut detail = format!(
        "The Computer stopped while starting ({}). {step}: {}",
        stopped.status, stopped.cause
    );
    let said: Vec<String> = log
        .last_lines_since(from, 5)
        .into_iter()
        .filter(|line| !might_hold_a_secret(line))
        .collect();
    if !said.is_empty() {
        detail.push_str(&format!(". QEMU's last lines: {}", said.join(" | ")));
    }
    log::warn!("[guest] {detail}");
    problem(detail)
}

/// A line that names a key, token, password or credential, or carries a long unbroken run of key
/// characters (a token or key as printed).
fn might_hold_a_secret(line: &str) -> bool {
    let lower = line.to_ascii_lowercase();
    const NAMES: [&str; 8] = [
        "key",
        "token",
        "secret",
        "password",
        "passwd",
        "bearer",
        "authorization",
        "credential",
    ];
    NAMES.iter().any(|name| lower.contains(name))
        || line
            .split(|c: char| !(c.is_ascii_alphanumeric() || "+=_-".contains(c)))
            .any(|run| run.len() >= 40)
}

fn unavailable(detail: impl Into<String>) -> Problem {
    Problem::with(
        "The managed Computer is unavailable. Stop OpenBot and start it again.",
        detail,
    )
}

#[cfg(all(test, unix))]
pub(super) fn power_down_fixture_guest(monitor: &Path) {
    Qmp::connect(monitor)
        .unwrap()
        .command("system_powerdown", json!({}))
        .unwrap();
}

/// The guest's primary network: QEMU's user network with `restrict=on`, so the guest opens nothing
/// on the host but the guestfwd relays it is given, and every host forward listens on 127.0.0.1.
///
/// With `restrict=on`, the guest's calls to slirp's host address (10.0.2.2) don't reach the host's
/// forwards; the guest's rules (qemu-guest/engine-prepare.py) hold the same. `extra` is the Recorder's guestfwd and
/// the engine's host forward and relay (`attach_engine`).
fn primary_network(port: u16, extra: Option<&str>) -> String {
    let mut network =
        format!("user,id=network,restrict=on,ipv6=off,hostfwd=tcp:127.0.0.1:{port}-:4100");
    if let Some(forward) = extra {
        network.push(',');
        network.push_str(forward);
    }
    network
}

/// The primary network keeps `restrict=on`, and every host forward listens on 127.0.0.1.
#[test]
fn the_primary_network_is_restricted_and_forwards_on_127_0_0_1() {
    for extra in [
        None,
        Some("guestfwd=tcp:10.0.2.100:17648-cmd:/usr/bin/nc -U /tmp/recorder-sock"),
    ] {
        let network = primary_network(45202, extra);
        let options: Vec<&str> = network.split(',').collect();
        assert_eq!(options.first(), Some(&"user"), "{network}");
        assert_eq!(
            options
                .iter()
                .filter(|option| option.starts_with("restrict="))
                .collect::<Vec<_>>(),
            [&"restrict=on"],
            "{network}"
        );
        let forwards: Vec<&&str> = options
            .iter()
            .filter(|option| option.starts_with("hostfwd="))
            .collect();
        assert!(!forwards.is_empty(), "{network}");
        for forward in forwards {
            assert!(
                forward.starts_with("hostfwd=tcp:127.0.0.1:"),
                "{forward} listens beyond 127.0.0.1"
            );
        }
    }
}

/// An engine's Start: its image and its settings attach read-only by the serials the guest finds
/// them by, its host forward goes through the primary network on 127.0.0.1, and its one way out
/// is the relay's socket in this run's scratch folder.
#[cfg(unix)]
#[test]
fn an_engine_attaches_read_only_and_forwards_on_127_0_0_1_and_to_its_relay_only() {
    let state =
        std::env::temp_dir().join(format!("ob-engine-state-{}", uuid::Uuid::new_v4().simple()));
    create_private(&state, false).unwrap();
    let scratch =
        Path::new("/private/tmp").join(format!("ob-vm-{}", uuid::Uuid::new_v4().simple()));
    fs::create_dir(&scratch).unwrap();
    let tar = state.join("engine.tar");
    fs::write(&tar, [0u8; 512]).unwrap();
    let launch = || EngineLaunch {
        tar: tar.clone(),
        guest_port: 4202,
        document: zeroize::Zeroizing::new(br#"{"version":1}"#.to_vec()),
        server_port: 3999,
    };
    let (attached, forwards, args, route) =
        attach_engine(&state, &scratch, launch(), ENGINE_RELAY).unwrap();
    let args: Vec<String> = args
        .iter()
        .map(|arg| arg.to_string_lossy().into_owned())
        .collect();
    let config = attached.config.path().to_str().unwrap().to_owned();
    assert_eq!(
        args,
        [
            "-drive".to_owned(),
            format!(
                "if=none,id=engine,format=raw,readonly=on,file={}",
                tar.display()
            ),
            "-device".into(),
            "virtio-blk-pci,drive=engine,serial=openbot-engine-v1".into(),
            "-drive".into(),
            format!("if=none,id=enginecfg,format=raw,readonly=on,file={config}"),
            "-device".into(),
            "virtio-blk-pci,drive=enginecfg,serial=openbot-engcfg-v1".into(),
        ]
    );
    let network = primary_network(45202, Some(&forwards.join(",")));
    let options: Vec<&str> = network.split(',').collect();
    let host: Vec<&&str> = options
        .iter()
        .filter(|option| option.starts_with("hostfwd="))
        .collect();
    assert_eq!(host.len(), 2, "{network}");
    for forward in host {
        assert!(
            forward.starts_with("hostfwd=tcp:127.0.0.1:"),
            "{forward} listens beyond 127.0.0.1"
        );
    }
    assert!(network.contains("-:4202"), "{network}");
    let guest: Vec<&&str> = options
        .iter()
        .filter(|option| option.starts_with("guestfwd="))
        .collect();
    assert_eq!(
        guest,
        [&format!(
            "guestfwd=tcp:10.0.2.100:3001-cmd:/usr/bin/nc -U {}/engine-relay",
            scratch.display()
        )
        .as_str()]
    );
    assert!(
        route.is_none(),
        "the Mac's engine relay went to the carrier"
    );
    // Windows' way, run here: no guestfwd, only the carrier's route to the guest's 3001.
    let (carried, carried_forwards, _, carried_route) =
        attach_engine(&state, &scratch, launch(), CARRIED_ENGINE_RELAY).unwrap();
    assert_eq!(carried_forwards.len(), 1, "{carried_forwards:?}");
    assert!(carried_forwards[0].starts_with("hostfwd=tcp:127.0.0.1:"));
    let carried_route = carried_route.expect("the carried engine relay has no route");
    assert_eq!(carried_route.port, 3001);
    assert!(std::net::TcpStream::connect(("127.0.0.1", carried_route.target)).is_ok());
    drop(carried);
    // The relay answers on its socket, owner-only.
    {
        use std::os::unix::fs::PermissionsExt as _;
        let socket = fs::metadata(scratch.join("engine-relay")).unwrap();
        assert_eq!(socket.permissions().mode() & 0o777, 0o600);
    }
    // Outside the engines' range, or no image: nothing is attached, and no settings file is left.
    let mut outside = launch();
    outside.guest_port = 4100;
    assert!(attach_engine(&state, &scratch, outside, ENGINE_RELAY).is_err());
    let mut missing = launch();
    missing.tar = state.join("absent.tar");
    assert!(attach_engine(&state, &scratch, missing, ENGINE_RELAY).is_err());
    drop(attached);
    assert_eq!(
        fs::read_dir(state.join("engine-config")).unwrap().count(),
        0
    );
}

/// QEMU holds the settings disk only when its monitor lists that very file, read-only.
#[test]
fn the_settings_disk_counts_as_held_only_read_only_and_by_its_own_file() {
    let file = Path::new("/state/engine-config/a.img");
    let held = json!([
        {"device": "primary", "inserted": {"file": "/state/root.qcow2", "ro": false}},
        {"device": "enginecfg", "inserted": {"file": "/state/engine-config/a.img", "ro": true}},
    ]);
    assert!(holds_read_only(&held, "enginecfg", file));
    let writable = json!([{"device": "enginecfg", "inserted": {"file": "/state/engine-config/a.img", "ro": false}}]);
    assert!(!holds_read_only(&writable, "enginecfg", file));
    let other = json!([{"device": "enginecfg", "inserted": {"file": "/state/engine-config/b.img", "ro": true}}]);
    assert!(!holds_read_only(&other, "enginecfg", file));
    let ejected = json!([{"device": "enginecfg"}]);
    assert!(!holds_read_only(&ejected, "enginecfg", file));
}

/// Every Windows control channel is an AF_UNIX socket in the run's private directory, and no
/// control argument names a TCP endpoint.
#[test]
fn windows_control_channels_are_private_sockets_never_tcp() {
    let run = r"C:\Users\pat\AppData\Local\OpenBot\Self-Contained\vm-0123456789ab";
    let args = windows_control_args(run).unwrap();
    assert_eq!(
        args,
        [
            "-qmp".to_owned(),
            format!(r"unix:{run}\qmp.sock,server=on,wait=off"),
            "-chardev".to_owned(),
            format!(r"socket,id=hostshare,path={run}\share.sock,server=on,wait=off"),
        ]
    );
    for arg in &args {
        assert!(!arg.contains("tcp:") && !arg.contains("host=") && !arg.contains("port="));
    }
    // A hot-plugged share port's socket is in the same directory.
    assert_eq!(
        windows_socket_path(run, "p7.sock").unwrap(),
        format!(r"{run}\p7.sock")
    );
    assert_eq!(
        native_host_access::socket_chardev("hs7", &windows_socket_path(run, "p7.sock").unwrap())
            ["backend"]["data"]["addr"]["type"],
        "unix"
    );
}

/// A comma in the run directory's path is doubled, as QEMU's option syntax requires, so it can
/// never end the path and start an option.
#[test]
fn windows_control_args_escape_commas_in_the_path() {
    let run = r"C:\Users\a,server=off\Self-Contained\vm-0123456789ab";
    let [_, qmp, _, share] = windows_control_args(run).unwrap();
    assert_eq!(
        qmp,
        r"unix:C:\Users\a,,server=off\Self-Contained\vm-0123456789ab\qmp.sock,server=on,wait=off"
    );
    assert!(share.starts_with(r"socket,id=hostshare,path=C:\Users\a,,server=off\"));
}

/// A run directory whose socket paths do not fit Windows `sun_path` is refused (no TCP fallback),
/// as is a `\\?\` path, which AF_UNIX does not take.
#[test]
fn windows_control_args_refuse_paths_that_do_not_fit() {
    let fits = format!(
        r"C:\{}",
        "a".repeat(107 - 3 - 1 - WINDOWS_PLUG_SOCKET_MAX.len())
    );
    assert!(windows_control_args(&fits).is_ok());
    let long = format!(r"{fits}b");
    let error = windows_control_args(&long).unwrap_err();
    assert!(error.contains("too long"), "{error}");
    assert!(windows_control_args(r"\\?\C:\Users\pat\vm-0123456789ab").is_err());
    assert!(windows_control_args("vm-0123456789ab").is_err());
}

/// A non-Latin profile name: `sun_path` holds the path's UTF-8 bytes and its terminator, so a path
/// is measured in bytes, not characters. One that fits in characters but not in bytes is refused
/// with a readable message (no TCP fallback); one of exactly 107 bytes fits.
#[test]
fn windows_control_args_count_utf8_bytes_and_the_terminator() {
    // "用" is three bytes in UTF-8.
    let room = 107 - r"C:\".len() - 1 - WINDOWS_PLUG_SOCKET_MAX.len();
    let fits = format!(r"C:\{}{}", "用".repeat(room / 3), "a".repeat(room % 3));
    assert_eq!(
        windows_socket_path(&fits, WINDOWS_PLUG_SOCKET_MAX)
            .unwrap()
            .len(),
        107
    );
    assert!(windows_control_args(&fits).is_ok());
    let over = format!(r"C:\{}", "用".repeat(room / 3 + 1));
    assert!(over.chars().count() + 1 + WINDOWS_PLUG_SOCKET_MAX.len() < 107);
    let error = windows_control_args(&over).unwrap_err();
    assert!(error.contains("too long"), "{error}");
}

/// The egress NIC is pinned to a PCI slot whose predictable name is not the one the guest's
/// netplan gives the primary NIC, so the primary NIC always gets its name at boot.
#[test]
fn egress_nic_never_takes_the_primary_nic_name() {
    let slot = EGRESS_NIC
        .split(',')
        .find_map(|option| option.strip_prefix("addr="))
        .expect("the egress NIC is pinned to a PCI slot");
    let slot = u8::from_str_radix(slot.trim_start_matches("0x"), 16).unwrap();
    assert_ne!(format!("enp0s{slot}"), PRIMARY_NIC_NAME);
    // Every auto-placed device comes before slot 0x10: primary disk, primary NIC, data disk,
    // guest-policy serial bus and the seed bus take slots 1 to 5.
    assert!(slot > 5);
}

/// The guest's CPUs and memory come from this computer at each launch (`size::chosen`), never from
/// a fixed machine line, so a resize takes effect at the next start.
#[test]
fn the_machine_line_fixes_no_guest_size() {
    assert!(!host::MACHINE.contains(&"-smp") && !host::MACHINE.contains(&"-m"));
}

/// Regression (Start ended "File exists (os error 17)" after a damaged Computer image was
/// downloaded again at the same sequence): the image's root boots from its seed again, and the
/// records of its earlier first boot never stop that boot from being recorded.
#[cfg(unix)]
#[test]
fn a_root_seeded_again_records_its_first_boot_over_earlier_records() {
    let root = std::env::temp_dir().join(format!("ob-reseed-{}", uuid::Uuid::new_v4().simple()));
    create_private(&root, false).unwrap();
    let state = root.join("computer-vm");
    create_private(&state, false).unwrap();
    let identity = "a".repeat(64);
    let initialized = state.join(format!("root-{identity}.initialized"));
    let relays = app_relays::marker(&initialized);
    let recorder = recorder_record(&initialized);
    let record = || record_first_boot(&recorder, true, &relays, true, &initialized);
    let present = |path: &Path| private_file_exists(path).unwrap();

    // The first boot of this image, governed and with the Recorder.
    record().unwrap();
    assert!(present(&recorder) && present(&relays) && present(&initialized));

    // A Start stopped after the relay marker and before `initialized`: the next Start seeds the
    // root again (`launch_with` deletes a root overlay with no `initialized`).
    fs::remove_file(&initialized).unwrap();
    let again = record();
    println!("first boot recorded over a stopped one: {again:?}");
    again.unwrap();

    // The image is damaged: the parts store clears it with the files a Start derived from it, and
    // no record of its root's first boot is left for the image downloaded again.
    for path in per_image_files(&root, &identity) {
        fs::write(&path, b"derived").ok();
    }
    for path in per_image_files(&root, &identity) {
        fs::remove_file(&path).unwrap();
    }
    let left: Vec<String> = fs::read_dir(&state)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .filter(|name| name.starts_with(&format!("root-{identity}")))
        .collect();
    println!("left of the cleared image's root: {left:?}");
    assert!(left.is_empty(), "{left:?}");
    record().unwrap();
    assert!(present(&recorder) && present(&relays) && present(&initialized));
    let _ = fs::remove_dir_all(&root);
}

/// A root's first-boot records always speak for the root that is there: a Start stopped at any
/// point of clearing a damaged image, or before its first boot was recorded, leaves a state the
/// next Start boots from its seed, and a root seeded without the relay unit has no relay marker.
#[cfg(unix)]
#[test]
fn a_cleared_or_stopped_root_keeps_no_record_of_an_earlier_boot() {
    let root = std::env::temp_dir().join(format!("ob-clear-{}", uuid::Uuid::new_v4().simple()));
    create_private(&root, false).unwrap();
    let state = root.join("computer-vm");
    create_private(&state, false).unwrap();
    let identity = "b".repeat(64);
    let overlay = format!("root-{identity}.qcow2");
    let initialized = state.join(format!("root-{identity}.initialized"));
    let relays = app_relays::marker(&initialized);
    let present = |path: &Path| private_file_exists(path).unwrap();
    let private = |path: &Path| {
        if !present(path) {
            private_record(path).unwrap().sync_all().unwrap();
        }
    };
    let booted_governed = || {
        for path in per_image_files(&root, &identity) {
            private(&path);
        }
    };

    // A clear of the damaged image stopped after each of its files in turn, then the next Start.
    let files = per_image_files(&root, &identity);
    for stopped_after in 0..=files.len() {
        booted_governed();
        for path in &files[..stopped_after] {
            fs::remove_file(path).unwrap();
        }
        drop_unrecorded_root(&state, &overlay, &initialized).unwrap();
        let seen = format!(
            "stopped after {stopped_after} of {:?}: overlay {}, initialized {}, marker {}",
            files
                .iter()
                .map(|path| path.file_name().unwrap().to_string_lossy().into_owned())
                .collect::<Vec<_>>(),
            present(&state.join(&overlay)),
            present(&initialized),
            present(&relays),
        );
        println!("{seen}");
        // Recorded as booted only with the overlay that boot made; a marker only beside its record.
        assert!(
            !present(&initialized) || present(&state.join(&overlay)),
            "{seen}"
        );
        assert!(!present(&relays) || present(&initialized), "{seen}");
        assert!(
            !present(&recorder_record(&initialized)) || present(&initialized),
            "{seen}"
        );
    }

    // A governed first Start stopped after the marker and before `initialized`; the next Start
    // has no governed runtime and seeds the root without the relay unit.
    booted_governed();
    fs::remove_file(&initialized).unwrap();
    drop_unrecorded_root(&state, &overlay, &initialized).unwrap();
    record_first_boot(
        &recorder_record(&initialized),
        false,
        &relays,
        false,
        &initialized,
    )
    .unwrap();
    println!(
        "seeded without the relay unit: initialized {}, marker {}",
        present(&initialized),
        present(&relays)
    );
    assert!(present(&initialized));
    assert!(
        !present(&relays),
        "a root seeded without the relay unit kept a relay marker"
    );
    let _ = fs::remove_dir_all(&root);
}

/// Regression: the Recorder's record spoke for the whole Computer, not for a root. A root seeded
/// without the Recorder (a new image, or the same image after a repair) beside an older root's
/// record was trusted by a later Start with the Recorder, which then booted a guest whose seed
/// had no Recorder configuration.
#[cfg(unix)]
#[test]
fn a_start_with_the_recorder_never_trusts_another_roots_record() {
    let root = std::env::temp_dir().join(format!("ob-recorder-{}", uuid::Uuid::new_v4().simple()));
    create_private(&root, false).unwrap();
    let state = root.join("computer-vm");
    create_private(&state, false).unwrap();
    let boot = |identity: &str, with_recorder: bool| {
        let initialized = state.join(format!("root-{identity}.initialized"));
        record_first_boot(
            &recorder_record(&initialized),
            with_recorder,
            &app_relays::marker(&initialized),
            true,
            &initialized,
        )
        .unwrap();
        initialized
    };
    let start_with_recorder =
        |initialized: &Path| recorder_seeded(&recorder_record(initialized), true, false);

    // Image A seeded with the Recorder; then image B seeded without it.
    let a = boot(&"a".repeat(64), true);
    assert!(start_with_recorder(&a).is_ok());
    let b = boot(&"b".repeat(64), false);
    let trusted = start_with_recorder(&b);
    println!("another image's root, seeded without the Recorder: {trusted:?}");
    assert!(
        trusted.is_err(),
        "a Start with the Recorder trusted another root's record"
    );

    // Image A damaged and cleared, then seeded again without the Recorder.
    let identity = "a".repeat(64);
    for path in per_image_files(&root, &identity) {
        remove_if_present(&path).unwrap();
    }
    drop_unrecorded_root(&state, &format!("root-{identity}.qcow2"), &a).unwrap();
    let a = boot(&identity, false);
    let trusted = start_with_recorder(&a);
    println!("the same image's root, seeded again without the Recorder: {trusted:?}");
    assert!(
        trusted.is_err(),
        "a Start with the Recorder trusted the record of the root it replaced"
    );
    let _ = fs::remove_dir_all(&root);
}

/// Regression: a private base copy that failed its check stopped every Start. Now it is copied
/// again from the image this Start verified (beside it, checked, then renamed into place) and the
/// root overlay on it is kept as it was. A source that fails the same check moves nothing, and a
/// Start stopped with the base copy gone copies it again.
#[cfg(unix)]
#[test]
fn a_damaged_base_copy_is_copied_again_and_the_root_kept() {
    let root = std::env::temp_dir().join(format!("ob-base-{}", uuid::Uuid::new_v4().simple()));
    create_private(&root, false).unwrap();
    let state = root.join("computer-vm");
    create_private(&state, false).unwrap();
    let image = b"the verified Computer image".to_vec();
    let digest = format!("{:x}", Sha256::digest(&image));
    let source = root.join("store-image.qcow2");
    fs::write(&source, &image).unwrap();
    let base = prepare_base(&state, &source, &digest).unwrap();
    let overlay = state.join(format!("root-{digest}.qcow2"));
    let overlay_bytes = b"the root overlay as its first boot left it".to_vec();
    fs::write(&overlay, &overlay_bytes).unwrap();
    let flip = |path: &Path, mode: u32| {
        fs::set_permissions(path, fs::Permissions::from_mode(0o600)).unwrap();
        let mut bytes = fs::read(path).unwrap();
        bytes[0] ^= 0xff;
        fs::write(path, bytes).unwrap();
        fs::set_permissions(path, fs::Permissions::from_mode(mode)).unwrap();
    };
    let listing = || {
        let mut names: Vec<String> = fs::read_dir(&state)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    };

    flip(&base, 0o400);
    let repaired = prepare_base(&state, &source, &digest);
    println!(
        "a flipped byte in the base copy: {:?}; base is the image: {}; overlay byte-identical: {}",
        repaired.as_ref().map(|path| path.display().to_string()),
        fs::read(&base).unwrap() == image,
        fs::read(&overlay).unwrap() == overlay_bytes,
    );
    assert_eq!(repaired.unwrap(), base);
    assert_eq!(fs::read(&base).unwrap(), image);
    assert!(!writable(&fs::metadata(&base).unwrap()));
    assert_eq!(fs::read(&overlay).unwrap(), overlay_bytes);
    let names = vec![
        format!("base-{digest}.qcow2"),
        format!("root-{digest}.qcow2"),
    ];
    assert_eq!(listing(), names);

    // The source fails the check too: refused before anything is moved.
    flip(&base, 0o400);
    flip(&source, 0o600);
    let damaged = fs::read(&base).unwrap();
    let refused = prepare_base(&state, &source, &digest);
    println!(
        "the source damaged too: refused {}; base untouched: {}",
        refused.is_err(),
        fs::read(&base).unwrap() == damaged
    );
    assert!(refused.is_err());
    assert_eq!(fs::read(&base).unwrap(), damaged);
    assert_eq!(fs::read(&overlay).unwrap(), overlay_bytes);
    assert_eq!(listing(), names);

    // A Start stopped after the damaged copy was moved aside: the next one copies it again.
    flip(&source, 0o600);
    fs::set_permissions(&base, fs::Permissions::from_mode(0o600)).unwrap();
    fs::remove_file(&base).unwrap();
    assert_eq!(prepare_base(&state, &source, &digest).unwrap(), base);
    assert_eq!(fs::read(&base).unwrap(), image);
    assert_eq!(fs::read(&overlay).unwrap(), overlay_bytes);
    assert_eq!(listing(), names);
    let _ = fs::remove_dir_all(&root);
}

/// A governed guest's seed always carries the app relays' unit, Recorder or not, and holds the
/// stock Computer back until the unit is in place, as it does for the Recorder's.
#[test]
fn a_governed_seed_relays_the_app_without_the_recorder() {
    let user = Scratch::user_data(&"a".repeat(64), false, true).unwrap();
    let text = std::str::from_utf8(&user).unwrap();
    let config: Value =
        serde_json::from_str(text.strip_prefix("#cloud-config\n").unwrap()).unwrap();
    let paths: Vec<&str> = config["write_files"]
        .as_array()
        .unwrap()
        .iter()
        .map(|file| file["path"].as_str().unwrap())
        .collect();
    assert!(
        paths.contains(&"/etc/openbot-computer/managed.env.pending"),
        "{paths:?}"
    );
    assert!(
        paths.contains(
            &"/etc/systemd/system/openbot-managed-computer.service.d/31-vnext-app-relays.conf"
        ),
        "{paths:?}"
    );
    assert!(
        paths.contains(&"/etc/openbot-computer/app-relays.sh"),
        "{paths:?}"
    );
    let commands: Vec<String> = config["runcmd"]
        .as_array()
        .unwrap()
        .iter()
        .map(|command| {
            command
                .as_array()
                .unwrap()
                .iter()
                .map(|part| part.as_str().unwrap())
                .collect::<Vec<_>>()
                .join(" ")
        })
        .collect();
    assert_eq!(
        commands,
        [
            "systemctl daemon-reload",
            "/usr/bin/mv -- /etc/openbot-computer/managed.env.pending /etc/openbot-computer/managed.env",
            "systemctl start openbot-managed-computer.service",
        ]
    );
    // An ungoverned guest has no carrier to relay through, so its seed is as before.
    let plain = Scratch::user_data(&"a".repeat(64), false, false).unwrap();
    assert!(!std::str::from_utf8(&plain).unwrap().contains("app-relays"));
}

/// What a Bot's shell has in a real governed guest: `ping` (an unprivileged ICMP socket, after
/// `sudo openbot-apt update && sudo openbot-apt install iputils-ping`), UDP DNS at the gateway and
/// to the internet, and the app's port relayed to this computer.
///
/// Needs an Apple Silicon Mac with HVF and network, and a native bundle (OPENBOT_TEST_NATIVE_BUNDLE)
/// whose guest image is built from this branch's recipe (guest-image/build-image.rb, on Linux) and
/// whose qemu-egress is built from this branch.
#[cfg(all(test, unix))]
#[test]
#[ignore = "requires a built native OpenBot bundle with this branch's guest and carrier"]
fn bot_shell_has_ping_udp_and_the_app_relay() {
    let bundle = std::env::var_os("OPENBOT_TEST_NATIVE_BUNDLE").expect("set the real bundle path");
    let resources = PathBuf::from(bundle).join("Contents/Resources/native-vnext");
    let manifest = fs::read(resources.join("manifest.json")).unwrap();
    let profile = Runtime::verify(
        &resources,
        &format!("{:x}", Sha256::digest(manifest)),
        "embedded-postgres",
    )
    .unwrap();
    let app = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    let app_port = app.local_addr().unwrap().port();
    thread::spawn(move || {
        for mut connection in app.incoming().flatten() {
            let _ = connection.read(&mut [0; 1024]);
            let _ = connection.write_all(
                b"HTTP/1.1 200 OK\r\nContent-Length: 10\r\nConnection: close\r\n\r\napp-relay!",
            );
        }
    });
    let installation = Scratch::new().unwrap();
    let token = random_hex();
    let mut computer = ManagedComputer::launch_relaying(
        &profile,
        &installation.0,
        &token,
        None,
        &[app_port],
        None,
    )
    .unwrap();
    let client = reqwest::blocking::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(180))
        .build()
        .unwrap();
    let exec = |command: String| -> Value {
        client
            .post(format!("{}/exec", computer.origin()))
            .bearer_auth(&token)
            .header("x-openbot-bot-id", "vm-parity-fixture")
            .json(&json!({ "command": command }))
            .send()
            .unwrap()
            .error_for_status()
            .unwrap()
            .json()
            .unwrap()
    };
    // The Bot's network policy, pushed as the server pushes it (`PUT /egress-policy`, the computer's
    // token in `x-openbot-computer-token`): until one arrives the computer's filter refuses every
    // connection. A Personal install's Bot gets `allow_all`.
    client
        .put(format!("{}/egress-policy", computer.origin()))
        .header("x-openbot-computer-token", &token)
        .header("x-openbot-bot-id", "vm-parity-fixture")
        .json(&json!({ "policy": { "mode": "allow_all", "rules": [] } }))
        .send()
        .unwrap()
        .error_for_status()
        .expect("the computer takes the Bot's network policy");
    let ran = exec(
        "bun -e 'console.log((await fetch(\"http://deb.debian.org/debian/\")).status)'".into(),
    );
    println!("through the filter: {ran}");
    assert_eq!(
        ran["stdout"].as_str().map(str::trim),
        Some("200"),
        "the Bot's shell through its computer's filter: {ran}"
    );
    let ran = exec(
        "sudo openbot-apt update && sudo openbot-apt install -y iputils-ping && ping -c 1 -W 3 1.1.1.1"
            .into(),
    );
    println!("ping: {ran}");
    assert_eq!(ran["exitCode"], 0, "ping from a Bot's shell: {ran}");
    let dns = r#"const dgram = require("node:dgram");
const query = Buffer.from("000101000001000000000000076578616d706c6503636f6d0000010001", "hex");
const ask = (host) => new Promise((done, fail) => {
  const socket = dgram.createSocket("udp4");
  const timer = setTimeout(() => { socket.close(); fail(new Error(host + " gave no answer")); }, 4000);
  socket.on("message", (answer) => { clearTimeout(timer); socket.close(); done(answer.length); });
  socket.send(query, 53, host);
});
console.log(await ask("192.0.2.1"), await ask("1.1.1.1"));"#;
    let ran = exec(format!("bun -e '{dns}'"));
    println!("udp: {ran}");
    assert_eq!(ran["exitCode"], 0, "UDP DNS from a Bot's shell: {ran}");
    let ran = exec(format!(
        "bun -e 'console.log(await (await fetch(\"http://127.0.0.1:{app_port}/\")).text())'"
    ));
    println!("relay: {ran}");
    assert_eq!(
        ran["stdout"].as_str().map(str::trim),
        Some("app-relay!"),
        "{ran}"
    );
    computer.stop().unwrap();
}

#[cfg(all(test, unix))]
#[test]
#[ignore = "requires a built native OpenBot bundle"]
fn computer_broker_retains_its_port_after_the_accept_worker_exits() {
    let bundle = std::env::var_os("OPENBOT_TEST_NATIVE_BUNDLE").expect("set the real bundle path");
    let resources = PathBuf::from(bundle).join("Contents/Resources/native-vnext");
    let manifest = fs::read(resources.join("manifest.json")).unwrap();
    let profile = Runtime::verify(
        &resources,
        &format!("{:x}", Sha256::digest(manifest)),
        "embedded-postgres",
    )
    .unwrap();
    let installation = Scratch::new().unwrap();
    let mut computer =
        ManagedComputer::launch(&profile, &installation.0, &random_hex(), None).unwrap();
    let listener = computer.listener.as_mut().unwrap();
    let address = (Ipv4Addr::LOCALHOST, listener.port);
    listener.stop.take().unwrap().send(()).unwrap();
    listener.worker.take().unwrap().join().unwrap();

    // Only check socket ownership. The test never accepts or sends traffic on this port.
    let reserved =
        TcpListener::bind(address).is_err_and(|error| error.kind() == io::ErrorKind::AddrInUse);
    println!("managed Computer broker retained after accept worker exit: {reserved}");
    computer.stop().unwrap();
    assert!(TcpListener::bind(address).is_ok());
    assert!(
        reserved,
        "the accept worker released the owner's reserved port"
    );
}

/**
FOUND ON A WINDOWS START (Dec 2026): QEMU stopped 0.3 s after launch ("WHPX: Failed to emulate MMIO
access"), and the window's technical details said only that a connection was reset (os error
10054); the main log never said QEMU had stopped. A Computer that stops while it starts says so,
with its exit status and the last lines it printed. A shell that prints one line and exits stands in
for QEMU, through the same launch and check.
*/
#[cfg(all(test, unix))]
#[test]
fn a_computer_that_stops_while_starting_says_so_with_its_last_lines() {
    let root = Scratch::new().unwrap();
    let directory = root.0.canonicalize().unwrap();
    let log = native_log::Log::open(&directory, native_log::Part::Computer).unwrap();
    // An earlier start's line, before this one's: never this start's.
    log.write_line(b"qemu-system: an earlier start").unwrap();
    let from = log.end();
    let args: Vec<OsString> = vec![
        "-c".into(),
        "echo 'qemu-system: guest token=hunter2-not-for-errors' >&2; \
         echo 'qemu-system: WHPX: Failed to emulate MMIO access' >&2; exit 3"
            .into(),
    ];
    let spec = Launch {
        executable: Path::new("/bin/sh"),
        directory: &directory,
        args: &args,
        env: &[],
        port: free_port().unwrap(),
        health_path: READY,
        timeout: Duration::from_secs(10),
        log: Some(&log),
    };
    let error = OwnedChild::launch_with_vm_registration(spec, |_, _| {
        // QEMU's end of a relay goes with it: the check sees a reset connection.
        thread::sleep(Duration::from_millis(300));
        Err::<(), _>(io::Error::from(io::ErrorKind::ConnectionReset))
    })
    .err()
    .expect("a Computer that stopped never starts");
    let problem = start_problem("Verify governed QEMU guest", error, &log, from);
    assert_eq!(
        problem.said,
        "OpenBot could not start its owned managed Computer."
    );
    let detail = problem.detail.unwrap();
    assert!(
        detail.contains("The Computer stopped while starting"),
        "{detail}"
    );
    assert!(detail.contains("exit status: 3"), "{detail}");
    assert!(
        detail.contains("qemu-system: WHPX: Failed to emulate MMIO access"),
        "{detail}"
    );
    assert!(!detail.contains("hunter2"), "{detail}");
    assert!(!detail.contains("an earlier start"), "{detail}");
    // The cause is said once.
    assert_eq!(detail.matches("connection reset").count(), 1, "{detail}");
}

#[cfg(all(test, unix))]
pub(super) fn prove_loss(profile: &Runtime, root: &Path, token: &str) {
    use std::net::TcpStream;

    let mut computer = ManagedComputer::launch(profile, root, token, None).unwrap();
    let broker = (
        Ipv4Addr::LOCALHOST,
        computer.listener.as_ref().unwrap().port,
    );
    let client = reqwest::blocking::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(10))
        .build()
        .unwrap();
    let post = |path: &str, body: Value| -> Value {
        client
            .post(format!("{}{path}", computer.origin()))
            .bearer_auth(token)
            .header("x-openbot-bot-id", "vm-lifecycle-fixture")
            .json(&body)
            .send()
            .unwrap()
            .error_for_status()
            .unwrap()
            .json()
            .unwrap()
    };
    let file = "managed-vm-fixture.txt";
    let marker = "synthetic-openbot-managed-vm";
    post("/files/write", json!({ "path": file, "contents": marker }));
    assert_eq!(post("/files/read", json!({ "path": file }))["text"], marker);
    let shell = post("/exec", json!({ "command": "cat managed-vm-fixture.txt" }));
    assert_eq!(shell["exitCode"], 0);
    assert_eq!(shell["stdout"], marker);
    println!("stock guest shell and files round-tripped the fixture");

    let guest = {
        let mut owned = computer.child.lock().unwrap();
        let connection = owned
            .open_owned_connection(Instant::now() + Duration::from_secs(3))
            .unwrap();
        connection.peer_addr().unwrap()
    };
    let mut monitor = Qmp::connect(&computer.scratch.0.join(QMP_SOCKET)).unwrap();
    monitor.command("quit", json!({})).unwrap();
    assert!(computer
        .child
        .lock()
        .unwrap()
        .wait_for_exit(Duration::from_secs(10))
        .unwrap());

    // The broker must still own its port and must never proxy to a replacement on QEMU's port.
    assert_eq!(
        TcpListener::bind(broker).unwrap_err().kind(),
        io::ErrorKind::AddrInUse
    );
    let replacement = TcpListener::bind(guest).unwrap();
    replacement.set_nonblocking(true).unwrap();
    let mut connection = TcpStream::connect(broker).unwrap();
    connection
        .set_read_timeout(Some(Duration::from_secs(4)))
        .unwrap();
    let _ = connection.write_all(b"GET /health/working HTTP/1.1\r\nHost: localhost\r\n\r\n");
    match connection.read(&mut [0]) {
        Ok(0) => {}
        Err(error) if error.kind() == io::ErrorKind::ConnectionReset => {}
        result => panic!("lost Computer broker did not close the connection: {result:?}"),
    }
    assert_eq!(
        replacement.accept().unwrap_err().kind(),
        io::ErrorKind::WouldBlock
    );
    computer.stop().unwrap();
    assert!(TcpListener::bind(broker).is_ok());
    println!(
        "lost managed Computer refused the replacement listener and released its broker on Stop"
    );
}

/// A single-directory ISO 9660 volume (no extensions) holding small files. Linux reads the
/// level-1 names in lower case without their `.;1` suffix, which is what NoCloud expects.
#[cfg(windows)]
fn iso9660(label: &str, files: &[(&str, &[u8])]) -> Vec<u8> {
    const SECTOR: usize = 2048;
    const ROOT: u32 = 20;
    fn both16(value: u16) -> [u8; 4] {
        let [a, b] = value.to_le_bytes();
        [a, b, b, a]
    }
    fn both32(value: u32) -> [u8; 8] {
        let little = value.to_le_bytes();
        let big = value.to_be_bytes();
        [
            little[0], little[1], little[2], little[3], big[0], big[1], big[2], big[3],
        ]
    }
    fn record(name: &[u8], extent: u32, length: u32, directory: bool) -> Vec<u8> {
        let mut entry = vec![0u8; 33];
        entry[2..10].copy_from_slice(&both32(extent));
        entry[10..18].copy_from_slice(&both32(length));
        entry[18..25].copy_from_slice(&[80, 1, 1, 0, 0, 0, 0]);
        entry[25] = if directory { 2 } else { 0 };
        entry[28..32].copy_from_slice(&both16(1));
        entry[32] = name.len() as u8;
        entry.extend_from_slice(name);
        if entry.len() % 2 == 1 {
            entry.push(0);
        }
        entry[0] = entry.len() as u8;
        entry
    }
    let mut sorted = files.to_vec();
    sorted.sort_by_key(|(name, _)| *name);
    let mut directory = record(&[0], ROOT, SECTOR as u32, true);
    directory.extend(record(&[1], ROOT, SECTOR as u32, true));
    let mut next = ROOT + 1;
    let mut extents = Vec::new();
    for (name, data) in &sorted {
        directory.extend(record(
            format!("{name}.;1").as_bytes(),
            next,
            data.len() as u32,
            false,
        ));
        extents.push((next, *data));
        next += data.len().div_ceil(SECTOR).max(1) as u32;
    }
    assert!(
        directory.len() <= SECTOR,
        "the seed directory fits one sector"
    );
    let mut image = vec![0u8; next as usize * SECTOR];
    let volume = &mut image[16 * SECTOR..17 * SECTOR];
    volume[0] = 1;
    volume[1..6].copy_from_slice(b"CD001");
    volume[6] = 1;
    volume[8..72].fill(b' ');
    volume[40..40 + label.len()].copy_from_slice(label.as_bytes());
    volume[80..88].copy_from_slice(&both32(next));
    volume[120..124].copy_from_slice(&both16(1));
    volume[124..128].copy_from_slice(&both16(1));
    volume[128..132].copy_from_slice(&both16(SECTOR as u16));
    volume[132..140].copy_from_slice(&both32(10));
    volume[140..144].copy_from_slice(&18u32.to_le_bytes());
    volume[148..152].copy_from_slice(&19u32.to_be_bytes());
    volume[156..190].copy_from_slice(&record(&[0], ROOT, SECTOR as u32, true));
    volume[190..813].fill(b' ');
    for date in 0..4 {
        let start = 813 + date * 17;
        volume[start..start + 16].fill(b'0');
    }
    volume[881] = 1;
    let terminator = &mut image[17 * SECTOR..18 * SECTOR];
    terminator[0] = 255;
    terminator[1..6].copy_from_slice(b"CD001");
    terminator[6] = 1;
    // One path-table entry, the root: little-endian table, then big-endian table.
    let little = &mut image[18 * SECTOR..18 * SECTOR + 10];
    little[0] = 1;
    little[2..6].copy_from_slice(&ROOT.to_le_bytes());
    little[6..8].copy_from_slice(&1u16.to_le_bytes());
    let big = &mut image[19 * SECTOR..19 * SECTOR + 10];
    big[0] = 1;
    big[2..6].copy_from_slice(&ROOT.to_be_bytes());
    big[6..8].copy_from_slice(&1u16.to_be_bytes());
    image[ROOT as usize * SECTOR..ROOT as usize * SECTOR + directory.len()]
        .copy_from_slice(&directory);
    for (extent, data) in extents {
        let start = extent as usize * SECTOR;
        image[start..start + data.len()].copy_from_slice(data);
    }
    image
}

/// Windows counterparts of the Mac launcher's sidecar helpers.
#[cfg(windows)]
mod windows_host {
    use openbot_desktop_lib::{problem::Problem, quiet};
    use std::{
        ffi::{OsStr, OsString},
        net::{Ipv4Addr, TcpListener},
        path::Path,
        process::{Command, Output},
        time::Duration,
    };
    use zeroize::Zeroizing;

    /// A clear refusal on a Windows without AF_UNIX: the VM's control channels have no TCP
    /// fallback.
    pub(crate) fn require_unix_sockets() -> Result<(), Problem> {
        openbot_desktop_lib::native_vnext_process::require_unix_sockets().map_err(|error| {
            Problem::with(
                "OpenBot could not start its owned managed Computer: this version of Windows is too old.",
                format!("The Computer's private control channel needs AF_UNIX sockets: {error}"),
            )
        })
    }

    /// A connection to the AF_UNIX socket at `path` in the private run directory.
    pub(crate) fn connect_unix(path: &Path) -> std::io::Result<std::net::TcpStream> {
        openbot_desktop_lib::native_vnext_process::connect_unix(&super::plain(path))
    }

    pub(crate) fn free_port() -> Result<u16, Problem> {
        TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
            .and_then(|listener| listener.local_addr())
            .map(|address| address.port())
            .map_err(super::problem)
    }

    /// The cloud-init instance identity is only read on the boot that seeds a fresh disk.
    pub(crate) fn credential(
        _: &Path,
        _: &str,
        mint: impl FnOnce() -> String,
    ) -> Result<Zeroizing<String>, Problem> {
        Ok(Zeroizing::new(mint()))
    }

    pub(crate) fn random_hex() -> String {
        format!(
            "{}{}",
            uuid::Uuid::new_v4().simple(),
            uuid::Uuid::new_v4().simple()
        )
    }

    pub(crate) fn pair(name: impl AsRef<OsStr>, value: impl AsRef<OsStr>) -> (OsString, OsString) {
        (name.as_ref().into(), value.as_ref().into())
    }

    pub(crate) fn run(command: &mut Command, step: &str) -> Result<Output, Problem> {
        let output = quiet::output_within(command, Duration::from_secs(120))
            .map_err(|error| super::problem(format!("{step}: {error}")))?;
        if output.status.success() {
            Ok(output)
        } else {
            Err(super::problem(format!("{step}: {}", output.status)))
        }
    }
}

#[cfg(all(test, windows))]
mod windows_tests {
    use super::*;
    use openbot_desktop_lib::{native_parts::PartsPolicy, native_vnext_process};

    /// A guest started again on its own disk ("Restart to update") gets as long as its first boot.
    /// Checked as the test is compiled, so a Windows cross-build fails on it too.
    #[test]
    fn a_later_boot_gets_as_long_as_the_first() {
        const {
            assert!(boot_limit(false).as_secs() == native_vnext_process::FIRST_BOOT_LIMIT.as_secs())
        };
    }

    fn env_path(name: &str) -> PathBuf {
        PathBuf::from(std::env::var_os(name).unwrap_or_else(|| panic!("set {name}")))
    }

    /// A real AF_UNIX listener, as QEMU makes one for `-qmp unix:<path>,server=on`.
    struct UnixListener(::windows::Win32::Networking::WinSock::SOCKET);

    impl Drop for UnixListener {
        fn drop(&mut self) {
            let _ = unsafe { ::windows::Win32::Networking::WinSock::closesocket(self.0) };
        }
    }

    fn bind_unix(path: &Path) -> io::Result<UnixListener> {
        use ::windows::Win32::Networking::WinSock::{
            bind, listen, WSAGetLastError, WSASocketW, ADDRESS_FAMILY, AF_UNIX, SOCKADDR,
            SOCKADDR_UN, SOCK_STREAM, WSA_FLAG_NO_HANDLE_INHERIT,
        };
        let bytes = path.to_str().unwrap().as_bytes();
        let mut address = SOCKADDR_UN {
            sun_family: ADDRESS_FAMILY(AF_UNIX),
            ..Default::default()
        };
        if bytes.len() >= address.sun_path.len() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                format!("does not fit sun_path: {}", path.display()),
            ));
        }
        for (slot, byte) in address.sun_path.iter_mut().zip(bytes) {
            *slot = *byte as i8;
        }
        // std starts Winsock with its first socket.
        drop(std::net::TcpListener::bind("127.0.0.1:0"));
        let socket = unsafe {
            WSASocketW(
                i32::from(AF_UNIX),
                SOCK_STREAM.0,
                0,
                None,
                0,
                WSA_FLAG_NO_HANDLE_INHERIT,
            )
        }
        .map_err(io::Error::other)?;
        let listener = UnixListener(socket);
        let length = (std::mem::offset_of!(SOCKADDR_UN, sun_path) + bytes.len() + 1) as i32;
        if unsafe {
            bind(
                socket,
                (&address as *const SOCKADDR_UN).cast::<SOCKADDR>(),
                length,
            )
        } != 0
            || unsafe { listen(socket, 4) } != 0
        {
            return Err(io::Error::from_raw_os_error(unsafe { WSAGetLastError() }.0));
        }
        Ok(listener)
    }

    /// Regression (a Windows profile folder name over 28 bytes made the Computer's control socket
    /// paths too long for AF_UNIX, so the Computer never started): under a 60-byte profile name,
    /// the run folder Start makes takes a real AF_UNIX listener at each of its socket paths, the
    /// longest hot-plugged one included, the owner reaches each, and the folder is the current
    /// user's alone.
    #[test]
    fn windows_run_folder_takes_its_sockets_under_a_long_profile_name() {
        let top = std::env::temp_dir().join(format!("ob-{}", Uuid::new_v4().simple()));
        let name = "n".repeat(60);
        let root = top
            .join("Users")
            .join(&name)
            .join(r"AppData\Local\OpenBot\Self-Contained\personal");
        fs::create_dir_all(&root).unwrap();
        let scratch = Scratch::for_sockets(&root).unwrap();
        let directory = plain(&scratch.0);
        println!("WIN_RUN_FOLDER={}", directory.display());
        assert!(native_vnext_process::owner_only(&directory).unwrap());
        native_vnext_process::require_private_directory(&directory).unwrap();
        let text = directory.to_string_lossy().into_owned();
        windows_control_args(&text).unwrap();
        for socket in [
            WINDOWS_QMP_SOCKET,
            WINDOWS_SHARE_SOCKET,
            WINDOWS_PLUG_SOCKET_MAX,
        ] {
            let path = PathBuf::from(windows_socket_path(&text, socket).unwrap());
            let listener = bind_unix(&path).unwrap();
            windows_host::connect_unix(&path).unwrap();
            println!(
                "WIN_SOCKET_BOUND={} ({} bytes)",
                path.display(),
                path.as_os_str().len()
            );
            drop(listener);
        }
        drop(scratch);
        let _ = fs::remove_dir_all(&top);
    }

    /// The run folder in the machine's program data folder keeps its name while the run holds it:
    /// renaming or removing it fails, so no folder can be put in its place while QEMU runs. Once
    /// the run ends, the folder is removed.
    #[test]
    fn windows_run_folder_cannot_be_renamed_or_removed_during_the_run() {
        let root = std::env::temp_dir().join(format!("ob-{}", Uuid::new_v4().simple()));
        fs::create_dir_all(&root).unwrap();
        let scratch = Scratch::for_sockets(&root).unwrap();
        let folder = scratch.0.clone();
        let aside = folder.with_file_name(format!("ob-aside-{}", Uuid::new_v4().simple()));
        let renamed = fs::rename(&folder, &aside);
        let _ = fs::rename(&aside, &folder);
        assert!(
            renamed.is_err(),
            "the run folder was renamed during the run"
        );
        assert!(
            fs::remove_dir(&folder).is_err(),
            "the run folder was removed during the run"
        );
        assert!(folder.is_dir());
        drop(scratch);
        assert!(!folder.exists(), "the run folder outlived the run");
        let _ = fs::remove_dir_all(&root);
    }

    /// The VM's control channels as Start builds them on Windows, against a real QEMU: the owner
    /// drives QMP, adds a share chardev and reaches every socket; another local user, run by the
    /// harness while this waits, must be refused (it writes `probe.done` beside `endpoints.txt`).
    #[test]
    #[ignore = "requires QEMU (OPENBOT_TEST_QEMU) and a second local user run by the harness"]
    fn windows_control_channels_serve_only_the_owner() {
        let qemu = env_path("OPENBOT_TEST_QEMU");
        let shared = env_path("OPENBOT_TEST_SHARED");
        let root = env_path("OPENBOT_TEST_NATIVE_ROOT");
        create_private(&root, true).unwrap();
        let scratch = Scratch::for_sockets(&root).unwrap();
        let directory = plain(&scratch.0);
        let [qmp_flag, qmp, share_flag, share] =
            windows_control_args(&directory.to_string_lossy()).unwrap();
        println!("WIN_RUN_FOLDER={}", directory.display());
        let mut command = Command::new(&qemu);
        command
            .args([
                "-machine",
                "q35,accel=tcg",
                "-cpu",
                "Nehalem-v1",
                "-smp",
                "2",
                "-m",
                "512",
                "-display",
                "none",
                "-monitor",
                "none",
                "-serial",
                "null",
                "-nodefaults",
                "-no-user-config",
            ])
            .args([&qmp_flag, &qmp])
            .args(["-device", VIRTIO_SERIAL_BUS])
            .args([&share_flag, &share])
            .args([
                "-device",
                &format!(
                    "virtserialport,bus=guest-policy-bus.0,chardev=hostshare,name={}",
                    native_host_access::GUEST_AGENT_PORT
                ),
            ])
            .current_dir(&directory);
        println!("WIN_QEMU_ARGS={:?}", command.get_args().collect::<Vec<_>>());
        let mut child = command.spawn().unwrap();
        let socket = |name: &str| directory.join(name);
        let deadline = Instant::now() + Duration::from_secs(20);
        let mut monitor = loop {
            match windows_host::connect_unix(&socket(WINDOWS_QMP_SOCKET)) {
                Ok(stream) => break Qmp::with(stream).unwrap(),
                Err(_) if Instant::now() < deadline => thread::sleep(Duration::from_millis(100)),
                Err(error) => panic!("QMP: {error}"),
            }
        };
        println!(
            "WIN_OWNER_QUERY_STATUS={}",
            monitor.command("query-status", json!({})).unwrap()
        );
        let plug = windows_socket_path(&directory.to_string_lossy(), "p0.sock").unwrap();
        monitor
            .command(
                "chardev-add",
                native_host_access::socket_chardev("hs0", &plug),
            )
            .unwrap();
        drop(monitor);
        let endpoints = [
            format!("qmp=unix:{}", socket(WINDOWS_QMP_SOCKET).display()),
            format!("share=unix:{}", socket(WINDOWS_SHARE_SOCKET).display()),
            format!("op=unix:{plug}"),
        ];
        fs::write(shared.join("endpoints.txt"), endpoints.join("\r\n")).unwrap();
        let probed = shared.join("probe.done");
        let deadline = Instant::now() + Duration::from_secs(240);
        while !probed.exists() && Instant::now() < deadline {
            // exact-wait: polls a local file this test's guest writes
            thread::sleep(Duration::from_millis(200));
        }
        println!("WIN_PROBE_DONE={}", probed.exists());
        // The owner still reaches every channel, and a share stream clones as the folder share's
        // server needs.
        let control = windows_host::connect_unix(&socket(WINDOWS_SHARE_SOCKET)).unwrap();
        control.try_clone().unwrap();
        let share = windows_host::connect_unix(Path::new(&plug)).unwrap();
        share.try_clone().unwrap();
        share
            .set_read_timeout(Some(Duration::from_millis(200)))
            .unwrap();
        println!("WIN_OWNER_SHARE_AND_PLUG=connected, cloned");
        let mut monitor =
            Qmp::with(windows_host::connect_unix(&socket(WINDOWS_QMP_SOCKET)).unwrap()).unwrap();
        println!(
            "WIN_OWNER_QUERY_CHARDEV={}",
            monitor.command("query-chardev", json!({})).unwrap()
        );
        let _ = monitor.command("quit", json!({}));
        let deadline = Instant::now() + Duration::from_secs(15);
        let status = loop {
            if let Some(status) = child.try_wait().unwrap() {
                break status;
            }
            assert!(Instant::now() < deadline, "QEMU did not quit");
            thread::sleep(Duration::from_millis(100));
        };
        println!("WIN_OWNER_STOP=QEMU exited {status}");
        assert!(status.success());
        assert!(probed.exists());
    }

    #[test]
    #[ignore = "requires WHPX, the thin Windows fixture package and its loopback guest feed"]
    fn windows_thin_computer_downloads_and_boots_its_guest_under_whpx() {
        let started = Instant::now();
        let resources = env_path("OPENBOT_TEST_NATIVE_RESOURCES");
        let manifest = fs::read(resources.join("manifest.json")).unwrap();
        let profile = Runtime::verify(
            &resources,
            &format!("{:x}", Sha256::digest(manifest)),
            "embedded-postgres",
        )
        .unwrap();
        assert!(!profile.declares_resource("computer-vm/base.qcow2").unwrap());
        println!(
            "WIN_PROFILE=verified thin x86_64-pc-windows-msvc package (no bundled base.qcow2)"
        );

        // Prepare's guard: the signed descriptor verifies before any installation state exists.
        let policy = PartsPolicy::compiled()
            .unwrap()
            .expect("a native parts policy");
        let descriptor = policy
            .check_source(PartKind::Guest, &policy.client().unwrap())
            .unwrap();
        println!(
            "WIN_PREPARE_DESCRIPTOR=verified sequence={} sha256={} bytes={}",
            descriptor.sequence, descriptor.asset.sha256, descriptor.asset.byte_length
        );

        let root = env_path("OPENBOT_TEST_NATIVE_ROOT");
        create_private(&root, false).unwrap();
        let token = random_hex();
        let mut computer = ManagedComputer::launch(&profile, &root, &token, None).unwrap();
        let (bytes, size) = guest_download_progress();
        println!("WIN_GUEST_DOWNLOAD={bytes}/{size}");
        assert_eq!(
            (bytes, size),
            (descriptor.asset.byte_length, descriptor.asset.byte_length)
        );
        let parts = NativeHost::from_build()
            .unwrap()
            .unwrap()
            .parts_root()
            .unwrap();
        for private in [parts.join("guest"), root.join("computer-vm")] {
            native_vnext_process::require_private_directory(&private).unwrap();
            println!(
                "WIN_PRIVATE_DIR={}=owner-only protected DACL, no reparse points",
                private.display()
            );
        }

        let pid = computer.child.lock().unwrap().pid();
        let query =
            format!("(Get-CimInstance Win32_Process -Filter 'ProcessId={pid}').CommandLine");
        let line = Command::new("powershell.exe")
            .args(["-NoProfile", "-NonInteractive", "-Command", &query])
            .output()
            .unwrap();
        let line = String::from_utf8_lossy(&line.stdout).trim().to_owned();
        println!("WIN_QEMU_PID={pid}");
        println!("WIN_QEMU_COMMAND_LINE={line}");
        assert!(line.contains("qemu-system-x86_64.exe") && line.contains("q35,accel=whpx"));
        let accelerator = {
            let mut child = computer.child.lock().unwrap();
            open_monitor(&computer.scratch.0, &mut child)
                .unwrap()
                .command("query-accelerators", json!({}))
                .unwrap()
        };
        println!("WIN_QMP_ACCELERATOR={accelerator}");
        assert_eq!(accelerator["enabled"], "whpx");

        computer.prove(&token).unwrap();
        let health = reqwest::blocking::Client::builder()
            .no_proxy()
            .timeout(Duration::from_secs(10))
            .build()
            .unwrap()
            .get(format!("{}{READY}", computer.origin()))
            .send()
            .map(|response| response.status());
        println!(
            "WIN_COMPUTER_READY=governed readiness, 401/404 credential checks, broker {READY} {health:?} after {}s",
            started.elapsed().as_secs()
        );

        let child = Arc::clone(&computer.child);
        let stopping = Instant::now();
        computer.stop().unwrap();
        let owned = child.lock().unwrap();
        let active = owned.active_processes().unwrap();
        println!(
            "WIN_STOP_JOB_ACTIVE_PROCESSES={active} after {}s",
            stopping.elapsed().as_secs()
        );
        assert_eq!(active, 0);
        assert!(owned.wait_for_exit(Duration::ZERO).unwrap());
        assert_eq!(health.unwrap(), 200);
        println!(
            "WIN_THIN_COMPUTER=pass elapsed={}s",
            started.elapsed().as_secs()
        );
    }
}

#[cfg(all(test, unix))]
mod crash_tests {
    use super::*;
    use std::process::Stdio;

    const CHILD: &str = "OPENBOT_TEST_RUN_FOLDER_CRASH_CHILD";
    const TOKEN: &str = "0123456789abcdef0123456789abcdef-crash-test-token";

    /// The app killed (SIGKILL) during a first Start, after the initialization media holding the
    /// Computer's token was written: the next Start leaves none of that run's folder behind. The
    /// child is this same test binary, making the run folder and its media as Start does.
    #[test]
    fn a_crash_during_start_leaves_no_token_for_the_next_start() {
        if std::env::var_os(CHILD).is_some() {
            let scratch = Scratch::new().unwrap();
            scratch.seed(TOKEN, "crash-test", false, false).unwrap();
            println!("RUN_FOLDER={}", scratch.0.display());
            io::stdout().flush().unwrap();
            thread::sleep(Duration::from_secs(60));
            return;
        }
        let mut child = Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "native_computer_vm::crash_tests::a_crash_during_start_leaves_no_token_for_the_next_start",
                "--nocapture",
                "--test-threads=1",
            ])
            .env(CHILD, "1")
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
        let folder = loop {
            let line = lines
                .next()
                .expect("the child named its run folder")
                .unwrap();
            // After the harness's own "test <name> ... " on the same line.
            if let Some((_, path)) = line.split_once("RUN_FOLDER=") {
                break PathBuf::from(path);
            }
        };
        child.kill().unwrap();
        child.wait().unwrap();
        let seed = fs::read(folder.join("seed.iso")).unwrap();
        assert!(
            seed.windows(TOKEN.len())
                .any(|window| window == TOKEN.as_bytes()),
            "the media holds the token"
        );
        println!(
            "CRASH_LEFT={} with seed.iso holding the token",
            folder.display()
        );

        let next = Scratch::new().unwrap();
        let left = folder.exists();
        drop(next);
        let _ = fs::remove_dir_all(&folder);
        println!("NEXT_START_LEFT_IT={left}");
        assert!(
            !left,
            "the crashed run's folder, with the token, was left: {}",
            folder.display()
        );
    }
}
