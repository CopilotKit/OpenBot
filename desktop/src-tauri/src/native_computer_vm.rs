//! Apple Silicon managed Computer in an owned Linux guest.

use crate::{
    native_intelligence::{
        credential, free_port, pair, random_hex,
        recorder::{GuestRecorderRelay, RecorderEndpoint, GUEST_PORT},
        run,
    },
    native_lifecycle::{create_private, private_record},
    native_qemu_egress::{self, EgressCarrier},
    native_qemu_guest_ready::GuestReadiness,
    native_vnext::Profile,
};
use openbot_desktop_lib::{
    early_downloads::Progress,
    native_guest_delivery::{self as delivery, DeliveryError, GuestCache, GuestPolicy},
    native_vnext_process::{Launch, OwnedChild},
    problem::Problem,
};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    ffi::OsString,
    fs,
    io::{self, BufRead, BufReader, Read, Write},
    net::{Ipv4Addr, TcpListener},
    os::unix::{
        fs::{MetadataExt, PermissionsExt},
        net::UnixStream,
    },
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
const QMP_SOCKET: &str = "monitor.sock";
const GUEST_POLICY_MARKER: &str = "computer-vm/guest-policy-runtime";
const GUEST_POLICY_VERSION: &[u8] = b"stock-qemu-egress-v1\n";
const GUEST_DELIVERY: &str = "computer-vm/guest-delivery.json";
// Sparse: the data disk only holds what the stock workspace and browser profiles write.
const DATA_DISK_SIZE: &str = "16G";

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
}

impl ManagedComputer {
    pub(super) fn launch(
        profile: &Profile,
        root: &Path,
        token: &str,
        recorder: Option<&RecorderEndpoint>,
    ) -> Result<Self, Problem> {
        let qemu = profile.verified_resource("computer-vm/bin/qemu-system-aarch64", true)?;
        let image_tool = profile.verified_resource("computer-vm/bin/qemu-img", true)?;
        let firmware =
            profile.verified_resource("computer-vm/share/edk2-aarch64-code.fd", false)?;
        let variables = profile.verified_resource("computer-vm/share/edk2-arm-vars.fd", false)?;
        let (kind, source, base_digest) = if profile.declares_resource("computer-vm/base.qcow2")? {
            let (source, digest) =
                profile.verified_resource_with_digest("computer-vm/base.qcow2", false)?;
            (GuestSource::Bundled, source, digest)
        } else {
            let policy = guest_policy(profile)?
                .ok_or_else(|| problem("This native package declares no Computer image."))?;
            let cache =
                GuestCache::with_client(root, policy, guest_client()?).map_err(guest_problem)?;
            let image = cache
                .select(&image_tool, &GuestProgress::stoppable())
                .map_err(guest_problem)?
                .into_image();
            let digest = image.descriptor().sha256().to_owned();
            log::info!(
                "[guest] starting the Computer image sequence {} ({digest})",
                image.descriptor().sequence()
            );
            (GuestSource::Delivered, image.path().to_owned(), digest)
        };
        profile.verify_resource_directory("computer-vm/bin")?;
        profile.verify_resource_directory("computer-vm/lib")?;
        profile.verify_resource_directory("computer-vm/share")?;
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
            Some(profile.verified_resource(native_qemu_egress::RESOURCE, true)?)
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
                None,
            ),
            GuestSource::Delivered => {
                let root = format!("root-{base_digest}.qcow2");
                let initialized = state.join(format!("root-{base_digest}.initialized"));
                // A root overlay whose first boot was never recorded holds only a cut-off guest
                // initialization; boot this image from its verified base again.
                if !private_file_exists(&initialized)? {
                    match fs::remove_file(state.join(&root)) {
                        Err(error) if error.kind() != io::ErrorKind::NotFound => {
                            return Err(problem(error))
                        }
                        _ => {}
                    }
                }
                let data = prepare_data_disk(&state, &image_tool)?;
                (
                    prepare_disk(&state, &image_tool, &base, &root)?,
                    initialized,
                    Some(data),
                )
            }
        };
        let vars = state.join("firmware-vars.fd");
        if !private_file_exists(&vars)? {
            let staged = Scratch::new_in(&state)?;
            let path = staged.0.join("firmware-vars.fd");
            let mut source = fs::File::open(&variables).map_err(problem)?;
            let mut destination = private_record(&path)?;
            io::copy(&mut source, &mut destination).map_err(problem)?;
            destination.sync_all().map_err(problem)?;
            fs::rename(path, &vars).map_err(problem)?;
        }
        if fs::metadata(&vars).map_err(problem)?.len()
            != fs::metadata(&variables).map_err(problem)?.len()
        {
            return Err(problem("The managed Computer firmware state is damaged."));
        }
        let scratch = Scratch::new()?;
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
        let recorder_configuration = state.join("recorder-v1");
        if recorder.is_some() && !boot_seed && !private_file_exists(&recorder_configuration)? {
            return Err(problem(
                "Prepare a fresh managed Computer workspace for native Recorder.",
            ));
        }
        let guest_recorder = recorder
            .map(|endpoint| GuestRecorderRelay::start(endpoint, &scratch.0.join("recorder-sock")))
            .transpose()
            .map_err(problem)?;
        if boot_seed {
            let instance = credential(root, "NATIVE_OPENBOT_COMPUTER_INSTANCE", random_hex)?;
            if instance.len() != 64 || !instance.bytes().all(|byte| byte.is_ascii_hexdigit()) {
                return Err(problem(
                    "The managed Computer installation identifier is invalid.",
                ));
            }
            scratch.seed(token, &instance, guest_recorder.is_some(), governed)?;
        }
        let port = free_port()?;
        let mut network =
            format!("user,id=network,restrict=on,ipv6=off,hostfwd=tcp:127.0.0.1:{port}-:4100");
        if let Some((_, forward)) = &guest_recorder {
            network.push(',');
            network.push_str(forward);
        }
        let mut args: Vec<OsString> = [
            "-machine",
            "virt,accel=hvf",
            "-cpu",
            "host",
            "-smp",
            "4",
            "-m",
            "4096",
            "-display",
            "none",
            "-monitor",
            "none",
            "-serial",
            "none",
            "-nodefaults",
            "-run-with",
            "exit-with-parent=on",
            "-qmp",
            "unix:monitor.sock,server=on,wait=off",
            "-device",
            "virtio-blk-pci,drive=primary,bootindex=0",
            "-device",
            "virtio-net-pci,netdev=network,romfile=",
        ]
        .into_iter()
        .map(OsString::from)
        .collect();
        args.extend([
            "-L".into(),
            firmware.parent().unwrap().as_os_str().into(),
            "-drive".into(),
            drive("if=pflash,format=raw,readonly=on", &firmware)?,
            "-drive".into(),
            drive("if=pflash,format=raw", &vars)?,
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
        if let Some((_, readiness)) = &pending_egress {
            let ready_socket = readiness
                .socket_path()
                .file_name()
                .and_then(|socket| socket.to_str())
                .ok_or_else(|| problem("Invalid QEMU guest readiness socket."))?;
            args.extend([
                "-netdev".into(),
                format!(
                    "stream,id=egress,server=off,addr.type=unix,addr.path={}",
                    native_qemu_egress::SOCKET
                )
                .into(),
                "-device".into(),
                "virtio-net-pci,netdev=egress,mac=52:54:00:51:13:fa,romfile=".into(),
                "-device".into(),
                "virtio-serial-pci,id=guest-policy-bus".into(),
                "-chardev".into(),
                format!("socket,id=guestready,path={ready_socket},server=off").into(),
                "-device".into(),
                "virtserialport,bus=guest-policy-bus.0,chardev=guestready,name=openbot-vnext.ready"
                    .into(),
            ]);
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
        let spec = Launch {
            executable: &qemu,
            directory: &scratch.0,
            args: &args,
            env: &[pair("HOME", &state)],
            port,
            health_path: READY,
            timeout: Duration::from_secs(120),
        };
        let recorder_ports: &[u16] = if guest_recorder.is_some() {
            &[GUEST_PORT]
        } else {
            &[]
        };
        let (child, egress) = if let Some((mut carrier, readiness)) = pending_egress {
            let (child, verified) =
                OwnedChild::launch_with_vm_registration(spec, |pid, deadline| {
                    carrier.expect_owned_qemu(pid)?;
                    carrier.wait_for_link(deadline)?;
                    readiness.verify(pid, deadline, recorder_ports)
                })
                .map_err(|error| problem(format!("Verify governed QEMU guest: {error}")))?;
            (child, Some((carrier, verified)))
        } else {
            let child = OwnedChild::launch(spec)
                .map_err(|error| problem(format!("Guest health: {error}")))?;
            (child, None)
        };
        let mut managed = Self {
            child: Arc::new(Mutex::new(child)),
            listener: None,
            egress: None,
            _recorder: guest_recorder.map(|(relay, _)| relay),
            scratch,
            stopped: false,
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
            let mut monitor = Qmp::connect(&managed.scratch.0.join(QMP_SOCKET))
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
            if recorder.is_some() && !private_file_exists(&recorder_configuration)? {
                private_record(&recorder_configuration)?
                    .sync_all()
                    .map_err(problem)?;
            }
            private_record(&initialized)?.sync_all().map_err(problem)?;
        }
        if let Some((data, false)) = &data {
            private_record(&data_marker(data))?
                .sync_all()
                .map_err(problem)?;
        }
        managed.listener = Some(ComputerListener::start(Arc::clone(&managed.child))?);
        if let Some((mut carrier, verified)) = egress {
            carrier
                .admit_after_guest_policy(verified.pid())
                .map_err(|error| problem(format!("Admit governed QEMU guest: {error}")))?;
            managed.egress = Some(Mutex::new(carrier));
        }
        Ok(managed)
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
            let requested = Qmp::connect(&self.scratch.0.join(QMP_SOCKET))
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
        self.stopped = true;
        Ok(())
    }
}

impl Drop for ManagedComputer {
    fn drop(&mut self) {
        let _ = self.stop();
    }
}

fn drive(options: &str, file: &Path) -> Result<OsString, Problem> {
    let path = file
        .to_str()
        .ok_or_else(|| problem("Invalid managed Computer file path."))?;
    Ok(format!("{options},file={}", path.replace(',', ",,")).into())
}

fn prepare_base(state: &Path, source: &Path, digest: &str) -> Result<PathBuf, Problem> {
    // The backing file is part of the installation, so moving the app cannot strand an overlay.
    let base = state.join(format!("base-{digest}.qcow2"));
    if !private_file_exists(&base)? {
        let scratch = Scratch::new_in(state)?;
        let staged = scratch.0.join("base.qcow2");
        let mut input = fs::File::open(source).map_err(problem)?;
        let mut output = private_record(&staged)?;
        io::copy(&mut input, &mut output).map_err(problem)?;
        output
            .set_permissions(fs::Permissions::from_mode(0o400))
            .map_err(problem)?;
        output.sync_all().map_err(problem)?;
        verify_base(&staged, digest)?;
        fs::rename(staged, &base).map_err(problem)?;
    } else {
        verify_base(&base, digest)?;
    }
    Ok(base)
}

fn verify_base(base: &Path, digest: &str) -> Result<(), Problem> {
    if !private_file_exists(base)? {
        return Err(problem("The managed Computer base image is missing."));
    }
    let mut file = fs::File::open(base).map_err(problem)?;
    if file.metadata().map_err(problem)?.mode() & 0o222 != 0 {
        return Err(problem("The managed Computer base image is writable."));
    }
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
                .arg(base)
                .arg(&stage),
            "Create the private Computer disk",
        )?;
        fs::set_permissions(&stage, fs::Permissions::from_mode(0o600)).map_err(problem)?;
        // An interrupted provisioning command only leaves a private staging directory.
        fs::rename(stage, &disk).map_err(problem)?;
    }
    let info = image_info(tool, &disk)?;
    if info["backing-filename"].as_str().map(Path::new) != Some(base)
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
                .arg(&stage)
                .arg(DATA_DISK_SIZE),
            "Create the private Computer data disk",
        )?;
        fs::set_permissions(&stage, fs::Permissions::from_mode(0o600)).map_err(problem)?;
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

fn data_marker(disk: &Path) -> PathBuf {
    disk.with_extension("initialized")
}

/// The verified guest download policy, when this package delivers its Computer separately.
pub(super) fn guest_policy(profile: &Profile) -> Result<Option<GuestPolicy>, Problem> {
    if !profile.declares_resource(GUEST_DELIVERY)? {
        return Ok(None);
    }
    let (path, digest) = profile.verified_resource_with_digest(GUEST_DELIVERY, false)?;
    GuestPolicy::from_bundled_resource(&path, &digest)
        .map(Some)
        .map_err(guest_problem)
}

/// Update time: for a prepared thin installation, download a newer signed Computer image into
/// the verified cache while any running Computer keeps its image. The next Start boots the
/// newest ready image over the same data disk. Returns the sequence it made ready, if any.
pub(super) fn refresh_guest(profile: &Profile, root: &Path) -> Result<Option<u64>, Problem> {
    if profile.declares_resource("computer-vm/base.qcow2")?
        || !crate::native_lifecycle::prepared_at(root, profile)?
    {
        return Ok(None);
    }
    let Some(policy) = guest_policy(profile)? else {
        return Ok(None);
    };
    let image_tool = profile.verified_resource("computer-vm/bin/qemu-img", true)?;
    let cache = GuestCache::with_client(root, policy, guest_client()?).map_err(guest_problem)?;
    let image = cache
        .refresh(&image_tool, &GuestProgress::default())
        .map_err(guest_problem)?;
    Ok(image.map(|image| image.descriptor().sequence()))
}

pub(super) fn guest_client() -> Result<reqwest::blocking::Client, Problem> {
    // Test builds alone may trust their own loopback fixture authority.
    #[cfg(test)]
    if let Some(path) = std::env::var_os("OPENBOT_TEST_NATIVE_GUEST_CA") {
        let pem = fs::read(path).map_err(problem)?;
        return delivery::guest_client(Some(&pem)).map_err(guest_problem);
    }
    delivery::guest_client(None).map_err(guest_problem)
}

pub(super) fn guest_problem(error: DeliveryError) -> Problem {
    match error {
        DeliveryError::DesktopUpdateRequired(detail) => {
            Problem::with("Update Desktop for the newer Agent Computer.", detail)
        }
        DeliveryError::RetryableMissing(detail) => Problem::with(
            "OpenBot could not download its Computer. Check your connection and try again.",
            detail,
        ),
        DeliveryError::Unsafe(detail) => {
            Problem::with("OpenBot refused the downloaded Computer image.", detail)
        }
    }
}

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
        log::info!("[guest] downloading the Computer image: {size} bytes");
    }

    fn bytes(&self, bytes: u64) {
        GUEST_BYTES.store(bytes, Ordering::SeqCst);
        let size = GUEST_SIZE.load(Ordering::SeqCst);
        let logged = self.logged.load(Ordering::SeqCst);
        if bytes >= logged.saturating_add(256 << 20) || (bytes == size && logged != size) {
            self.logged.store(bytes, Ordering::SeqCst);
            log::info!("[guest] downloaded {bytes} of {size} Computer image bytes");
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

fn safe_directory(path: &Path) -> io::Result<bool> {
    let metadata = fs::symlink_metadata(path)?;
    Ok(metadata.is_dir() && private_owner(&metadata) && path.canonicalize()? == path)
}

fn private_owner(metadata: &fs::Metadata) -> bool {
    metadata.uid() == unsafe { libc::geteuid() } && metadata.mode() & 0o077 == 0
}

struct Scratch(PathBuf);

impl Scratch {
    fn new() -> Result<Self, Problem> {
        Self::new_in(Path::new("/private/tmp"))
    }

    fn new_in(parent: &Path) -> Result<Self, Problem> {
        let path = parent.join(format!("ob-vm-{}", Uuid::new_v4().simple()));
        create_private(&path, false)?;
        Ok(Self(path))
    }

    fn seed(
        &self,
        token: &str,
        instance: &str,
        recorder: bool,
        governed: bool,
    ) -> Result<(), Problem> {
        let inputs = self.0.join("inputs");
        create_private(&inputs, false)?;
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
        let mut write_files = vec![json!({
            "path": if governed_recorder { pending_environment_path } else { environment_path },
            "owner": "root:root",
            "permissions": "0600",
            "content": &*environment
        })];
        let mut start = Vec::new();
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
        let mut user = private_record(&inputs.join("user-data"))?;
        user.write_all(b"#cloud-config\n").map_err(problem)?;
        serde_json::to_writer(
            &mut user,
            &json!({
                "write_files": write_files,
                "runcmd": start
            }),
        )
        .map_err(problem)?;
        user.write_all(b"\n").map_err(problem)?;
        let mut metadata = private_record(&inputs.join("meta-data"))?;
        serde_json::to_writer(
            &mut metadata,
            &json!({
                "instance-id": instance, "local-hostname": "openbot-computer"
            }),
        )
        .map_err(problem)?;
        metadata.write_all(b"\n").map_err(problem)?;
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
        let _ = fs::remove_dir_all(&self.0);
    }
}

struct Qmp(BufReader<UnixStream>);

impl Qmp {
    fn connect(path: &Path) -> io::Result<Self> {
        let socket = UnixStream::connect(path)?;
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
        (&mut self.0).take(16_384).read_until(b'\n', &mut frame)?;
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
    _reservation: TcpListener,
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
        let listener = {
            let _entered = runtime.enter();
            tokio::net::TcpListener::from_std(reservation.try_clone().map_err(problem)?)
                .map_err(problem)?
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

fn unavailable(detail: impl Into<String>) -> Problem {
    Problem::with(
        "The managed Computer is unavailable. Stop OpenBot and start it again.",
        detail,
    )
}

#[cfg(test)]
pub(super) fn power_down_fixture_guest(monitor: &Path) {
    Qmp::connect(monitor)
        .unwrap()
        .command("system_powerdown", json!({}))
        .unwrap();
}

#[cfg(test)]
#[test]
#[ignore = "requires a built native OpenBot bundle"]
fn computer_broker_retains_its_port_after_the_accept_worker_exits() {
    let bundle = std::env::var_os("OPENBOT_TEST_NATIVE_BUNDLE").expect("set the real bundle path");
    let resources = PathBuf::from(bundle).join("Contents/Resources/native-vnext");
    let manifest = fs::read(resources.join("manifest.json")).unwrap();
    let profile = Profile::verify(&resources, &format!("{:x}", Sha256::digest(manifest))).unwrap();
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

#[cfg(test)]
pub(super) fn prove_loss(profile: &Profile, root: &Path, token: &str) {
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
