#!/usr/bin/python3 -I
"""OpenBot host-share agent: runs one folder operation per request from OpenBot Desktop.

Desktop talks to this agent over the virtio-serial port openbot-vnext.host-share, one JSON object
per line (protocol version 1). For each `run` request Desktop hot-plugs a second port that carries a
9P2000.L share of exactly one granted folder. The agent mounts that port at /approved in a fresh
mount namespace (read-only unless the operation may write), hides the rest of the guest's data
there (see HIDDEN), runs the script as the unprivileged sandbox user with no network under
`timeout`, unmounts, and only then answers.

`host-share-agent.py op` is the per-operation helper. The agent starts one for each operation, so
each operation has its own mount namespace, and the mount ends with it.
"""

import base64
import collections
import ctypes
import json
import math
import os
import pwd
import re
import select
import socket
import subprocess
import sys
import threading
import time

PROTOCOL = 1
# 3: each operation runs as its own slot's user. Desktop refuses an agent older than that.
# 4: a long output keeps its start as well as its end (`printed`).
VERSION = "4"
CONTROL = "/dev/virtio-ports/openbot-vnext.host-share"
PORTS = "/dev/virtio-ports"
MAX_CONCURRENT = 4
# One sandbox user per slot, so operations that run at once never share a uid. A slot is free
# again only once its operation's cgroup is gone (host-share.sysusers makes the users).
SANDBOX_USERS = tuple(f"openbot-share-{slot}" for slot in range(MAX_CONCURRENT))
MAX_FRAME = 16 * 1024 * 1024
PORT_WAIT = 10.0
SEND_STALL = 60.0
# What the sandboxed script must not see: the Computer's data disk and stock trees (its workspace
# and browser profiles), other services' sockets and state, home folders, and the shared temp
# folders. Each gets an empty read-only tmpfs in the helper's mount namespace.
HIDDEN = ("/run", "/opt", "/home", "/root", "/srv", "/mnt", "/media", "/var", "/dev/shm")
ID_PATTERN = re.compile(r"\A[A-Za-z0-9._-]{1,128}\Z")
PORT_PATTERN = re.compile(r"\Aopenbot-vnext\.share\.[0-9]{1,12}\Z")
KINDS = {"list", "read", "write", "run", "other"}
# `settle`: the Computer's unit stopped (the Bots' programs end with it), then the data disk's
# file system written through (syncfs commits its journal too), before Desktop reads what was
# written to the disk and shuts the guest down.
COMPUTER_UNIT = "openbot-managed-computer.service"
DATA_MOUNT = "/run/openbot-vnext-guest-data/data"
SETTLE_STOP_LIMIT = 120
CGROUP_ROOT = "/sys/fs/cgroup"

CLONE_NEWNS = 0x00020000
CLONE_NEWNET = 0x40000000
MS_RDONLY = 1
MS_NOSUID = 2
MS_NODEV = 4
MS_NOEXEC = 8
MS_REC = 16384
MS_PRIVATE = 1 << 18
MNT_DETACH = 2
PR_SET_PDEATHSIG = 1
PR_SET_NO_NEW_PRIVS = 38
PR_CAPBSET_DROP = 24
PR_CAP_AMBIENT = 47
PR_CAP_AMBIENT_CLEAR_ALL = 4

libc = ctypes.CDLL(None, use_errno=True)
libc.mount.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_char_p, ctypes.c_ulong, ctypes.c_char_p]
libc.umount2.argtypes = [ctypes.c_char_p, ctypes.c_int]
libc.prctl.argtypes = [ctypes.c_int, ctypes.c_ulong, ctypes.c_ulong, ctypes.c_ulong, ctypes.c_ulong]


def log(text):
    sys.stderr.write(f"host-share: {text}\n")
    sys.stderr.flush()


def mount(source, target, fstype, flags, data):
    if libc.mount(source.encode(), target.encode(), fstype.encode() if fstype else None, flags,
                  data.encode() if data else None) != 0:
        error = ctypes.get_errno()
        raise OSError(error, f"mount {target}: {os.strerror(error)}")


def unmount(target):
    if libc.umount2(target.encode(), 0) != 0:
        libc.umount2(target.encode(), MNT_DETACH)


# ---------- per-operation helper (runs as root in its own process) ----------

def operation(request_fd, status_fd):
    """Reads the request from one pipe, reports on another: {"started":..}, then {"exit_code":..} or {"error":..}."""
    with os.fdopen(request_fd, "rb") as source:
        request = json.loads(source.read())
    status = os.fdopen(status_fd, "w", buffering=1)
    os.set_inheritable(status_fd, False)

    def report(value):
        status.write(json.dumps(value) + "\n")

    relay_pid = None
    try:
        os.unshare(CLONE_NEWNS)
        mount("none", "/", None, MS_REC | MS_PRIVATE, None)
        port_fd = os.open(os.path.join(PORTS, request["port"]), os.O_RDWR | os.O_CLOEXEC)
        # The kernel's fd transport reads and writes with kernel_read/kernel_write, which a virtio
        # console port does not support (it has no read_iter/write_iter: the mount fails with
        # EINVAL). So the kernel gets one end of a socket pair, and a relay copies bytes between
        # the other end and the port. The relay holds the port; it ends when either side closes.
        kernel_end, relay_end = socket.socketpair(socket.AF_UNIX, socket.SOCK_STREAM)
        relay_pid = os.fork()
        if relay_pid == 0:
            try:
                kernel_end.close()
                status.close()
                relay(port_fd, relay_end.detach())
            finally:
                os._exit(0)
        os.close(port_fd)
        relay_end.close()
        fd = kernel_end.fileno()
        flags = MS_NOSUID | MS_NODEV | (0 if request["writable"] else MS_RDONLY)
        options = (f"trans=fd,rfdno={fd},wfdno={fd},version=9p2000.L,msize={request['msize']},"
                   f"access=user,cache=none")
        try:
            mount(request["tag"], "/approved", "9p", flags, options)
        except OSError as error:
            report({"error": "mount_failed", "message": str(error)})
            end_relay(relay_pid)
            return
        # The mount holds its own reference to the socket now.
        kernel_end.close()
    except OSError as error:
        report({"error": "spawn_failed", "message": str(error)})
        end_relay(relay_pid)
        return

    try:
        try:
            user = pwd.getpwnam(request["user"])
        except KeyError:
            # Never fall back to a user another operation may be running as.
            report({"error": "spawn_failed", "message": f"no sandbox user {request['user']}"})
            return
        if user.pw_uid == 0 or user.pw_gid == 0:
            report({"error": "spawn_failed", "message": "the sandbox user is root"})
            return
        mount("tmpfs", "/workspace", "tmpfs", MS_NOSUID | MS_NODEV,
              f"size=128m,mode=700,uid={user.pw_uid},gid={user.pw_gid}")
        mount("tmpfs", "/tmp", "tmpfs", MS_NOSUID | MS_NODEV | MS_NOEXEC,
              f"size=64m,mode=700,uid={user.pw_uid},gid={user.pw_gid}")
        try:
            for target in HIDDEN:
                if os.path.isdir(target) and not os.path.islink(target):
                    mount("tmpfs", target, "tmpfs", MS_RDONLY | MS_NOSUID | MS_NODEV | MS_NOEXEC, "size=4k,mode=755")
        except OSError as error:
            # Never run the script with the rest of the guest in view.
            report({"error": "spawn_failed", "message": str(error)})
            return
        procs = os.path.join(request["cgroup"], "cgroup.procs")
        seconds = max(1, math.ceil(request["timeout_ms"] / 1000))

        def sandbox():
            # Order matters: join the cgroup and leave the network while still root, then become the
            # sandbox user with no capabilities and no way to gain privileges.
            with open(procs, "w") as cgroup:
                cgroup.write("0")
            os.unshare(CLONE_NEWNET)
            for capability in range(64):
                libc.prctl(PR_CAPBSET_DROP, capability, 0, 0, 0)
            libc.prctl(PR_CAP_AMBIENT, PR_CAP_AMBIENT_CLEAR_ALL, 0, 0, 0)
            if libc.prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) != 0:
                raise OSError(ctypes.get_errno(), "no_new_privs")
            os.setgroups([])
            os.setresgid(user.pw_gid, user.pw_gid, user.pw_gid)
            os.setresuid(user.pw_uid, user.pw_uid, user.pw_uid)
            os.chdir("/workspace")

        started = time.monotonic()
        try:
            child = subprocess.Popen(
                ["/usr/bin/timeout", "--signal=TERM", "--kill-after=1s", f"{seconds}s",
                 "/bin/sh", "-lc", request["script"]],
                stdin=0, stdout=1, stderr=2, close_fds=True, preexec_fn=sandbox,
                env={"PATH": "/usr/local/bin:/usr/bin:/bin", "HOME": "/workspace"})
        except (OSError, subprocess.SubprocessError) as error:
            report({"error": "spawn_failed", "message": str(error)})
            return
        report({"started": True})
        code = child.wait()
        ran_for = int((time.monotonic() - started) * 1000)
        # Nothing of the operation may outlive it: kill what is left in its cgroup first.
        try:
            with open(os.path.join(request["cgroup"], "cgroup.kill"), "w") as kill:
                kill.write("1")
        except OSError:
            pass
        report({"exit_code": code if code >= 0 else 128 - code, "ran_for_ms": ran_for})
    finally:
        os.close(0)
        for target in ("/tmp", "/workspace", "/approved"):
            unmount(target)
        end_relay(relay_pid)


def relay(port_fd, socket_fd):
    """Copies bytes both ways between the share port and the kernel's socket until either side ends."""
    # If the helper dies (a cancel kills it), the relay dies too, so nothing keeps the namespace alive.
    libc.prctl(PR_SET_PDEATHSIG, 9, 0, 0, 0)
    null = os.open(os.devnull, os.O_RDWR)
    for standard in (0, 1, 2):
        os.dup2(null, standard)
    pairs = {port_fd: socket_fd, socket_fd: port_fd}
    poller = select.poll()
    for fd in pairs:
        os.set_blocking(fd, True)
        poller.register(fd, select.POLLIN)
    while True:
        for fd, mask in poller.poll():
            if mask & select.POLLIN:
                data = os.read(fd, 1 << 20)
            else:
                data = b""
            if not data:
                return
            view = memoryview(data)
            while view:
                view = view[os.write(pairs[fd], view):]


def end_relay(pid):
    if pid is None:
        return
    try:
        os.kill(pid, 9)
        os.waitpid(pid, 0)
    except (ProcessLookupError, ChildProcessError):
        pass


# ---------- agent ----------

CONTINUATION_BYTES = tuple(bytes([byte]) for byte in range(0x80, 0xC0))


def characters(data):
    """How many characters `data` holds as UTF-8: every byte that is not a continuation byte."""
    return len(data) - sum(data.count(byte) for byte in CONTINUATION_BYTES)


class Ends:
    """Keeps the first half and the last half of the `limit` bytes written to it, and counts the
    characters left out between them. A failing command says what went wrong first at its start
    and how it ended at its end, so both are kept (Desktop joins them with one counted marker)."""

    def __init__(self, limit):
        self.limit = limit
        self.start_size = limit // 2
        self.end_size = limit - self.start_size
        self.start = bytearray()
        self.parts = collections.deque()
        self.size = 0
        self.total = 0
        self.omitted = 0

    def add(self, chunk):
        self.total += len(chunk)
        room = self.start_size - len(self.start)
        if room > 0:
            self.start += chunk[:room]
            chunk = chunk[room:]
        if not chunk:
            return
        self.parts.append(chunk)
        self.size += len(chunk)
        while self.size - len(self.parts[0]) >= self.end_size:
            dropped = self.parts.popleft()
            self.size -= len(dropped)
            self.omitted += characters(dropped)

    def value(self):
        """The start, the end, and the characters left out between them."""
        data = b"".join(self.parts)
        cut = max(0, len(data) - self.end_size)
        return bytes(self.start), data[cut:], self.omitted + characters(data[:cut])


def drain(stream, ends):
    while chunk := stream.read(65536):
        ends.add(chunk)
    stream.close()


def printed(stdout, stderr):
    """What the script printed, as the answer carries it. `*_b64` is each stream's end, as an agent
    older than 4 sent it; `*_start_b64` its start and `*_omitted` the characters between the two."""
    answer = {}
    for name, ends in (("stdout", stdout), ("stderr", stderr)):
        start, end, omitted = ends.value()
        answer[f"{name}_start_b64"] = base64.b64encode(start).decode()
        answer[f"{name}_b64"] = base64.b64encode(end).decode()
        answer[f"{name}_omitted"] = omitted
        answer[f"{name}_truncated"] = ends.total > ends.limit
    return answer


class Agent:
    def __init__(self):
        self.write_lock = threading.Lock()
        self.state_lock = threading.Lock()
        self.fd = None
        self.operations = {}
        # Slots (indexes into SANDBOX_USERS) whose operation may still have processes.
        self.slots = set()
        self.cgroup = self.own_cgroup()

    # --- control port ---

    def send(self, value):
        line = (json.dumps(value, separators=(",", ":")) + "\n").encode()
        with self.write_lock:
            fd = self.fd
            if fd is None:
                return
            # The port is non-blocking (for the read loop), so a write returns EAGAIN whenever the
            # host has not yet taken what is queued. Wait until the port takes more and keep going:
            # a frame cut short would also corrupt the frame after it.
            poller = select.poll()
            poller.register(fd, select.POLLOUT)
            view = memoryview(line)
            stalled = 0.0
            try:
                while view:
                    try:
                        view = view[os.write(fd, view):]
                        stalled = 0.0
                    except BlockingIOError:
                        events = poller.poll(1000)
                        if any(mask & (select.POLLERR | select.POLLHUP) for _, mask in events):
                            log(f"write failed: host side closed with {len(view)} of {len(line)} bytes unsent")
                            return
                        if not events:
                            stalled += 1.0
                            if stalled >= SEND_STALL:
                                log(f"write failed: host took nothing for {SEND_STALL:.0f} s, "
                                    f"{len(view)} of {len(line)} bytes unsent")
                                return
            except OSError as error:
                log(f"write failed: {error}")

    def hello(self):
        self.send({"type": "hello", "protocol": PROTOCOL, "from": "openbot-vnext-host-share",
                   "version": VERSION, "features": ["run", "cancel", "settle"],
                   "max_concurrent": MAX_CONCURRENT})

    def error(self, ident, code, message):
        self.send({"type": "error", "id": ident, "code": code, "message": message})

    def open_control(self):
        while not os.path.exists(CONTROL):
            # exact-wait: this guest's own device node, which no other client waits on
            time.sleep(0.5)
        fd = os.open(CONTROL, os.O_RDWR | os.O_CLOEXEC | os.O_NONBLOCK)
        with self.write_lock:
            self.fd = fd
        log("control port open")
        self.hello()
        return fd

    def serve(self):
        # Only this loop opens and closes the control port, so it keeps the fd it opened; self.fd
        # is the copy send() uses, None while the port is closed.
        fd = self.open_control()
        buffer = b""
        discarding = False
        poller = select.poll()
        poller.register(fd, select.POLLIN)
        while True:
            events = poller.poll(1000)
            if not events:
                continue
            _, mask = events[0]
            chunk = b""
            if mask & select.POLLIN:
                try:
                    chunk = os.read(fd, 65536)
                except BlockingIOError:
                    continue
            if not chunk:
                # The host side went away. Re-open the port and greet again when it is back.
                poller.unregister(fd)
                with self.write_lock:
                    os.close(fd)
                    self.fd = None
                # exact-wait: this guest's own control port, re-opened by its one agent
                time.sleep(0.5)
                fd = self.open_control()
                poller.register(fd, select.POLLIN)
                buffer, discarding = b"", False
                continue
            buffer += chunk
            while b"\n" in buffer:
                line, buffer = buffer.split(b"\n", 1)
                if discarding:
                    discarding = False
                    self.oversized(line)
                    continue
                self.dispatch(line)
            if len(buffer) >= MAX_FRAME:
                discarding = True
                buffer = buffer[:4096]

    def oversized(self, tail):
        match = re.search(rb'"id"\s*:\s*"([A-Za-z0-9._-]{1,128})"', tail)
        if match:
            self.error(match.group(1).decode(), "bad_request", "frame too long")

    def dispatch(self, line):
        try:
            frame = json.loads(line.decode("utf-8"))
            if not isinstance(frame, dict):
                raise ValueError("not an object")
        except (UnicodeDecodeError, ValueError):
            self.error(None, "bad_request", "not a JSON object")
            return
        kind = frame.get("type")
        if kind == "hello":
            if frame.get("protocol") == PROTOCOL:
                self.hello()
            else:
                self.error(None, "unsupported_protocol", f"this agent speaks protocol {PROTOCOL}")
        elif kind == "run":
            self.run(frame)
        elif kind == "cancel":
            self.cancel(frame.get("id"))
        elif kind == "settle":
            ident = frame.get("id")
            if not isinstance(ident, str) or not ID_PATTERN.match(ident):
                self.error(None, "bad_request", "invalid id")
                return
            threading.Thread(target=self.settle, args=(ident,), daemon=True).start()
        else:
            ident = frame.get("id")
            self.error(ident if isinstance(ident, str) else None, "bad_request", "unknown type")

    def settle(self, ident):
        """Stops the Computer, then writes the data disk through; answers only once both are done."""
        try:
            subprocess.run(["/usr/bin/systemctl", "stop", COMPUTER_UNIT], check=True,
                           timeout=SETTLE_STOP_LIMIT, stdin=subprocess.DEVNULL,
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            if not os.path.ismount(DATA_MOUNT):
                raise OSError(f"{DATA_MOUNT} is not mounted")
            fd = os.open(DATA_MOUNT, os.O_RDONLY | os.O_DIRECTORY | os.O_CLOEXEC)
            try:
                if libc.syncfs(fd) != 0:
                    raise OSError(ctypes.get_errno(), "syncfs failed")
            finally:
                os.close(fd)
        except (OSError, subprocess.SubprocessError) as error:
            log(f"settle failed: {error}")
            self.error(ident, "settle_failed", "the data disk could not be settled")
            return
        log("settled: the Computer stopped and its data disk was written through")
        self.send({"type": "result", "id": ident, "settled": True})

    # --- operations ---

    @staticmethod
    def own_cgroup():
        """Moves the agent into <service cgroup>/agent and enables memory and pids for operations."""
        with open("/proc/self/cgroup") as entry:
            relative = entry.read().strip().split("::", 1)[1]
        base = os.path.join(CGROUP_ROOT, relative.lstrip("/"))
        if os.path.basename(base) == "agent":
            base = os.path.dirname(base)
        leaf = os.path.join(base, "agent")
        os.makedirs(leaf, exist_ok=True)
        with open(os.path.join(leaf, "cgroup.procs"), "w") as procs:
            procs.write("0")
        with open(os.path.join(base, "cgroup.subtree_control"), "w") as control:
            control.write("+memory +pids")
        return base

    @staticmethod
    def validate(frame):
        ident = frame.get("id")
        if not isinstance(ident, str) or not ID_PATTERN.match(ident):
            return None, "id"
        if frame.get("kind") not in KINDS:
            return ident, "kind"
        if not isinstance(frame.get("port"), str) or not PORT_PATTERN.match(frame["port"]):
            return ident, "port"
        if frame.get("tag") != "openbot-approved":
            return ident, "tag"
        if not isinstance(frame.get("writable"), bool):
            return ident, "writable"
        if not isinstance(frame.get("script"), str) or "\0" in frame["script"]:
            return ident, "script"
        for name in ("timeout_ms", "memory_bytes", "pids_limit", "output_limit", "msize"):
            value = frame.get(name)
            if not isinstance(value, int) or isinstance(value, bool) or value <= 0:
                return ident, name
        stdin = frame.get("stdin_b64")
        if not isinstance(stdin, str):
            return ident, "stdin_b64"
        try:
            frame["stdin"] = base64.b64decode(stdin, validate=True)
        except ValueError:
            return ident, "stdin_b64"
        return ident, None

    def run(self, frame):
        ident, problem = self.validate(frame)
        if problem:
            self.error(ident, "bad_request", f"invalid {problem}")
            return
        with self.state_lock:
            if ident in self.operations:
                self.error(ident, "bad_request", "id in use")
                return
            free = [slot for slot in range(MAX_CONCURRENT) if slot not in self.slots]
            if len(self.operations) >= MAX_CONCURRENT or not free:
                self.error(ident, "busy", "too many operations")
                return
            self.slots.add(free[0])
            self.operations[ident] = {"canceled": False, "process": None, "started": False,
                                      "cgroup": None, "answered": False, "slot": free[0]}
        threading.Thread(target=self.operate, args=(ident, frame), daemon=True).start()

    def finish(self, ident, answer):
        with self.state_lock:
            entry = self.operations.pop(ident, None)
        if entry is not None:
            self.send(answer)

    def operate(self, ident, frame):
        entry = self.operations[ident]
        cgroup = os.path.join(self.cgroup, f"op-{ident}")
        try:
            deadline = time.monotonic() + PORT_WAIT
            port = os.path.join(PORTS, frame["port"])
            while not os.path.exists(port):
                if entry["canceled"]:
                    self.finish(ident, {"type": "error", "id": ident, "code": "canceled",
                                        "message": "canceled before start"})
                    return
                if time.monotonic() > deadline:
                    self.finish(ident, {"type": "error", "id": ident, "code": "port_missing",
                                        "message": "share port did not appear"})
                    return
                # exact-wait: this guest's own hot-plugged port, under a deadline
                time.sleep(0.05)
            os.mkdir(cgroup)
            entry["cgroup"] = cgroup
            with open(os.path.join(cgroup, "memory.max"), "w") as limit:
                limit.write(str(frame["memory_bytes"]))
            with open(os.path.join(cgroup, "memory.swap.max"), "w") as limit:
                limit.write("0")
            with open(os.path.join(cgroup, "pids.max"), "w") as limit:
                limit.write(str(frame["pids_limit"]))
            request = {key: frame[key] for key in ("port", "tag", "writable", "script", "timeout_ms", "msize")}
            request["cgroup"] = cgroup
            request["user"] = SANDBOX_USERS[entry["slot"]]
            self.run_helper(ident, entry, frame, request)
        except Exception as error:  # noqa: BLE001 - every failure must still answer once
            log(f"{ident}: {error!r}")
            self.finish(ident, {"type": "error", "id": ident, "code": "internal", "message": "internal error"})
        finally:
            # The slot's user is free for the next operation only once nothing of this one is left.
            if not entry.get("cgroup") or self.remove_cgroup(entry["cgroup"]):
                with self.state_lock:
                    self.slots.discard(entry["slot"])
            else:
                log(f"{ident}: keeping slot {entry['slot']} busy, its cgroup is still there")

    def run_helper(self, ident, entry, frame, request):
        request_read, request_write = os.pipe()
        status_read, status_write = os.pipe()
        stdin_read, stdin_write = (None, None)
        if frame["stdin"]:
            stdin_read, stdin_write = os.pipe()
        with self.state_lock:
            if entry["canceled"]:
                for fd in (request_read, request_write, status_read, status_write, stdin_read, stdin_write):
                    if fd is not None:
                        os.close(fd)
                self.operations.pop(ident, None)
                self.send({"type": "error", "id": ident, "code": "canceled", "message": "canceled before start"})
                return
            process = subprocess.Popen(
                [sys.executable, "-I", os.path.abspath(__file__), "op", str(request_read), str(status_write)],
                stdin=stdin_read if stdin_read is not None else subprocess.DEVNULL,
                stdout=subprocess.PIPE, stderr=subprocess.PIPE, close_fds=True,
                pass_fds=(request_read, status_write))
            entry["process"] = process
        for fd in (request_read, status_write, stdin_read):
            if fd is not None:
                os.close(fd)
        payload = json.dumps(request).encode()
        threading.Thread(target=self.feed, args=(request_write, payload), daemon=True).start()
        if stdin_write is not None:
            threading.Thread(target=self.feed, args=(stdin_write, frame["stdin"]), daemon=True).start()
        stdout, stderr = Ends(frame["output_limit"]), Ends(frame["output_limit"])
        readers = [threading.Thread(target=drain, args=(process.stdout, stdout), daemon=True),
                   threading.Thread(target=drain, args=(process.stderr, stderr), daemon=True)]
        for reader in readers:
            reader.start()
        outcome = {}
        with os.fdopen(status_read, "r") as status:
            for line in status:
                value = json.loads(line)
                if value.get("started"):
                    entry["started"] = True
                else:
                    outcome = value
        process.wait()
        for reader in readers:
            reader.join()
        # The helper has exited: its mount namespace, the 9P mount and the port fd are gone.
        if "exit_code" in outcome:
            self.finish(ident, {
                "type": "result", "id": ident, "exit_code": outcome["exit_code"],
                "oom_killed": self.oom_killed(entry["cgroup"]), "ran_for_ms": outcome["ran_for_ms"],
                **printed(stdout, stderr)})
        elif entry["canceled"] and entry["started"]:
            self.finish(ident, {
                "type": "result", "id": ident, "exit_code": 137, "oom_killed": False, "ran_for_ms": 0,
                **printed(stdout, stderr)})
        elif entry["canceled"]:
            self.finish(ident, {"type": "error", "id": ident, "code": "canceled", "message": "canceled before start"})
        elif "error" in outcome:
            self.finish(ident, {"type": "error", "id": ident, "code": outcome["error"],
                                "message": outcome.get("message", "")[:200]})
        else:
            self.finish(ident, {"type": "error", "id": ident, "code": "internal",
                                "message": f"helper exited {process.returncode}"})

    @staticmethod
    def feed(fd, data):
        try:
            view = memoryview(data)
            while view:
                view = view[os.write(fd, view):]
        except OSError:
            pass
        finally:
            os.close(fd)

    @staticmethod
    def oom_killed(cgroup):
        try:
            with open(os.path.join(cgroup, "memory.events")) as events:
                for line in events:
                    name, count = line.split()
                    if name == "oom_kill" and int(count) > 0:
                        return True
        except OSError:
            pass
        return False

    @staticmethod
    def remove_cgroup(cgroup):
        """Kills what is left in `cgroup` and removes it; False if it is still there."""
        for _ in range(50):
            try:
                with open(os.path.join(cgroup, "cgroup.kill"), "w") as kill:
                    kill.write("1")
                os.rmdir(cgroup)
                return True
            except FileNotFoundError:
                return True
            except OSError:
                # exact-wait: this guest's own cgroup, emptied by the kill above
                time.sleep(0.1)
        log(f"could not remove {cgroup}")
        return False

    def cancel(self, ident):
        if not isinstance(ident, str):
            return
        with self.state_lock:
            entry = self.operations.get(ident)
            if entry is None:
                return
            entry["canceled"] = True
            process, cgroup = entry["process"], entry["cgroup"]
        if cgroup:
            try:
                with open(os.path.join(cgroup, "cgroup.kill"), "w") as kill:
                    kill.write("1")
            except OSError:
                pass
        if process is not None and not entry["started"]:
            # Still mounting: ending the helper ends its namespace, its mount and its port fd.
            process.kill()


def main():
    if sys.argv[1:2] == ["op"]:
        operation(int(sys.argv[2]), int(sys.argv[3]))
        return
    for mountpoint in ("/approved", "/workspace"):
        os.makedirs(mountpoint, mode=0o755, exist_ok=True)
    Agent().serve()


if __name__ == "__main__":
    main()
