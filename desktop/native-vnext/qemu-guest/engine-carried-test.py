"""Windows' carried engine relay, on a real kernel: `sudo python3 -I engine-carried-test.py`.

Linux, as root, with nft, iproute2 and cgroup v2. Two network namespaces stand in for the guest and
the governed carrier: the guest has QEMU's user network (10.0.2.15, no host behind 10.0.2.100) and
the carrier's card, `openbot-egress`, with uplink.nft and uplink.service's routes; the carrier's side
answers on the alias, 198.51.100.254. Then, with the engine's firewall and the carried rules
(engine-prepare.py `load_carried_rules`) loaded as on Windows:

- the engine (its slice, its user) reaches the alias's 3001 by its own 10.0.2.100:3001, and
  nothing else: not the alias's 3001 directly, not another alias port, not 10.0.2.100:3002;
- the Bot's shell (the Computer's slice, with the uplink mark its guest policy gives it) and any
  other unit get nothing at the alias's 3001 or 10.0.2.100:3001, while the shell still reaches
  another alias port as before;
- loading the rules again keeps one jump.

Without the carried rules (the Mac's firewall alone) the engine reaches nothing: the red.
`--mutant=<name>` loads a weakened rule set (`MUTANTS`), which must fail.
"""

import importlib.util
import json
import os
import pwd
import subprocess
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("engine_prepare", os.path.join(HERE, "engine-prepare.py"))
assert spec is not None and spec.loader is not None
engine = importlib.util.module_from_spec(spec)
spec.loader.exec_module(engine)

GUEST = "ob-carried-guest"
CARRIER = "ob-carried-carrier"
CGROUP = "/sys/fs/cgroup"
ENGINE_SLICE = "openbotengine.slice"
COMPUTER_SLICE = "openbotvnext.slice"
OTHER_SLICE = "openbotother.slice"
SHELL_USER = "nobody"

# Each weakens one part of the rule; each must turn a check red.
MUTANTS = {
    "no-cgroup-on-accept": (
        'meta mark 0x4f42 socket cgroupv2 level 1 "openbotengine.slice" ct mark set',
        "meta mark 0x4f42 ct mark set",
    ),
    "no-drop-for-others": ("add rule inet openbot_vnext_uplink engine_relay drop\n", ""),
    "dnat-for-everyone": (
        'socket cgroupv2 level 1 "openbotengine.slice" ip daddr 10.0.2.100 tcp dport 3001 counter dnat',
        "ip daddr 10.0.2.100 tcp dport 3001 counter dnat",
    ),
}


def run(*command, namespace=None, check=True, **options):
    prefix = ["nsenter", f"--net=/run/netns/{namespace}"] if namespace else []
    return subprocess.run(prefix + list(command), check=check, text=True, **options)


def in_guest(command, **options):
    """`engine-prepare.py`'s own nft calls, run in the guest's namespace."""
    return subprocess.run(["nsenter", f"--net=/run/netns/{GUEST}"] + list(command), **options)


def set_up():
    # The slices first: nft resolves a cgroup's path as its rules load.
    for slice_name in (ENGINE_SLICE, COMPUTER_SLICE, OTHER_SLICE):
        os.makedirs(os.path.join(CGROUP, slice_name), exist_ok=True)
    for namespace in (GUEST, CARRIER):
        run("ip", "netns", "del", namespace, check=False, stderr=subprocess.DEVNULL)
        run("ip", "netns", "add", namespace)
    run("ip", "link", "add", "openbot-egress", "netns", GUEST, "type", "veth", "peer", "name", "carrier0", "netns", CARRIER)
    run("ip", "link", "add", "enp0s4", "type", "dummy", namespace=GUEST)
    for command in [
        "ip link set lo up",
        "ip link set enp0s4 up",
        "ip -4 address add 10.0.2.15/24 dev enp0s4",
        # The guest's default route, by QEMU's user network as in the guest: without one the guest
        # finds no route back to the carrier's side for its ARP, and answers nothing on the card.
        "ip -4 route add default via 10.0.2.2 dev enp0s4",
        "sysctl -qw net.ipv4.conf.all.rp_filter=0",
        "sysctl -qw net.ipv4.conf.openbot-egress.src_valid_mark=1",
        f"nft -f {HERE}/uplink.nft",
        "ip link set openbot-egress up",
        "ip -4 address replace 192.0.2.15/24 dev openbot-egress noprefixroute",
        "ip -4 route replace 192.0.2.0/24 dev openbot-egress table 121",
        "ip -4 route replace default via 192.0.2.1 dev openbot-egress table 121",
        "ip -4 rule add priority 12100 fwmark 0x4f42 lookup 121",
    ]:
        run(*command.split(), namespace=GUEST)
    for command in [
        "ip link set lo up",
        "ip link set carrier0 up",
        "ip -4 address add 192.0.2.1/24 dev carrier0",
        "ip -4 address add 198.51.100.254/32 dev carrier0",
    ]:
        run(*command.split(), namespace=CARRIER)
    try:
        pwd.getpwnam("openbot-engine")
    except KeyError:
        run("useradd", "--system", "--no-create-home", "--shell", "/usr/sbin/nologin", "openbot-engine")


def tear_down():
    for namespace in (GUEST, CARRIER):
        run("ip", "netns", "del", namespace, check=False)
    for slice_name in (ENGINE_SLICE, COMPUTER_SLICE, OTHER_SLICE):
        try:
            os.rmdir(os.path.join(CGROUP, slice_name))
        except OSError:
            pass


CARRIER_SIDE = """
import socket, sys, threading
def serve(port):
    listener = socket.socket()
    listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    listener.bind(("198.51.100.254", port))
    listener.listen(16)
    while True:
        connection, peer = listener.accept()
        connection.sendall(f"carrier:{port} from {peer[0]}".encode())
        connection.close()
for port in (3001, 3002):
    threading.Thread(target=serve, args=(port,), daemon=True).start()
print("listening", flush=True)
threading.Event().wait()
"""

CLIENT = """
import os, socket, sys
cgroup, user, host, port, mark = sys.argv[1], sys.argv[2], sys.argv[3], int(sys.argv[4]), int(sys.argv[5], 0)
import pwd
with open(f"/sys/fs/cgroup/{cgroup}/cgroup.procs", "w") as procs:
    procs.write(str(os.getpid()))
entry = pwd.getpwnam(user)
# The socket is the user's (nft's skuid is the uid that made it), so it is made as the user; then
# root again only for the mark the guest's policy would give it, then the user for good.
os.setegid(entry.pw_gid)
os.seteuid(entry.pw_uid)
connection = socket.socket()
os.seteuid(0)
os.setegid(0)
if mark:
    connection.setsockopt(socket.SOL_SOCKET, socket.SO_MARK, mark)
os.setgid(entry.pw_gid)
os.setuid(entry.pw_uid)
connection.settimeout(3)
try:
    connection.connect((host, port))
    print(connection.recv(200).decode() or "closed")
except OSError as error:
    print(f"refused: {error}")
"""


def ask(cgroup, user, host, port, mark=0):
    result = run(
        "python3", "-I", "-c", CLIENT, cgroup, user, host, str(port), hex(mark),
        namespace=GUEST, capture_output=True,
    )
    answer = result.stdout.strip()
    print(f"     {cgroup} as {user} to {host}:{port} (mark {mark:#x}): {answer}")
    return answer


MOVE = """
import os, pwd, sys
entry = pwd.getpwnam(sys.argv[2])
os.setgid(entry.pw_gid)
os.setuid(entry.pw_uid)
try:
    with open(f"/sys/fs/cgroup/{sys.argv[1]}/cgroup.procs", "w") as procs:
        procs.write(str(os.getpid()))
    print("moved")
except OSError as error:
    print(f"refused: {error}")
"""


def move_into(cgroup, user):
    """Whether `user` can move itself into `cgroup` (only root can: cgroup.procs is root's)."""
    result = run("python3", "-I", "-c", MOVE, cgroup, user, capture_output=True)
    answer = result.stdout.strip()
    print(f"     {user} moving itself into {cgroup}: {answer}")
    return answer


# A hand-made TCP SYN on the carrier's card through a packet socket (CAP_NET_RAW), which netfilter's
# output hooks never see: an observation of what the rules can't stop, not a check they pass.
PACKET_SYN = """
import os, socket, struct, sys
cgroup, destination_mac = sys.argv[1], bytes.fromhex(sys.argv[2].replace(":", ""))
with open(f"/sys/fs/cgroup/{cgroup}/cgroup.procs", "w") as procs:
    procs.write(str(os.getpid()))
def checksum(data):
    if len(data) % 2:
        data += b"\\0"
    total = sum(struct.unpack(f"!{len(data) // 2}H", data))
    total = (total >> 16) + (total & 0xFFFF)
    total += total >> 16
    return ~total & 0xFFFF
source, destination = socket.inet_aton("192.0.2.15"), socket.inet_aton("198.51.100.254")
tcp = struct.pack("!HHIIBBHHH", 40123, 3001, 1, 0, 5 << 4, 0x02, 64240, 0, 0)
pseudo = source + destination + struct.pack("!BBH", 0, 6, len(tcp))
tcp = tcp[:16] + struct.pack("!H", checksum(pseudo + tcp)) + tcp[18:]
ip = struct.pack("!BBHHHBBH4s4s", 0x45, 0, 20 + len(tcp), 1, 0, 64, 6, 0, source, destination)
ip = ip[:10] + struct.pack("!H", checksum(ip)) + ip[12:]
packet = socket.socket(socket.AF_PACKET, socket.SOCK_RAW)
packet.bind(("openbot-egress", 0))
own_mac = packet.getsockname()[4]
packet.send(destination_mac + own_mac + b"\\x08\\x00" + ip + tcp)
print("sent")
"""


def carrier_syns():
    """The carrier side's count of TCP segments it sent (a SYN-ACK to a SYN it took is one)."""
    text = run("cat", "/proc/net/snmp", namespace=CARRIER, capture_output=True).stdout
    tcp = [line.split() for line in text.splitlines() if line.startswith("Tcp:")]
    return int(tcp[1][tcp[0].index("OutSegs")])


def packet_socket_observation():
    link = run("ip", "-o", "link", "show", "carrier0", namespace=CARRIER, capture_output=True).stdout
    mac = link.split("link/ether ")[1].split()[0]
    before = carrier_syns()
    sent = run("python3", "-I", "-c", PACKET_SYN, COMPUTER_SLICE, mac, namespace=GUEST, capture_output=True)
    time.sleep(1)
    after = carrier_syns()
    print(f"     the Bot's shell (root, CAP_NET_RAW) sending a SYN to the alias's 3001 on a packet socket: "
          f"{sent.stdout.strip() or sent.stderr.strip()}; the carrier side sent {after - before} TCP segment(s) back")


def dnat_packets():
    """What the carried DNAT's counter says it led."""
    listed = json.loads(in_guest(
        ["nft", "-j", "list", "chain", "inet", "openbot_engine_carried", "carried_dnat"],
        capture_output=True, text=True, check=True,
    ).stdout)
    counts = [
        expr["counter"]["packets"]
        for item in listed["nftables"] if "rule" in item
        for expr in item["rule"]["expr"] if "counter" in expr
    ]
    return sum(counts) if counts else -1


def load(carried, mutant=None):
    in_guest(["nft", "-f", "-"], input=engine.RULESET, text=True, check=True)
    in_guest(["nft", "delete", "table", "inet", "openbot_engine_carried"], stderr=subprocess.DEVNULL)
    if not carried:
        return
    if mutant:
        old, new = MUTANTS[mutant]
        if old not in engine.CARRIED_RULESET:
            print(f"mutant {mutant} does not apply")
            raise SystemExit(2)
        engine.CARRIED_RULESET = engine.CARRIED_RULESET.replace(old, new)
    real = engine.subprocess.run
    engine.subprocess.run = lambda command, **options: real(["nsenter", f"--net=/run/netns/{GUEST}"] + list(command), **options)
    try:
        engine.load_carried_rules()
    finally:
        engine.subprocess.run = real


def checks():
    engine_user = "openbot-engine"
    seen = {
        "the engine reaches the alias's 3001 by 10.0.2.100:3001":
            ask(ENGINE_SLICE, engine_user, "10.0.2.100", 3001).startswith("carrier:3001 from 192.0.2.15"),
        "the engine is refused 10.0.2.100:3002":
            ask(ENGINE_SLICE, engine_user, "10.0.2.100", 3002).startswith("refused"),
        "the engine is refused the alias's 3001 directly":
            ask(ENGINE_SLICE, engine_user, "198.51.100.254", 3001).startswith("refused"),
        "the engine is refused another alias port":
            ask(ENGINE_SLICE, engine_user, "198.51.100.254", 3002).startswith("refused"),
        "the Bot's shell is refused the alias's 3001":
            ask(COMPUTER_SLICE, SHELL_USER, "198.51.100.254", 3001, mark=0x4F42).startswith("refused"),
        "the Bot's shell is refused 10.0.2.100:3001":
            ask(COMPUTER_SLICE, SHELL_USER, "10.0.2.100", 3001, mark=0x4F42).startswith("refused"),
        "root in another unit is refused the alias's 3001":
            ask(OTHER_SLICE, "root", "198.51.100.254", 3001, mark=0x4F42).startswith("refused"),
        "root in another unit is refused 10.0.2.100:3001":
            ask(OTHER_SLICE, "root", "10.0.2.100", 3001).startswith("refused"),
        "the engine's user outside its slice is refused 10.0.2.100:3001":
            ask(OTHER_SLICE, engine_user, "10.0.2.100", 3001).startswith("refused"),
        "the Bot's shell still reaches another alias port (the control)":
            ask(COMPUTER_SLICE, SHELL_USER, "198.51.100.254", 3002, mark=0x4F42).startswith("carrier:3002"),
        "the Bot's shell's user can't move itself into the engine's slice":
            move_into(ENGINE_SLICE, SHELL_USER).startswith("refused"),
        "the engine's own user can't move itself into the engine's slice":
            move_into(ENGINE_SLICE, engine_user).startswith("refused"),
    }
    return seen


def main(argv):
    mutant = None
    for argument in argv[1:]:
        if argument.startswith("--mutant="):
            mutant = argument.split("=", 1)[1]
    if os.geteuid() != 0:
        print("engine-carried-test.py needs root (namespaces, nft, cgroups)")
        return 2
    try:
        set_up()
    except (OSError, subprocess.CalledProcessError) as error:
        print(f"SETUP FAILED: {error}")
        tear_down()
        return 2
    carrier = subprocess.Popen(
        ["nsenter", f"--net=/run/netns/{CARRIER}", "python3", "-I", "-c", CARRIER_SIDE],
        stdout=subprocess.PIPE, text=True,
    )
    try:
        assert carrier.stdout.readline().strip() == "listening"
        failed = 0
        # The Mac's firewall alone: the engine's 10.0.2.100:3001 goes nowhere on this host.
        load(carried=False)
        red = ask(ENGINE_SLICE, "openbot-engine", "10.0.2.100", 3001)
        print(f"without the carried rules, the engine's 10.0.2.100:3001: {red}")
        if not red.startswith("refused"):
            failed += 1
        load(carried=True, mutant=mutant)
        load(carried=True)
        listed = json.loads(in_guest(
            ["nft", "-j", "list", "chain", "inet", "openbot_vnext_uplink", "guest_output"],
            capture_output=True, text=True, check=True,
        ).stdout)
        jumps = sum(
            1 for item in listed["nftables"]
            if "rule" in item and any("jump" in expr for expr in item["rule"]["expr"])
        )
        print(f"{'ok  ' if jumps == 1 else 'FAIL'} loading twice keeps one jump ({jumps})")
        failed += jumps != 1
        for name, passed in checks().items():
            print(f"{'ok  ' if passed else 'FAIL'} {name}")
            failed += not passed
        # The checks open one connection of the engine's to 10.0.2.100:3001, and three of others'
        # (the shell, root in another unit, the engine's user outside its slice). A connection takes
        # the nat hook once, so the DNAT counts one: the engine's.
        led = dnat_packets()
        print(f"{'ok  ' if led == 1 else 'FAIL'} the DNAT led the engine's connection alone ({led})")
        failed += led != 1
        packet_socket_observation()
        print("FAILED" if failed else "PASSED")
        return 1 if failed else 0
    finally:
        carrier.kill()
        tear_down()


if __name__ == "__main__":
    sys.exit(main(sys.argv))
