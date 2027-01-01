//! The app relays in the Bot's browser, on every Start.
//!
//! A Bot's browser opens the app at the address the person's window uses: the guest's
//! `127.0.0.1:<app port>` is relayed to the native front, which serves the app and the server. The
//! guest learns its port at each boot, not from its once-only seed:
//!
//! - Desktop listens beside QEMU's other private sockets, and QEMU's virtio-serial port
//!   `openbot-vnext.app-ports` connects to it at start (`PortList`). Desktop takes only the owned
//!   QEMU child's connection and writes one fixed line: `openbot-app-ports v1 <port>...`. The list
//!   is not secret, and in the guest only root can read the port.
//! - The seed's unit (`seed`) reads that line before the stock Computer starts and refuses anything
//!   malformed. It registers each port in the guest policy's map of owned loopback ports, so only
//!   the stock Computer may listen on it. Then it writes `COMPUTER_LOOPBACK_RELAYS` with each port
//!   relayed to the same port at `host.docker.internal`, `198.51.100.254`.
//! - The carrier connects the gateway's port to this computer only for the ports Desktop named to
//!   it at launch (`EgressCarrier::relay_host_ports`); no other OpenBot service is offered there.
//!
//! No line, or a bad one, means no relay: the Computer starts as before, without it. Only a governed
//! guest has the carrier and the policy map, so only it relays.

use serde_json::{json, Value};
use std::{
    ffi::OsString,
    io::{self, Write},
    path::{Path, PathBuf},
    thread,
    time::{Duration, Instant},
};

/// `host.docker.internal`: where the carrier answers for this computer.
const GATEWAY: &str = "198.51.100.254";
/// No more ports than the carrier takes.
const MOST: usize = 4;
/// The fixed first words of the line the guest reads.
const HEADER: &str = "openbot-app-ports v1";
/// The virtio-serial port's name, as the guest sees it under `/dev/virtio-ports/`.
const GUEST_PORT_NAME: &str = "openbot-vnext.app-ports";
#[cfg(unix)]
const SOCKET: &str = "app-ports.sock";
const SCRIPT: &str = "/etc/openbot-computer/app-relays.sh";
const ENVIRONMENT: &str = "/run/openbot-computer/app-relays.env";
const KEPT_LIST: &str = "/run/openbot-computer/app-ports";

/// The marker beside a root's `initialized` record: that root's seed holds the relay unit.
pub(super) fn marker(initialized: &Path) -> PathBuf {
    let mut name = initialized.file_name().unwrap_or_default().to_os_string();
    name.push(".app-relays");
    initialized.with_file_name(name)
}

/// The ports this launch relays: `app_ports` without duplicates or reserved ports, and none when
/// the guest is ungoverned or its root was seeded before the relay unit existed (it gets the unit
/// with its next image).
pub(super) fn ports(app_ports: &[u16], governed: bool, seeded: bool) -> Vec<u16> {
    let mut ports: Vec<u16> = Vec::new();
    for &port in app_ports {
        if port != 0 && port != 4100 && port != super::GUEST_PORT && !ports.contains(&port) {
            ports.push(port);
        }
    }
    ports.truncate(MOST);
    if ports.is_empty() {
        return ports;
    }
    if !governed || !seeded {
        log::info!(
            "[guest] the Bot's browser has no app relay this launch: {}",
            if governed {
                "this Computer image was set up before relays; its next image has them"
            } else {
                "this guest has no carrier"
            }
        );
        return Vec::new();
    }
    ports
}

/// The line the guest reads.
fn line(ports: &[u16]) -> String {
    let mut line = HEADER.to_string();
    for port in ports {
        line.push(' ');
        line.push_str(&port.to_string());
    }
    line.push('\n');
    line
}

/// Desktop's end of the guest's `openbot-vnext.app-ports` port, listening before QEMU starts.
pub(super) struct PortList {
    #[cfg(unix)]
    listener: std::os::unix::net::UnixListener,
    #[cfg(windows)]
    listener: std::net::TcpListener,
    line: String,
}

impl PortList {
    /// None when this launch relays nothing: QEMU then has no such port.
    pub(super) fn listen(directory: &Path, ports: &[u16]) -> io::Result<Option<Self>> {
        if ports.is_empty() {
            return Ok(None);
        }
        // In the private launch directory, beside the readiness socket.
        #[cfg(unix)]
        let listener = {
            use std::os::unix::fs::PermissionsExt;
            let path = directory.join(SOCKET);
            let listener = std::os::unix::net::UnixListener::bind(&path)?;
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600))?;
            listener
        };
        #[cfg(windows)]
        let listener = {
            let _ = directory;
            std::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0))?
        };
        listener.set_nonblocking(true)?;
        Ok(Some(Self {
            listener,
            line: line(ports),
        }))
    }

    /// QEMU's chardev and port for it, on the guest-policy bus.
    pub(super) fn arguments(&self) -> Vec<OsString> {
        #[cfg(unix)]
        let chardev = format!("socket,id=appports,path={SOCKET},server=off");
        #[cfg(windows)]
        let chardev = format!(
            "socket,id=appports,host=127.0.0.1,port={},server=off",
            self.listener
                .local_addr()
                .map_or(0, |address| address.port())
        );
        vec![
            "-chardev".into(),
            chardev.into(),
            "-device".into(),
            format!(
                "virtserialport,bus=guest-policy-bus.0,chardev=appports,name={GUEST_PORT_NAME}"
            )
            .into(),
        ]
    }

    /// Writes the line to the owned QEMU child's connection, and holds it open while QEMU runs, so
    /// the guest reads it whenever its unit opens the port.
    pub(super) fn deliver(self, qemu_pid: u32, deadline: Instant) -> io::Result<()> {
        let mut stream = loop {
            match self.listener.accept() {
                Ok((stream, _peer)) => {
                    #[cfg(windows)]
                    {
                        let local = stream.local_addr()?;
                        if openbot_desktop_lib::native_vnext_process::verify_peer_process(
                            qemu_pid, _peer, local,
                        )
                        .is_err()
                        {
                            continue;
                        }
                    }
                    #[cfg(unix)]
                    let _ = qemu_pid;
                    break stream;
                }
                Err(error) if error.kind() == io::ErrorKind::Interrupted => {}
                Err(error) if error.kind() == io::ErrorKind::WouldBlock => {
                    if Instant::now() >= deadline {
                        return Err(io::Error::new(
                            io::ErrorKind::TimedOut,
                            "QEMU never opened the app ports' channel",
                        ));
                    }
                    thread::sleep(Duration::from_millis(20));
                }
                Err(error) => return Err(error),
            }
        };
        stream.set_nonblocking(false)?;
        stream.write_all(self.line.as_bytes())?;
        thread::Builder::new()
            .name("guest-app-ports".into())
            .spawn(move || {
                // The guest sends nothing; this ends when QEMU does.
                let _ = io::copy(&mut stream, &mut io::sink());
            })?;
        Ok(())
    }
}

/// The seed's files: the script and the unit drop-in that runs it before the stock Computer.
/// `recorder` is the Recorder's own relay, kept first in the list the script writes.
pub(super) fn seed(recorder: Option<&str>) -> Vec<Value> {
    let script = format!(
        r#"#!/bin/sh
# OpenBot Desktop: relay the app's loopback ports in the Bot's browser to this computer.
# No list, or a bad one, means no relay; the Computer starts without it.
set -u
pins="$1"
port_device=/dev/virtio-ports/{GUEST_PORT_NAME}
rm -f {ENVIRONMENT}
# The port gives its line once a boot; a Computer that starts again uses the one kept here.
if [ -s {KEPT_LIST} ]; then
    list=$(cat {KEPT_LIST})
else
    [ -c "$port_device" ] || exit 0
    list=$(/usr/bin/timeout 5 /usr/bin/head -n 1 "$port_device") || {{ echo "openbot: no app port list" >&2; exit 0; }}
fi
set -f
set -- $list
set +f
if [ "$#" -lt 3 ] || [ "$#" -gt {most_words} ] || [ "$1 $2" != "{HEADER}" ]; then
    echo "openbot: refused a malformed app port list" >&2
    exit 0
fi
shift 2
for port in "$@"; do
    case "$port" in ''|0*|*[!0-9]*) echo "openbot: refused a malformed app port list" >&2; exit 0;; esac
    if [ "${{#port}}" -gt 5 ] || [ "$port" -gt 65535 ] || [ "$port" -eq 4100 ]; then
        echo "openbot: refused a malformed app port list" >&2
        exit 0
    fi
done
mkdir -p /run/openbot-computer
umask 077
printf '%s\n' "$list" > {KEPT_LIST}
relays="{recorder}"
for port in "$@"; do
    key=$(printf '%02x %02x 00 00' $((port % 256)) $((port / 256)))
    /usr/sbin/bpftool map update pinned "$pins/maps/openbot_rec" key hex $key value hex 01 00 00 00 || exit 0
    relays="${{relays:+$relays,}}$port={GATEWAY}:$port"
done
printf 'COMPUTER_LOOPBACK_RELAYS=%s\n' "$relays" > {ENVIRONMENT}
"#,
        recorder = recorder.unwrap_or_default(),
        most_words = MOST + 2,
    );
    vec![
        json!({
            "path": SCRIPT,
            "owner": "root:root",
            "permissions": "0755",
            "content": script,
        }),
        json!({
            "path": "/etc/systemd/system/openbot-managed-computer.service.d/31-vnext-app-relays.conf",
            "owner": "root:root",
            "permissions": "0644",
            // After the policy drop-in's loader (20-), which makes this invocation's maps; the
            // file, read last, wins over managed.env's own relay line.
            //
            // Restart: the Computer gives its virtual display 5 seconds and quits without it, which a
            // slow first boot can miss. With no other start, the app would wait for nothing.
            "content": format!(
                "[Service]\nRestart=on-failure\nRestartSec=1\nExecStartPre=+/bin/sh {SCRIPT} /sys/fs/bpf/openbot-vnext/${{INVOCATION_ID}}\nEnvironmentFile=-{ENVIRONMENT}\n"
            ),
        }),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;

    #[test]
    fn a_governed_guest_relays_the_app_port_every_launch() {
        assert_eq!(ports(&[3010, 3010, 0, 4100], true, true), [3010]);
        assert_eq!(line(&[3010, 52011]), "openbot-app-ports v1 3010 52011\n");
        // An ungoverned guest has no carrier; a root seeded before relays has no unit to read them.
        assert!(ports(&[3010], false, true).is_empty());
        assert!(ports(&[3010], true, false).is_empty());
    }

    #[test]
    fn the_marker_sits_beside_the_roots_record() {
        assert_eq!(
            marker(Path::new("/s/root-abc.initialized")),
            Path::new("/s/root-abc.initialized.app-relays")
        );
    }

    /// QEMU's end of the port, as its chardev connects: the line arrives, and the connection
    /// stays open for the guest to read it later.
    #[cfg(unix)]
    #[test]
    fn qemu_gets_the_line_on_its_serial_port() {
        let directory = scratch_directory();
        assert!(PortList::listen(&directory, &[]).unwrap().is_none());
        let list = PortList::listen(&directory, &[3010]).unwrap().unwrap();
        let arguments: Vec<String> = list
            .arguments()
            .iter()
            .map(|argument| argument.to_string_lossy().into_owned())
            .collect();
        assert_eq!(
            arguments,
            [
                "-chardev",
                "socket,id=appports,path=app-ports.sock,server=off",
                "-device",
                "virtserialport,bus=guest-policy-bus.0,chardev=appports,name=openbot-vnext.app-ports",
            ]
        );
        let mut qemu = std::os::unix::net::UnixStream::connect(directory.join(SOCKET)).unwrap();
        list.deliver(4242, Instant::now() + Duration::from_secs(5))
            .unwrap();
        let mut said = [0; 26];
        qemu.read_exact(&mut said).unwrap();
        assert_eq!(&said, b"openbot-app-ports v1 3010\n");
    }

    /// A test's private folder, removed when dropped. It sits in `/private/tmp`, as the
    /// Computer's own run folder does: a socket under a normal Mac's `TMPDIR` would pass the
    /// 104-byte limit on a Unix socket's path.
    #[cfg(unix)]
    struct ScratchDirectory(PathBuf);

    #[cfg(unix)]
    impl std::ops::Deref for ScratchDirectory {
        type Target = Path;

        fn deref(&self) -> &Path {
            &self.0
        }
    }

    #[cfg(unix)]
    impl Drop for ScratchDirectory {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[cfg(unix)]
    fn scratch_directory() -> ScratchDirectory {
        use std::os::unix::fs::DirBuilderExt as _;
        let directory =
            Path::new("/private/tmp").join(format!("ob-relays-{}", uuid::Uuid::new_v4().simple()));
        std::fs::DirBuilder::new()
            .mode(0o700)
            .create(&directory)
            .unwrap();
        ScratchDirectory(directory)
    }

    /// The seed's script, run by a real `sh` against a fake serial port and `bpftool`: a good line
    /// registers each port and writes the relays, the Recorder's first; no line, an empty port or a
    /// malformed line means no relay and a clean exit, so the Computer starts as before.
    #[cfg(unix)]
    #[test]
    fn the_seed_script_relays_a_good_list_and_starts_without_any_other() {
        use std::os::unix::fs::PermissionsExt;
        use std::process::Command;
        let files = seed(Some("17648=10.0.2.100:17648"));
        let script = files[0]["content"].as_str().unwrap();
        let dropin = files[1]["content"].as_str().unwrap();
        assert!(dropin.contains("ExecStartPre=+/bin/sh /etc/openbot-computer/app-relays.sh /sys/fs/bpf/openbot-vnext/${INVOCATION_ID}"));
        assert!(dropin.contains("EnvironmentFile=-/run/openbot-computer/app-relays.env"));

        let root = scratch_directory();
        let device = root.join("app-ports");
        let calls = root.join("calls");
        let tool = root.join("bpftool");
        std::fs::write(
            &tool,
            format!("#!/bin/sh\necho \"$@\" >> {}\n", calls.display()),
        )
        .unwrap();
        std::fs::set_permissions(&tool, std::fs::Permissions::from_mode(0o755)).unwrap();
        let run = root.join("run");
        // A plain file stands in for the character device.
        let script = script
            .replace("[ -c \"$port_device\" ]", "[ -e \"$port_device\" ]")
            .replace(
                "/dev/virtio-ports/openbot-vnext.app-ports",
                &device.display().to_string(),
            )
            .replace("/usr/sbin/bpftool", &tool.display().to_string())
            .replace("/usr/bin/timeout 5 /usr/bin/head", "head")
            .replace("/run/openbot-computer", &run.display().to_string());
        let script_path = root.join("relays.sh");
        std::fs::write(&script_path, script).unwrap();
        let start = |list: Option<&str>, new_boot: bool| {
            // `/run` is empty at each boot, and kept when the Computer only starts again.
            if new_boot {
                let _ = std::fs::remove_dir_all(&run);
            }
            let _ = std::fs::remove_file(&calls);
            let _ = std::fs::remove_file(&device);
            if let Some(list) = list {
                std::fs::write(&device, list).unwrap();
            }
            let ran = Command::new("/bin/sh")
                .arg(&script_path)
                .arg("/pins")
                .output()
                .unwrap();
            assert!(
                ran.status.success(),
                "the Computer's start was held back: {ran:?}"
            );
            (
                std::fs::read_to_string(run.join("app-relays.env")).ok(),
                std::fs::read_to_string(&calls).ok(),
            )
        };

        let first = start(Some("openbot-app-ports v1 3010 52011\n"), true);
        // The Computer quit and starts again in the same boot. The port gives its line only once.
        assert!(dropin.contains("\nRestart=on-failure\n"));
        assert_eq!(start(None, false), first);
        let (relays, registered) = first;
        assert_eq!(
            relays.as_deref(),
            Some("COMPUTER_LOOPBACK_RELAYS=17648=10.0.2.100:17648,3010=198.51.100.254:3010,52011=198.51.100.254:52011\n")
        );
        // Little-endian u32 keys: 3010 is 0x0bc2, 52011 is 0xcb2b.
        assert_eq!(
            registered.as_deref(),
            Some(
                "map update pinned /pins/maps/openbot_rec key hex c2 0b 00 00 value hex 01 00 00 00\n\
                 map update pinned /pins/maps/openbot_rec key hex 2b cb 00 00 value hex 01 00 00 00\n"
            )
        );

        for bad in [
            None,
            Some(""),
            Some("openbot-app-ports v2 3010\n"),
            Some("openbot-app-ports v1\n"),
            Some("openbot-app-ports v1 4100\n"),
            Some("openbot-app-ports v1 70000\n"),
            Some("openbot-app-ports v1 03010\n"),
            Some("openbot-app-ports v1 3010 *\n"),
            Some("openbot-app-ports v1 1 2 3 4 5\n"),
            Some("openbot-app-ports v1 3010;reboot\n"),
        ] {
            assert_eq!(start(bad, true), (None, None), "{bad:?} was relayed");
        }
    }
}
