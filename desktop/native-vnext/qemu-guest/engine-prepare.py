"""Prepare the picked engine's root for `openbot-engine.service`, as root, before it starts.

Desktop pulls the picked engine's image by the digest the signed app names, flattens its layers into
one tar, and attaches that tar as a read-only virtio disk (serial `openbot-engine-v1`). With it, a
small read-only config disk (serial `openbot-engcfg-v1`), written for this start alone, says
what the tar is and how to run it, with this start's tokens. This program:

- `prepare`: checks the whole tar against the sha256 and size the config names before reading any of it
  as a tar; unpacks it into a new root-owned folder, refusing absolute paths, `..`, device files and
  links that lead outside, and dropping setuid, setgid and file capabilities; renames that folder to
  the digest; refuses a root without `/usr/bin/env` or the command's program (the image build
  cannot check this root, which is filled here); binds it read-only, nosuid and nodev at
  `/run/openbot-engine/root`; and writes the
  engine's environment (a fixed list of names, no line break, quote or backslash in any value) to a
  0600 file.
- `settle`: once the engine answers its health route, removes the folders of earlier digests.

The engine itself runs as `openbot-engine`, never root, with no capabilities (the unit).
"""

import hashlib
import io
import json
import os
import posixpath
import re
import shutil
import stat
import subprocess
import sys
import tarfile
import time
import urllib.request

# The per-start config: a small read-only disk the host writes 0600 and deletes once QEMU holds it.
# Not fw_cfg: Ubuntu's generic kernel ships `qemu_fw_cfg` only in linux-modules-extra, which the
# guest does not install. Read by root alone (the block device is root:disk 0660). A virtio-blk
# serial holds 20 bytes at most, so the name is short.
CONFIG_DISK = "/dev/disk/by-id/virtio-openbot-engcfg-v1"
DISK = "/dev/disk/by-id/virtio-openbot-engine-v1"
STORE = "/var/lib/openbot-engine"
RUN = "/run/openbot-engine"
ROOT = RUN + "/root"
ENV_FILE = RUN + "/env"
CURRENT = RUN + "/digest"

# Upper limits, before and after unpacking.
MAX_TAR_BYTES = 6 * 1024 * 1024 * 1024
MAX_FILES = 400_000
MAX_UNPACKED_BYTES = 8 * 1024 * 1024 * 1024
MAX_CONFIG_BYTES = 64 * 1024

# The only names the engine's environment may carry: what Regular's `agent-harness` service is given
# (docker-compose.yml), what the images' own ENV lines set, and the run's command.
RUN_KEYS = {
    "MANAGED_AGENT_TOKEN",
    "AGENT_TOOL_TOKEN",
    "OPENBOT_TOOL_URL",
    "OPENBOT_MODEL_GATEWAY_URL",
    "OPENAI_API_KEY",
    "OPENAI_BASE_URL",
    "ANTHROPIC_API_KEY",
    "ANTHROPIC_BASE_URL",
    "BOT_PROVIDER",
    "BOT_MODEL",
}
IMAGE_KEYS = {
    "PATH",
    "LANG",
    "PORT",
    "BUN_RUNTIME_TRANSPILER_CACHE_PATH",
    "BUN_INSTALL_BIN",
    "NODE_ENV",
}
# Every engine's telemetry is off in its own settings, so nothing rests on the rules dropping it:
# litellm's bundled cost map (no fetch from GitHub), CrewAI's and OpenTelemetry's exporters,
# Mastra's PostHog, and DO_NOT_TRACK for whatever else honours it. Each harness ignores the others'.
TELEMETRY_OFF = {
    "LITELLM_LOCAL_MODEL_COST_MAP": "True",
    "CREWAI_DISABLE_TELEMETRY": "true",
    "OTEL_SDK_DISABLED": "true",
    "MASTRA_TELEMETRY_DISABLED": "true",
    "DO_NOT_TRACK": "1",
}
FIXED_KEYS = {"HOME", "PYTHONDONTWRITEBYTECODE", "OPENBOT_ENGINE_COMMAND"} | set(TELEMETRY_OFF)
ALLOWED_KEYS = RUN_KEYS | IMAGE_KEYS | FIXED_KEYS

DIGEST = re.compile(r"\A[0-9a-f]{64}\Z")
WORD = re.compile(r"\A[A-Za-z0-9._/:=+@-]+\Z")
# systemd's EnvironmentFile= reads quotes and backslashes: a trailing backslash joins the next line
# to this value, so a value could set another name. None of the settings needs either.
VALUE = re.compile(r"\A[^\x00\r\n\"'\\]*\Z")


class Refused(Exception):
    """A config, tar or member this program will not use."""


def read_config(path=CONFIG_DISK):
    """The config disk holds one JSON document, then zeros to the end of its last sector."""
    with open(path, "rb") as handle:
        raw = handle.read(MAX_CONFIG_BYTES + 1)
    document, _, padding = raw.partition(b"\0")
    if len(raw) > MAX_CONFIG_BYTES or padding.strip(b"\0"):
        raise Refused("engine config is too large or not one document")
    config = json.loads(document)
    if not isinstance(config, dict) or config.get("version") != 1:
        raise Refused("engine config has an unknown version")
    tar = config.get("tar")
    if not isinstance(tar, dict) or not DIGEST.match(str(tar.get("sha256", ""))):
        raise Refused("engine config names no tar digest")
    size = tar.get("size")
    if not isinstance(size, int) or size <= 0 or size > MAX_TAR_BYTES or size % 512:
        raise Refused("engine tar size is out of range")
    port = config.get("port")
    if not isinstance(port, int) or not 4200 <= port <= 4299:
        raise Refused("engine port is out of range")
    if config.get("workdir") != "/app":
        raise Refused("engine working folder must be /app")
    command = config.get("command")
    if (
        not isinstance(command, list)
        or not command
        or not all(isinstance(word, str) and WORD.match(word) for word in command)
    ):
        raise Refused("engine command is not a list of plain words")
    environment = config.get("env")
    if not isinstance(environment, dict):
        raise Refused("engine environment is missing")
    for name, value in environment.items():
        if name not in RUN_KEYS | IMAGE_KEYS:
            raise Refused(f"engine environment name {name!r} is not allowed")
        if not isinstance(value, str) or not VALUE.match(value):
            raise Refused(f"engine environment value for {name} is not one line")
    if "relay" in config and config["relay"] != CARRIED:
        raise Refused("engine relay is not one this guest knows")
    return config


def check_disk(device, digest, size):
    """The whole tar's sha256 and size, before any byte of it is read as a tar."""
    hasher = hashlib.sha256()
    left = size
    with open(device, "rb", buffering=0) as handle:
        while left:
            chunk = handle.read(min(left, 4 * 1024 * 1024))
            if not chunk:
                raise Refused("engine tar is cut off")
            hasher.update(chunk)
            left -= len(chunk)
    if hasher.hexdigest() != digest:
        raise Refused("engine tar does not match its digest")


class Bounded(io.RawIOBase):
    """
    A read-only stream of no more than `size` bytes of `handle`. tarfile reads it in stream mode
    (`r|`), which only ever calls `read`: nothing seeks back to bytes the digest check did not see.
    """

    def __init__(self, handle, size):
        super().__init__()
        self.handle = handle
        self.left = size

    def readable(self):
        return True

    def read(self, size=-1):
        if self.left <= 0:
            return b""
        if size is None or size < 0 or size > self.left:
            size = self.left
        data = self.handle.read(size)
        self.left -= len(data)
        return data


def inside(base, path):
    return path == base or path.startswith(base + os.sep)


# The host writes this empty file at the start of each image layer (`native_engine_image.rs`). The
# `.wh..wh.` prefix is reserved by the OCI image spec, so no image file can be named so. Whiteouts
# need it: an opaque folder keeps what its own layer put there and drops what lower layers did.
LAYER_MARKER = ".wh..wh..layer"
WHITEOUT = ".wh."
OPAQUE = ".wh..wh..opq"


def remove(path):
    """Remove one name, never following it: a link goes, not what it points at."""
    if os.path.isdir(path) and not os.path.islink(path):
        shutil.rmtree(path)
    elif os.path.lexists(path):
        os.unlink(path)


def member_filter(destination):
    counted = {"files": 0, "bytes": 0}
    base = os.path.realpath(destination)
    # What the current layer has put in the root, by normalized name.
    layer = set()

    def folder_of(parent, name):
        """`parent` as a real folder inside the root, or None when it is not there yet."""
        folder = os.path.realpath(os.path.join(base, parent))
        if not inside(base, folder):
            raise Refused(f"engine tar member {name!r} leads outside the root")
        return folder if os.path.isdir(folder) else None

    def whiteout(name, folder, parent, leaf):
        """Apply `.wh.<name>` or `.wh..wh..opq` in `parent` (at `folder`) to lower layers."""
        if leaf == OPAQUE:
            if folder is None:
                return
            for child in os.listdir(folder):
                if posixpath.normpath(posixpath.join(parent, child)) not in layer:
                    remove(os.path.join(folder, child))
            return
        hidden = leaf[len(WHITEOUT) :]
        if hidden in ("", ".", "..") or hidden.startswith(WHITEOUT):
            raise Refused(f"engine tar whiteout {name!r} names nothing it may remove")
        if folder is not None and posixpath.normpath(posixpath.join(parent, hidden)) not in layer:
            remove(os.path.join(folder, hidden))

    def keep(member, _path):
        name = member.name
        parts = name.split("/")
        if name.startswith("/") or ".." in parts:
            raise Refused(f"engine tar member {name!r} has an absolute path or ..")
        if member.ischr() or member.isblk():
            raise Refused(f"engine tar member {name!r} is a device file")
        if not (member.isfile() or member.isdir() or member.issym() or member.islnk() or member.isfifo()):
            raise Refused(f"engine tar member {name!r} is of an unknown kind")
        counted["files"] += 1
        counted["bytes"] += member.size
        if counted["files"] > MAX_FILES or counted["bytes"] > MAX_UNPACKED_BYTES:
            raise Refused("engine tar unpacks past its limits")
        normalized = posixpath.normpath(name)
        parent, leaf = posixpath.split(normalized)
        parent = parent or "."
        # Every folder on the way is a real folder inside the root (or not there yet).
        folder = folder_of(parent, name)
        if normalized == LAYER_MARKER:
            layer.clear()
            return None
        if any(part.startswith(WHITEOUT) for part in normalized.split("/")[:-1]):
            # Inside a reserved folder (aufs's `.wh..wh.plnk`): not part of the image's files.
            return None
        if leaf.startswith(WHITEOUT):
            if not member.isfile():
                raise Refused(f"engine tar whiteout {name!r} is not a plain file")
            if leaf == OPAQUE or not leaf.startswith(WHITEOUT + WHITEOUT):
                whiteout(name, folder, parent, leaf)
            # Other `.wh..wh.` names are reserved markers with no effect on the root.
            return None
        # A higher layer's entry replaces a lower layer's: never written through a lower layer's
        # link, and a folder stays a folder only when both layers say folder.
        if folder is not None and normalized != "." and normalized not in layer:
            existing = os.path.join(folder, leaf)
            merged = member.isdir() and os.path.isdir(existing) and not os.path.islink(existing)
            if os.path.lexists(existing) and not merged:
                remove(existing)
        # What is left at the name (this layer's own link, say) still leads inside the root.
        target = os.path.realpath(os.path.join(base, name))
        if not inside(base, target):
            raise Refused(f"engine tar member {name!r} leads outside the root")
        if member.islnk():
            linked = os.path.realpath(os.path.join(base, member.linkname))
            if member.linkname.startswith("/") or not inside(base, linked):
                raise Refused(f"engine tar hard link {name!r} leads outside the root")
        layer.add(normalized)
        member = member.replace(
            uid=0,
            gid=0,
            uname="root",
            gname="root",
            # No setuid, setgid or sticky bit, and nobody but root writes.
            mode=(member.mode or 0) & 0o755 if not member.issym() else member.mode,
            deep=False,
        )
        return member

    return keep


def unpack(device, size, destination):
    # The root step runs with UMask=0077, and a tar need not list "./" or a file's parents: under
    # that mask they would come out 0700, and the engine user could not enter its own root.
    previous = os.umask(0o022)
    try:
        unpack_tree(device, size, destination)
    finally:
        os.umask(previous)
    os.chmod(destination, 0o755)


def unpack_tree(device, size, destination):
    os.makedirs(destination, mode=0o755)
    with open(device, "rb", buffering=0) as handle:
        with tarfile.open(fileobj=Bounded(handle, size), mode="r|") as tar:
            tar.extractall(destination, filter=member_filter(destination))
    # No file capability survives (tarfile restores no xattrs), and no setuid or setgid file.
    for folder, _dirs, files in os.walk(destination):
        for name in files:
            path = os.path.join(folder, name)
            info = os.lstat(path)
            if stat.S_ISREG(info.st_mode) and info.st_mode & (stat.S_ISUID | stat.S_ISGID):
                os.chmod(path, info.st_mode & 0o755)
    # What systemd mounts over in a read-only root: an image's layers need not hold them.
    for mount_point in ("proc", "sys", "dev", "tmp", "var/tmp", "run", "app"):
        path = os.path.join(destination, mount_point)
        if not os.path.lexists(path):
            os.makedirs(path, 0o755)
        elif not os.path.isdir(path) or os.path.islink(path):
            raise Refused(f"engine root's /{mount_point} is not a folder")


def write_environment(config):
    environment = dict(config["env"])
    environment["HOME"] = "/tmp"
    environment["PYTHONDONTWRITEBYTECODE"] = "1"
    environment.update(TELEMETRY_OFF)
    environment["OPENBOT_ENGINE_COMMAND"] = " ".join(config["command"])
    for name, value in environment.items():
        if name not in ALLOWED_KEYS or not VALUE.match(value):
            raise Refused(f"engine environment {name} is not allowed")
    partial = ENV_FILE + ".new"
    descriptor = os.open(partial, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | os.O_NOFOLLOW, 0o600)
    with os.fdopen(descriptor, "w") as handle:
        for name in sorted(environment):
            handle.write(f"{name}={environment[name]}\n")
    os.rename(partial, ENV_FILE)


# What openbot-engine.service runs in the root: ExecStart=/usr/bin/env $OPENBOT_ENGINE_COMMAND. The
# image build cannot see this root (it is filled here), so this step checks it instead.
LAUNCHER = "/usr/bin/env"
# systemd's PATH for a unit, which env searches when the image names none.
DEFAULT_PATH = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"


def resolve_in(root, path):
    """`path` as the engine sees it with `root` as its /: every link, of a folder or of the file,
    followed inside that root (an absolute link starts again at the root), never outside it."""
    pending = [part for part in path.split("/") if part]
    resolved = []
    hops = 0
    while pending:
        part = pending.pop(0)
        if part == ".":
            continue
        if part == "..":
            if resolved:
                resolved.pop()
            continue
        full = os.path.join(root, *resolved, part)
        if os.path.islink(full):
            hops += 1
            if hops > 40:
                return None
            target = os.readlink(full)
            if target.startswith("/"):
                resolved = []
            pending = [p for p in target.split("/") if p] + pending
            continue
        resolved.append(part)
    return os.path.join(root, *resolved)


def runnable_in(root, path):
    full = resolve_in(root, path)
    if full is None:
        return False
    # Every link is already followed, so this reads the file itself, inside the root.
    try:
        info = os.lstat(full)
    except OSError:
        return False
    return stat.S_ISREG(info.st_mode) and bool(info.st_mode & 0o111)


def check_programs(root, config):
    """Refuse a root the engine's unit cannot start in: its launcher, then its command's program."""
    if not runnable_in(root, LAUNCHER):
        raise Refused(f"the engine's root has no {LAUNCHER} to start its command")
    program = config["command"][0]
    if program.startswith("/"):
        candidates = [program]
    else:
        path = config["env"].get("PATH") or DEFAULT_PATH
        candidates = [posixpath.join(folder, program) for folder in path.split(":") if folder.startswith("/")]
    if not any(runnable_in(root, candidate) for candidate in candidates):
        raise Refused(f"the engine's command {program} is not a program in its root")


def bind_read_only(source):
    os.makedirs(ROOT, mode=0o700, exist_ok=True)
    subprocess.run(["umount", "-l", ROOT], check=False, capture_output=True)
    subprocess.run(["mount", "--bind", source, ROOT], check=True)
    subprocess.run(
        ["mount", "-o", "remount,bind,ro,nosuid,nodev", ROOT], check=True
    )


def prepare():
    config = read_config()
    digest = config["tar"]["sha256"]
    size = config["tar"]["size"]
    os.makedirs(STORE, mode=0o700, exist_ok=True)
    os.chmod(STORE, 0o700)
    os.makedirs(RUN, mode=0o700, exist_ok=True)
    os.chmod(RUN, 0o700)
    final = os.path.join(STORE, digest)
    # A start whose prepare fails leaves no environment behind for the next command to read.
    for stale in (ENV_FILE, ENV_FILE + ".new"):
        if os.path.lexists(stale):
            os.unlink(stale)
    if not os.path.isdir(final):
        check_disk(DISK, digest, size)
        staging = os.path.join(STORE, f".new-{os.getpid()}-{time.monotonic_ns()}")
        try:
            unpack(DISK, size, staging)
            # `final` is trusted for good once it exists: every unpacked byte is on the disk
            # before the rename names it, so a guest killed just after keeps no cut-off file.
            os.sync()
            os.rename(staging, final)
        finally:
            shutil.rmtree(staging, ignore_errors=True)
    # Before anything names this root: a root the unit cannot start in stops the start here.
    check_programs(final, config)
    bind_read_only(final)
    if config.get("relay") == CARRIED:
        place_engine_in_its_slice()
        load_carried_rules()
    write_environment(config)
    with open(CURRENT, "w") as handle:
        handle.write(digest)


def settle():
    config = read_config()
    deadline = time.monotonic() + 180
    url = f"http://127.0.0.1:{config['port']}/health"
    while True:
        try:
            with urllib.request.urlopen(url, timeout=3) as response:
                if response.status == 200:
                    break
        except OSError:
            pass
        if time.monotonic() > deadline:
            raise Refused("engine never answered its health route")
        # exact-wait: polls this guest's own engine on loopback
        time.sleep(1)
    # Only once the new engine is healthy: earlier digests' folders go.
    keep = config["tar"]["sha256"]
    for name in os.listdir(STORE):
        if name != keep:
            shutil.rmtree(os.path.join(STORE, name), ignore_errors=True)


# By name: nft resolves it as the rules load, after systemd-sysusers made the user (the uid it gets
# depends on what the image already holds).
ENGINE_UID = '"openbot-engine"'
# The host's relay to the server's model gateway and tool route (QEMU `guestfwd`).
RELAY_ADDRESS = "10.0.2.100"
RELAY_PORT = 3001
# Windows: QEMU's guestfwd can't start its command there, so the engine's 10.0.2.100:3001 is led to
# the governed carrier's alias instead, which carries it to Desktop's relay. The config disk says so
# (`"relay": "carrier"`); without it (the Mac) nothing below `CARRIED_RULESET` is loaded.
CARRIED = "carrier"
CARRIER_ALIAS = "198.51.100.254"
# The engine's own slice, on Windows alone: a cgroup that outlives the engine's restarts, so the
# rules matched by it hold for every start. Made at run time (`place_engine_in_its_slice`), so the
# Mac's units are as they were.
ENGINE_SLICE = '"openbotengine.slice"'
SLICE_UNIT = "/run/systemd/system/openbotengine.slice"
SLICE_DROPIN = "/run/systemd/system/openbot-engine.service.d/50-carried-slice.conf"
SLICE_CGROUP = "/sys/fs/cgroup/openbotengine.slice"
# The uplink's table (uplink.service), which the carried rules join; the uplink starts on its own.
UPLINK_WAIT_SECONDS = 60
# The governed uplink's mark and table (uplink.nft).
UPLINK_MARK = "0x4f42"


# Every engine's port is in this range (shared/harnesses.json); the Computer's 4100 is not.
ENGINE_PORTS = "4200-4299"
# Where QEMU's user network delivers a host forward from: its host address.
SLIRP_HOST = "10.0.2.2"

RELAY_ACCEPT = f"meta skuid {ENGINE_UID} ip daddr {RELAY_ADDRESS} tcp dport {RELAY_PORT} accept"
# The same one way out, once the carried rules led it to the alias: still only what the engine sent
# to 10.0.2.100:3001, now on its way to the alias's 3001 alone.
CARRIED_RELAY_ACCEPT = (
    f"meta skuid {ENGINE_UID} ct original ip daddr {RELAY_ADDRESS} ct original proto-dst {RELAY_PORT}"
    f" ip daddr {CARRIER_ALIAS} tcp dport {RELAY_PORT} accept"
)

RULESET_TEMPLATE = """\
table inet openbot_engine
delete table inet openbot_engine
table inet openbot_engine {{
    chain engine_output {{
        type filter hook output priority filter - 10; policy accept;
        tcp sport {ENGINE_PORTS} meta skuid != {ENGINE_UID} drop
        meta skuid {ENGINE_UID} tcp sport {ENGINE_PORTS} ct state established,related accept
        {relay_accept}
        meta skuid {ENGINE_UID} oifname "lo" ip daddr 127.0.0.1 tcp dport {ENGINE_PORTS} accept
        meta skuid {ENGINE_UID} limit rate 20/minute log prefix "openbot-engine refused: " level info
        meta skuid {ENGINE_UID} drop
        oifname "lo" tcp dport {ENGINE_PORTS} meta skuid != 0 drop
        ip daddr {RELAY_ADDRESS} tcp dport {RELAY_PORT} drop
        ip daddr {SLIRP_HOST} ct state new drop
    }}
    chain engine_input {{
        type filter hook input priority filter - 10; policy accept;
        iifname != "lo" meta nfproto ipv4 ip saddr != {SLIRP_HOST} tcp dport {ENGINE_PORTS} drop
        iifname != "lo" meta nfproto ipv6 tcp dport {ENGINE_PORTS} drop
    }}
}}
"""


def engine_ruleset(relay_accept):
    return RULESET_TEMPLATE.format(
        ENGINE_PORTS=ENGINE_PORTS,
        ENGINE_UID=ENGINE_UID,
        RELAY_ADDRESS=RELAY_ADDRESS,
        RELAY_PORT=RELAY_PORT,
        SLIRP_HOST=SLIRP_HOST,
        relay_accept=relay_accept,
    )


RULESET = engine_ruleset(RELAY_ACCEPT)

# Windows only (`"relay": "carrier"`), on top of the engine's firewall: exactly one DNAT and one
# accept, both matched by the engine's own slice, for the alias's 3001 alone.
# - The engine's 10.0.2.100:3001 is marked for the governed uplink (so it routes there, and leaves
#   from the uplink's address, uplink.nft `guest_source`) and led to 198.51.100.254:3001.
#   The DNAT counts what it leads (`counter`), so a check can see that only the engine's
#   connections took it: the accept below would drop anyone else's anyway, so it alone would not show a wider DNAT.
# - On the carrier's card, every connection to the alias's 3001 is dropped but the engine's.
# Nobody else's connection is led anywhere: the Bot's shell keeps its drop at 10.0.2.100:3001
# (`RULESET`), and the alias's 3001 refuses it. Every other alias port stays refused to the engine
# (`CARRIED_RELAY_ACCEPT` is its only way out).
CARRIED_RULESET = f"""\
table inet openbot_engine_carried
delete table inet openbot_engine_carried
table inet openbot_engine_carried {{
    chain carried_route {{
        type route hook output priority mangle; policy accept;
        socket cgroupv2 level 1 {ENGINE_SLICE} ip daddr {RELAY_ADDRESS} tcp dport {RELAY_PORT} meta mark set {UPLINK_MARK}
    }}
    chain carried_dnat {{
        type nat hook output priority dstnat; policy accept;
        socket cgroupv2 level 1 {ENGINE_SLICE} ip daddr {RELAY_ADDRESS} tcp dport {RELAY_PORT} counter dnat ip to {CARRIER_ALIAS}:{RELAY_PORT}
    }}
}}
table inet openbot_vnext_uplink {{
    chain engine_relay {{
    }}
}}
flush chain inet openbot_vnext_uplink engine_relay
add rule inet openbot_vnext_uplink engine_relay meta mark {UPLINK_MARK} socket cgroupv2 level 1 {ENGINE_SLICE} ct mark set {UPLINK_MARK} accept
add rule inet openbot_vnext_uplink engine_relay drop
"""
# Ahead of everything else in uplink.nft's `guest_output`, once, and on any card: the engine's
# packet is led to the carrier's card by `carried_route` inside the output hook, and every output
# chain after it still sees the card it was first routed to (`oifname` is fixed when the hook
# starts), so a match on the carrier's card would never see it.
CARRIED_JUMP = f"ip daddr {CARRIER_ALIAS} tcp dport {RELAY_PORT} jump engine_relay"


def load_rules():
    """
    The engine's firewall, loaded before the network and before both the engine and the Computer,
    with no input of its own, so it never waits on the config disk.

    - Only the engine's user answers from an engine port: anyone else who listens there first (the
      Bot's shell, while the engine is stopped) has its replies dropped, so the host's forward
      never reaches it.
    - The engine's user reaches the host's relay and the engine's port (the Claude SDK's CLI calls
      the engine's model proxy at 127.0.0.1:<port>) and nothing else: not the Computer's 4100, nothing
      else in the guest, no other address. It answers only from an engine port, so a listener of
      its own on 4100 (with the Computer stopped) answers nobody.
    - The engine ports answer the host's forward (from slirp's host address) and root's health
      check, and nobody else in the guest: the Bot's shell (pwuser) is refused on every local
      address, v4 and v6, because traffic to a local address leaves through `lo` with its sender's
      uid.
    - Nobody but the engine reaches the relay. Nobody in the guest opens a connection to slirp's
      host address, so a call to a host-forwarded port (the engine's, the Computer's) can't come
      back in from 10.0.2.2 and pass the inbound rule. Replies to the host's forwards pass.
    """
    subprocess.run(["nft", "-f", "-"], input=RULESET, text=True, check=True)


def place_engine_in_its_slice():
    """
    Windows only: a runtime slice unit and a runtime drop-in put `openbot-engine.service` in
    `openbotengine.slice`, before the engine starts; both live in /run and go with the boot. The
    slice is started, so its cgroup exists when the carried rules name it.
    """
    for path, text in (
        (SLICE_UNIT, "[Unit]\nDescription=OpenBot engine (carried relay)\n\n[Slice]\n"),
        (SLICE_DROPIN, "[Service]\nSlice=openbotengine.slice\n"),
    ):
        os.makedirs(os.path.dirname(path), mode=0o755, exist_ok=True)
        with open(path, "w") as handle:
            handle.write(text)
        os.chmod(path, 0o644)
    subprocess.run(["systemctl", "daemon-reload"], check=True)
    subprocess.run(["systemctl", "start", "openbotengine.slice"], check=True)
    if not os.path.isdir(SLICE_CGROUP):
        raise Refused("the engine's slice has no cgroup")


def load_carried_rules():
    """
    Windows (the config's `"relay": "carrier"`): the engine's one way out goes through the governed
    carrier (`CARRIED_RULESET`), and the engine's firewall passes it there alone
    (`CARRIED_RELAY_ACCEPT`). One transaction; it fails, and the engine does not start, when the
    uplink's table or the engine's slice is missing.
    """
    deadline = time.monotonic() + UPLINK_WAIT_SECONDS
    while True:
        listed = subprocess.run(
            ["nft", "-j", "list", "chain", "inet", "openbot_vnext_uplink", "guest_output"],
            capture_output=True,
            text=True,
        )
        if listed.returncode == 0:
            break
        if time.monotonic() > deadline:
            raise Refused("the governed uplink's firewall never loaded")
        # exact-wait: polls this guest's own local nft table
        time.sleep(1)
    jumps = [
        item["rule"]
        for item in json.loads(listed.stdout).get("nftables", [])
        if "rule" in item and any("jump" in statement and statement["jump"].get("target") == "engine_relay"
                                  for statement in item["rule"].get("expr", []))
    ]
    rules = engine_ruleset(CARRIED_RELAY_ACCEPT) + CARRIED_RULESET
    if not jumps:
        rules += f"insert rule inet openbot_vnext_uplink guest_output {CARRIED_JUMP}\n"
    subprocess.run(["nft", "-f", "-"], input=rules, text=True, check=True)


def main(argv):
    try:
        if argv[1:] == ["prepare"]:
            prepare()
        elif argv[1:] == ["settle"]:
            settle()
        elif argv[1:] == ["rules"]:
            load_rules()
        else:
            raise Refused("usage: engine-prepare.py prepare|settle|rules")
    except (Refused, OSError, tarfile.TarError, json.JSONDecodeError, subprocess.CalledProcessError) as error:
        print(f"openbot-engine: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
