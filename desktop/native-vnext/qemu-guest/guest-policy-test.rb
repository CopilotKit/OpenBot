#!/usr/bin/env ruby
# What a Bot's shell reaches from the native guest, on a real Linux kernel: the compiled
# guest-policy.bpf.c attached to a stand-in of the Computer's unit cgroup
# (openbotvnext.slice/openbot-managed-computer.service), the real uplink.nft loaded, a carrier
# stand-in behind an `openbot-egress` veth that answers on a public-looking address, its host relay
# and its gateway, and a stand-in of QEMU's user-mode network. Root only, on a throwaway Linux host
# (it adds cgroups, network namespaces, a policy rule and nft tables, and removes them when it ends).
#
#   sudo ruby guest-policy-test.rb [GUEST_POLICY_SOURCE [UPLINK_NFT]]
#
# OPENBOT_BPF_CLANG names clang 23.1.7, as for build.rb. OPENBOT_BPF_OBJECT names a compiled policy
# to load instead, such as a guest image's own guest-policy.bpf.o (release-guest-test.rb). Checks:
#   - the stock Computer (the process that binds 4100) reaches the internet through the uplink;
#   - a Bot's shell in the Computer's unit (its user, and a second root process) does too, over TCP
#     and UDP with the answer and by ping, and reaches host services at host.docker.internal;
#   - the shell is refused, by the policy itself: QEMU's user-mode network (10.0.2.2, 10.0.2.100)
#     by TCP and UDP, and by TCP and UDP the carrier's gateway but for DNS, ports 3001 and 17648 at
#     host.docker.internal, the engine's and other services' loopback ports (at 0.0.0.0 too), and
#     IPv6;
#   - a dual-stack socket's IPv4-mapped addresses (::ffff:a.b.c.d) get exactly the IPv4 answers;
#   - the uplink lets in only the answers to what the unit sent: nothing unasked, and nothing for
#     another unit sending from the same port;
#   - a name looked up through the guest's resolver (TCP DNS at 192.0.2.1) is reached;
#   - a process outside the Computer's slice is not taken onto the uplink, even when it marks its
#     own socket (the firewall's slice check), and without a mark it is not routed there at all.
require "fileutils"
require "socket"
require "timeout"

abort "Run as root." unless Process.uid.zero?
SOURCE = File.expand_path(ARGV[0] || File.join(__dir__, "guest-policy.bpf.c"))
CLANG = ENV.fetch("OPENBOT_BPF_CLANG", "clang")
NFT = File.expand_path(ARGV[1] || File.join(__dir__, "uplink.nft"))
CGROUP_ROOT = "/sys/fs/cgroup"
SLICE = File.join(CGROUP_ROOT, "openbotvnext.slice")
UNIT = File.join(SLICE, "openbot-managed-computer.service")
OUTSIDE = File.join(CGROUP_ROOT, "openbot-policy-test-outside")
PINS = "/sys/fs/bpf/openbot-policy-test"
NETNS = "openbot-policy-carrier"
USERNET = "openbot-policy-usernet"
INTERNET = "203.0.113.10"
PORT = 8080
# The carrier's host relay (host.docker.internal) and its gateway, and QEMU's user-mode network:
# its host loopback (10.0.2.2) and its forwards (10.0.2.100: the Recorder's and the engine's relays).
HOST_ALIAS = "198.51.100.254"
GATEWAY = "192.0.2.1"
USER_MODE = %w[10.0.2.2 10.0.2.100].freeze
# Ports each of those answers on here: SSH, DNS, HTTP, the server, the Computer, the Recorder's
# relay and an app port. Each address is refused whatever the port; these sample it.
PORTS = [22, 53, 80, 3001, 4100, 17648, 34783].freeze
# The engine's and the other guest services' loopback ports, held by processes outside the unit.
SERVICES = [3001, 4202, 5432].freeze
# The shell's user.
SHELL_UID = 65534
MARK = 0x4f42
HOOKS = {
    "bind4" => "bind4", "bind6" => "bind6", "post_bind4" => "postbind4", "post_bind6" => "postbind6",
    "sock_release" => "sockrelease", "connect4" => "connect4", "connect6" => "connect6",
    "sendmsg4" => "sendmsg4", "sendmsg6" => "sendmsg6"
}.freeze

def run(*command, allow: false)
    ok = system(*command, out: File::NULL, err: File::NULL)
    abort "failed: #{command.join(' ')}" unless ok || allow
    ok
end

# The host's own IPv4 default routes in the main table, taken away while the test runs (the guest's
# main table has none) and put back when it ends.
$default_routes = []

def cleanup
    $default_routes.each { |route| run("ip", "-4", "route", "add", *route.split, allow: true) }
    $default_routes = []
    HOOKS.each { |hook, program| run("bpftool", "cgroup", "detach", UNIT, hook, "pinned", "#{PINS}/programs/#{program}", allow: true) }
    FileUtils.rm_rf(PINS)
    run("nft", "delete", "table", "inet", "openbot_vnext_uplink", allow: true)
    run("ip", "rule", "del", "fwmark", MARK.to_s, "lookup", "121", allow: true)
    run("ip", "rule", "del", "priority", "32800", allow: true)
    run("ip", "rule", "del", "priority", "32801", allow: true)
    run("ip", "route", "flush", "table", "121", allow: true)
    run("ip", "route", "del", "#{INTERNET}/32", allow: true)
    run("ip", "link", "del", "openbot-egress", allow: true)
    run("ip", "link", "del", "usernet0", allow: true)
    run("ip", "netns", "del", NETNS, allow: true)
    run("ip", "netns", "del", USERNET, allow: true)
    [UNIT, SLICE, OUTSIDE].each { |dir| Dir.rmdir(dir) if File.directory?(dir) rescue nil }
end

# Runs the block in a child process that has joined `cgroup` (as `uid`, when given); returns what
# it returned.
def in_cgroup(cgroup, uid: nil)
    reader, writer = IO.pipe
    pid = fork do
        reader.close
        File.write(File.join(cgroup, "cgroup.procs"), Process.pid.to_s)
        if uid
            Process::Sys.setgid(uid)
            Process::Sys.setuid(uid)
        end
        writer.write(Marshal.dump(yield))
        writer.close
        exit!(0)
    end
    writer.close
    result = Marshal.load(reader.read)
    Process.wait(pid)
    result
end

# One TCP connection to host:port, three seconds at most: :connected (with what the far end said),
# or the error that stopped it.
def attempt(host, port, mark: nil)
    socket = Socket.new(:INET, :STREAM)
    socket.setsockopt(Socket::SOL_SOCKET, Socket::SO_MARK, mark) if mark
    Timeout.timeout(3) { socket.connect(Socket.sockaddr_in(port, host)) }
    said = Timeout.timeout(3) { socket.read(2) }
    [:connected, said]
rescue Timeout::Error
    [:timed_out]
rescue SystemCallError => error
    [error.class.name.split("::").last]
ensure
    socket&.close
end

# One UDP datagram to host:port and three seconds for the answer: :answered, :no_answer, or the
# error that stopped the send.
def attempt_udp(host, port, from_port: nil)
    socket = Socket.new(host.include?(":") ? :INET6 : :INET, :DGRAM)
    socket.bind(Socket.sockaddr_in(from_port, "0.0.0.0")) if from_port
    socket.send("hi", 0, Socket.sockaddr_in(port, host))
    IO.select([socket], nil, nil, 3) ? [:answered] : [:no_answer]
rescue SystemCallError => error
    [error.class.name.split("::").last]
ensure
    socket&.close
end

# The uplink lets in the answers to what the unit sent, and nothing else. A socket on
# `listen_port` has sent nothing; one on `reply_port` asks the internet's UDP echo and is answered.
# Meanwhile the "internet" sends to both, unasked, from another port (unsolicited_sender). Gives
# what the asking socket got, and every datagram either received besides.
def unsolicited(listen_port, reply_port)
    listener = UDPSocket.new
    listener.bind("0.0.0.0", listen_port)
    asker = UDPSocket.new
    asker.bind("0.0.0.0", reply_port)
    asker.send("hi", 0, INTERNET, 5353)
    asked = IO.select([asker], nil, nil, 1.5) ? (asker.recvfrom(64) && :answered) : :no_answer
    unasked = []
    deadline = Time.now + 4
    while (left = deadline - Time.now) > 0
        ready = IO.select([listener, asker], nil, nil, left) or break
        ready[0].each do |socket|
            _, from = socket.recvfrom(64)
            unasked << "#{from[3]}:#{from[1]} to #{socket == listener ? listen_port : reply_port}"
        end
    end
    [asked, unasked]
rescue SystemCallError => error
    [error.class.name.split("::").last, []]
ensure
    listener&.close
    asker&.close
end

# From the carrier's side, two seconds on: the "internet" and the carrier itself send, unasked,
# to the guest's uplink address on each port given.
def unsolicited_sender(*ports)
    script = "sleep 2; ss = ['#{INTERNET}', '#{GATEWAY}'].map { |a| s = UDPSocket.new; s.bind(a, 9999); s }; " \
        "3.times { ss.each { |s| ARGV.each { |p| s.send('xx', 0, '192.0.2.15', Integer(p)) } }; sleep 0.3 }"
    spawn("ip", "netns", "exec", NETNS, RbConfig.ruby, "-rsocket", "-e", script, *ports.map(&:to_s))
end

# One ping to `host`, three seconds at most: true when it is answered.
def pinged(host)
    system("ping", "-c", "1", "-W", "3", host, out: File::NULL, err: File::NULL)
end

def uplink_sent
    Integer(File.read("/sys/class/net/openbot-egress/statistics/tx_packets"))
end

# One TCP connection, three seconds at most, without waiting for the far end to say anything. An
# IPv6 or IPv4-mapped address (::ffff:a.b.c.d) is opened from a dual-stack IPv6 socket.
def attempt6(host, port)
    socket = Socket.new(host.include?(":") ? :INET6 : :INET, :STREAM)
    Timeout.timeout(3) { socket.connect(Socket.sockaddr_in(port, host)) }
    [:connected]
rescue Timeout::Error
    [:timed_out]
rescue SystemCallError => error
    [error.class.name.split("::").last]
ensure
    socket&.close
end

# The guest's resolver, as build.rb bind-mounts it over /etc/resolv.conf for the Computer.
RESOLV = "/tmp/openbot-policy-test-resolv.conf"
File.write(RESOLV, "nameserver #{GATEWAY}\noptions use-vc timeout:2 attempts:1\n")

# In a mount namespace of its own with the guest's resolv.conf, as `uid` when given: the libc
# resolver (as getent) looks a name up, and a dual-stack IPv6 socket connects to the answer
# (::ffff:a.b.c.d), as Node or Java would. Prints "<address> <what the far end said>".
def resolve_and_connect(uid)
    lookup = "ip = Addrinfo.getaddrinfo('example.test', #{PORT}, :INET, :STREAM)[0].ip_address; " \
        "s = Socket.new(:INET6, :STREAM); s.connect(Socket.sockaddr_in(#{PORT}, '::ffff:' + ip)); " \
        "print ip, ' ', s.read(2)"
    as = uid ? ["setpriv", "--reuid=#{uid}", "--regid=#{uid}", "--clear-groups"] : []
    command = ["unshare", "--mount", "--", "sh", "-c", 'mount --bind "$0" /etc/resolv.conf && exec "$@"',
        RESOLV, "timeout", "10", *as, RbConfig.ruby, "-rsocket", "-e", lookup]
    out = IO.popen(command, err: [:child, :out], &:read)
    out.strip
end

cleanup
at_exit { cleanup }
failures = []
check = lambda do |name, got, want|
    pass = want === got.first
    failures << name unless pass
    puts "#{pass ? 'PASS' : 'FAIL'} #{name}: #{got.inspect}"
end

# The policy, compiled as build.rb compiles it, pinned and attached to the Computer's unit.
object = ENV["OPENBOT_BPF_OBJECT"].to_s
if object.empty?
    object = "/tmp/openbot-policy-test.bpf.o"
    run(CLANG, "--target=bpfel", "-mcpu=v3", "-O2", "-g", "-Wall", "-Wextra", "-Werror",
        "-Wno-unused-parameter", "-c", SOURCE, "-o", object)
end
FileUtils.mkdir_p([UNIT, OUTSIDE, "#{PINS}/maps"])
run("bpftool", "prog", "loadall", object, "#{PINS}/programs", "pinmaps", "#{PINS}/maps")
HOOKS.each { |hook, program| run("bpftool", "cgroup", "attach", UNIT, hook, "pinned", "#{PINS}/programs/#{program}") }

# The uplink as the guest has it: the real firewall, table 121 for the mark, and a carrier
# stand-in at 192.0.2.1 that routes the "internet" address and answers on it.
run("ip", "netns", "add", NETNS)
run("ip", "link", "add", "openbot-egress", "type", "veth", "peer", "name", "carrier0")
run("ip", "link", "set", "carrier0", "netns", NETNS)
# As uplink.service has it: no prefix route in main, so only table 121 reaches 192.0.2.0/24.
run("ip", "addr", "add", "192.0.2.15/24", "dev", "openbot-egress", "noprefixroute")
run("ip", "link", "set", "openbot-egress", "up")
run("ip", "route", "add", "192.0.2.0/24", "dev", "openbot-egress", "table", "121")
# Replies come back on the uplink, which only table 121 routes; strict source checks would drop them.
%w[all default openbot-egress].each { |dev| run("sysctl", "-qw", "net.ipv4.conf.#{dev}.rp_filter=0") }
run("ip", "netns", "exec", NETNS, "ip", "addr", "add", "192.0.2.1/24", "dev", "carrier0")
run("ip", "netns", "exec", NETNS, "ip", "addr", "add", "#{INTERNET}/32", "dev", "lo")
run("ip", "netns", "exec", NETNS, "ip", "link", "set", "carrier0", "up")
run("ip", "netns", "exec", NETNS, "ip", "link", "set", "lo", "up")
run("ip", "route", "add", "default", "via", "192.0.2.1", "dev", "openbot-egress", "table", "121")
run("ip", "rule", "add", "fwmark", MARK.to_s, "lookup", "121")
# The uplink unit's rules for UDP and ICMP, after the main table, which has no default route.
run("ip", "rule", "add", "priority", "32800", "ipproto", "udp", "lookup", "121")
run("ip", "rule", "add", "priority", "32801", "ipproto", "icmp", "lookup", "121")
run("ip", "netns", "exec", NETNS, "ip", "addr", "add", "#{HOST_ALIAS}/32", "dev", "lo")
# QEMU's user-mode network as the guest's first NIC has it, answering on 10.0.2.2 and 10.0.2.100.
run("ip", "netns", "add", USERNET)
run("ip", "link", "add", "usernet0", "type", "veth", "peer", "name", "slirp0")
run("ip", "link", "set", "slirp0", "netns", USERNET)
run("ip", "addr", "add", "10.0.2.15/24", "dev", "usernet0")
run("ip", "link", "set", "usernet0", "up")
run("ip", "netns", "exec", USERNET, "ip", "addr", "add", "10.0.2.2/24", "dev", "slirp0")
run("ip", "netns", "exec", USERNET, "ip", "addr", "add", "10.0.2.100/24", "dev", "slirp0")
run("ip", "netns", "exec", USERNET, "ip", "link", "set", "slirp0", "up")
# As in the guest, the main table has no default route (QEMU's restrict=on user network gives none):
# off the uplink the "internet" address has no route at all, so a Bot's UDP and ping reach it only
# by rules 32800 and 32801. The host's own default routes come back when the test ends.
$default_routes = IO.popen(["ip", "-4", "route", "show", "default", "table", "main"], &:read).lines.map(&:strip).reject(&:empty?)
$default_routes.each { |route| run("ip", "-4", "route", "del", *route.split) }
abort "the main table still has a default route" unless IO.popen(["ip", "-4", "route", "show", "default", "table", "main"], &:read).strip.empty?
run("nft", "-f", NFT)
answer_on = "ps = ARGV.map { |p| TCPServer.new('0.0.0.0', Integer(p)) }; " \
    "loop { IO.select(ps)[0].each { |s| c = s.accept; c.write('ok'); c.close } }"
# Bound to the address it answers for, so the answer comes from where the question went, as on
# the internet (the guest's firewall lets in only the reply to what it sent).
echo_udp = "s = UDPSocket.new; s.bind(ARGV[1] || '0.0.0.0', Integer(ARGV[0])); " \
    "loop { m, a = s.recvfrom(64); s.send(m, 0, a[3], a[1]) }"
# The carrier's DNS over TCP at 192.0.2.1:53, as the guest's resolver uses it (use-vc): every A
# question is answered with the "internet" address, anything else with no answer.
dns_tcp = "s = TCPServer.new('#{GATEWAY}', 53); loop { c = s.accept; begin; " \
    "q = c.read(c.read(2).unpack1('n')); question = q[12..]; a = question[-4, 2].unpack1('n') == 1; " \
    "r = q[0, 2] + [0x8180, 1, a ? 1 : 0, 0, 0].pack('n5') + question + " \
    "(a ? [0xc00c, 1, 1, 60, 4].pack('nnnNn') + [#{INTERNET.split('.').join(', ')}].pack('C4') : ''); " \
    "c.write([r.bytesize].pack('n') + r); rescue StandardError; end; c.close }"
answerers = [
    spawn("ip", "netns", "exec", NETNS, RbConfig.ruby, "-rsocket", "-e", answer_on, *(PORTS - [53] + [PORT]).uniq.map(&:to_s)),
    spawn("ip", "netns", "exec", NETNS, RbConfig.ruby, "-rsocket", "-e", dns_tcp),
    spawn("ip", "netns", "exec", USERNET, RbConfig.ruby, "-rsocket", "-e", answer_on, *PORTS.map(&:to_s)),
    # A Bot's UDP is answered, on the internet and (were it sent) on the user-mode network.
    spawn("ip", "netns", "exec", NETNS, RbConfig.ruby, "-rsocket", "-e", echo_udp, "5353", INTERNET),
    spawn("ip", "netns", "exec", USERNET, RbConfig.ruby, "-rsocket", "-e", echo_udp, "5353"),
]
# The engine and the other guest services: loopback listeners outside the Computer's unit.
services = SERVICES.map { |port| TCPServer.new("127.0.0.1", port) }
sleep 1

# The stock Computer: the process that binds 4100 is the owner. It stays up, listening, while the
# others connect, and answers each question put to it on a pipe.
ask_reader, ask_writer = IO.pipe
answer_reader, answer_writer = IO.pipe
owner = fork do
    ask_writer.close
    answer_reader.close
    File.write(File.join(UNIT, "cgroup.procs"), Process.pid.to_s)
    listener = TCPServer.new("127.0.0.1", 4100)
    answer_writer.puts "listening"
    while (line = ask_reader.gets)
        host, port = line.split
        answer_writer.puts Marshal.dump(attempt(host, Integer(port))).unpack1("H*")
    end
    listener.close
    exit!(0)
end
ask_reader.close
answer_writer.close
abort "the owner did not start" unless answer_reader.gets&.strip == "listening"
owner_attempt = lambda do |host, port|
    ask_writer.puts "#{host} #{port}"
    Marshal.load([answer_reader.gets.strip].pack("H*"))
end

check.call("the stock Computer reaches the internet through the uplink", owner_attempt.call(INTERNET, PORT), :connected)
check.call("a Bot's shell in the Computer's unit reaches the internet through the uplink",
    in_cgroup(UNIT) { attempt(INTERNET, PORT) }, :connected)
check.call("the shell's user in the Computer's unit reaches the internet through the uplink",
    in_cgroup(UNIT, uid: SHELL_UID) { attempt(INTERNET, PORT) }, :connected)
check.call("the stock Computer still reaches the carrier's host relay", owner_attempt.call(HOST_ALIAS, 80), :connected)
# On Windows the stock Computer relays its Recorder port through the carrier's alias, which adds the
# per-start token (native_recorder.rs seed_relay): its way, and never a Bot's shell's.
check.call("the stock Computer reaches the Recorder's relay at the carrier's alias",
    owner_attempt.call(HOST_ALIAS, 17648), :connected)
# What a Bot's shell may never open, refused by the policy itself (EPERM) and not left to the
# carrier: as the shell's user, and as another process of the unit.
denied = USER_MODE.product(PORTS) + [[HOST_ALIAS, 3001], [HOST_ALIAS, 17648]] +
    [GATEWAY].product(PORTS - [53]) + ["127.0.0.1"].product(SERVICES)
# The person's own services are at host.docker.internal, the
# carrier's host relay, which answers on this stand-in (the carrier itself refuses OpenBot's own
# listeners there: qemu-egress host_alias_test.go).
# The stand-in answers no TCP on 53 there, as the carrier refuses it.
host_services = PORTS - [3001, 53, 17648]
# Linux takes 0.0.0.0 (and ::ffff:0.0.0.0) as this machine, so the loopback rules hold there too.
loopback_ports = [4100] + SERVICES
{ "the shell's user" => SHELL_UID, "a second process in the unit" => nil }.each do |who, uid|
    listen_port, reply_port = uid ? [7701, 7702] : [7801, 7802]
    sender = unsolicited_sender(listen_port, reply_port)
    got = in_cgroup(UNIT, uid: uid) do
        {
            unsolicited: unsolicited(listen_port, reply_port),
            udp_refused: [[HOST_ALIAS, 3001], [GATEWAY, 22]].map { |host, port| [host, port, attempt_udp(host, port).first] },
            ping: pinged(INTERNET),
            ping_refused: %w[10.0.2.2 10.0.2.100 192.0.2.1].map { |host| [host, pinged(host)] },
            tcp: denied.map { |host, port| [host, port, attempt(host, port).first] },
            host: host_services.map { |port| [port, attempt(HOST_ALIAS, port).first] },
            dns: attempt6(GATEWAY, 53),
            mapped_ok: [[INTERNET, PORT], [HOST_ALIAS, 80]].map { |host, port| ["::ffff:#{host}", port, attempt6("::ffff:#{host}", port).first] },
            mapped_udp: attempt_udp("::ffff:#{INTERNET}", 5353),
            mapped_refused: (USER_MODE.map { |host| [host, 80] } + [[HOST_ALIAS, 3001], ["127.0.0.1", 4202]])
                .map { |host, port| ["::ffff:#{host}", port, attempt6("::ffff:#{host}", port).first] },
            mapped_udp_refused: USER_MODE.map { |host| ["::ffff:#{host}", attempt_udp("::ffff:#{host}", 5353).first] },
            plain_engine: attempt6("127.0.0.1", 4202),
            any_address: loopback_ports.map do |port|
                [port, attempt6("127.0.0.1", port).first, attempt6("0.0.0.0", port).first, attempt6("::ffff:0.0.0.0", port).first]
            end,
            udp: attempt_udp(INTERNET, 5353),
            udp_user_mode: USER_MODE.map { |host| [host, attempt_udp(host, 5353).first] },
            tcp6: attempt6("2001:db8:1::1", 80),
            udp6: attempt_udp("2001:db8:5::1", 5353),
        }
    end
    got[:tcp].each { |host, port, result| check.call("#{who} is refused #{host}:#{port}", [result], "EPERM") }
    got[:host].each { |port, result| check.call("#{who} reaches a host service at #{HOST_ALIAS}:#{port}", [result], :connected) }
    check.call("#{who} reaches the carrier's DNS over TCP", got[:dns], :connected)
    got[:mapped_ok].each { |host, port, result| check.call("#{who} reaches [#{host}]:#{port} from a dual-stack socket", [result], :connected) }
    check.call("#{who} gets the answer to its UDP from a dual-stack socket", got[:mapped_udp], :answered)
    got[:mapped_refused].each { |host, port, result| check.call("#{who} is refused [#{host}]:#{port} from a dual-stack socket", [result], "EPERM") }
    got[:mapped_udp_refused].each { |host, result| check.call("#{who} may not send UDP to #{host}", [result], "EPERM") }
    check.call("#{who} gets the same answer at ::ffff:127.0.0.1:4202 as at 127.0.0.1:4202",
        [got[:mapped_refused].last[2] == got[:plain_engine].first], true)
    got[:any_address].each do |port, loopback, any, mapped_any|
        check.call("#{who} gets the same answer at 0.0.0.0:#{port} and [::ffff:0.0.0.0]:#{port} as at 127.0.0.1:#{port}",
            [[any, mapped_any] == [loopback, loopback]], true)
        next if port == 4100
        check.call("#{who} is refused 0.0.0.0:#{port} and [::ffff:0.0.0.0]:#{port}", [[any, mapped_any].uniq], ["EPERM"])
    end
    check.call("#{who} looks a name up through the guest's resolver (TCP to #{GATEWAY}) and connects to it, dual-stack",
        [in_cgroup(UNIT) { resolve_and_connect(uid) }], "#{INTERNET} ok")
    check.call("#{who} gets the answer to its UDP on the internet", got[:udp], :answered)
    got[:udp_user_mode].each { |host, result| check.call("#{who} may not send UDP to #{host}", [result], "EPERM") }
    check.call("#{who} gets no TCP over IPv6", got[:tcp6], "EPERM")
    check.call("#{who} gets no UDP over IPv6", got[:udp6], "EPERM")
    Process.wait(sender)
    check.call("#{who} gets the answer to its UDP from its own port", [got[:unsolicited][0]], :answered)
    check.call("#{who} gets no datagram it did not ask for, on a port it listens on or the one it asked from",
        [got[:unsolicited][1]], [])
    got[:udp_refused].each { |host, port, result| check.call("#{who} may not send UDP to #{host}:#{port}", [result], "EPERM") }
    check.call("#{who} gets the answer to its ping on the internet", [got[:ping]], true)
    got[:ping_refused].each { |host, result| check.call("#{who} gets no answer to a ping to #{host}", [result], false) }
    # The reply's way stays the asker's: another unit sending from the same port to the same
    # address, while the connection is still remembered, is neither taken onto the uplink nor
    # answered through it; its own way (the user-mode network, as the Recorder's relay) still works.
    before = uplink_sent
    outside = in_cgroup(OUTSIDE) do
        [attempt_udp(INTERNET, 5353, from_port: reply_port).first, attempt_udp("10.0.2.100", 5353, from_port: reply_port).first]
    end
    # Rule 32800 routes it to the uplink, where the firewall drops it (EPERM): it is not the slice's.
    check.call("a process outside the slice sending from #{who}'s port is not answered through the uplink", [outside[0]],
        ->(got) { got == :no_answer || got == "EPERM" })
    check.call("a process outside the slice sending from #{who}'s port sends nothing on the uplink", [uplink_sent - before], 0)
    check.call("a process outside the slice sending from #{who}'s port still reaches the user-mode network", [outside[1]], :answered)
end
check.call("a process outside the Computer's slice is not routed to the uplink",
    in_cgroup(OUTSIDE) { attempt(INTERNET, PORT) }, ->(got) { got != :connected })
# The firewall's drop on output is EPERM at once, or a SYN that never leaves.
check.call("a process outside the Computer's slice that marks its own socket is dropped by the firewall",
    in_cgroup(OUTSIDE) { attempt(INTERNET, PORT, mark: MARK) }, ->(got) { got == :timed_out || got == "EPERM" })

ask_writer.close
Process.wait(owner)
services.each(&:close)
answerers.each do |pid|
    Process.kill("TERM", pid)
    Process.wait(pid)
end
puts failures.empty? ? "GREEN: every check passed" : "RED: #{failures.size} failed"
exit(failures.empty? ? 0 : 1)
