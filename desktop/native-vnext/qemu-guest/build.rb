#!/usr/bin/env ruby
# Build the guest-only assets for the native Self-Contained Computer.
require "digest"
require "fileutils"
require "json"
require "open3"
require "tmpdir"

# Stock Computer executable and static guest target for each Linux guest architecture.
ARCHITECTURES = {
    "arm64" => { stock: "4014cc4a870faa9324286dab868fc28f35ef752a7bd45edfd8e31d72d740d79c", target: "aarch64-linux-gnu" },
    "amd64" => { stock: "65de68d412740895faa6429df35fa02884ff026b2ca8acb25810a10c1e197b0c", target: "x86_64-linux-gnu" }
}.freeze
LLVM_VERSION = "23.1.7"
GUEST_ROOT = "/opt/openbot-managed-stock"
ASSET_DIR = "/usr/lib/openbot-vnext-qemu"
SERVICE = "openbot-managed-computer.service"
CGROUP = "/sys/fs/cgroup/openbotvnext.slice/#{SERVICE}"
HOST_SHARE_SERVICE = "openbot-vnext-host-share.service"
HOST_SHARE_FEATURE = "openbot-vnext.host-share"
# The engine units with an [Install] section; engine-prepare and engine-settle start through them.
ENGINE_UNITS = %w[openbot-engine-rules.service openbot-engine.service].freeze
ENGINE_TMPFILES = "/usr/lib/tmpfiles.d/openbot-engine.conf"
# The roots a unit runs in that another unit fills at run time (engine.service's RootDirectory=).
ENGINE_RUNTIME_ROOTS = {
    "openbot-engine.service" => { "root" => "/run/openbot-engine/root", "preparedBy" => "openbot-engine-prepare.service" }
}.freeze
BPFT = "/usr/sbin/bpftool"
PINS = '/sys/fs/bpf/openbot-vnext/${INVOCATION_ID}'
HOOKS = {
    "bind4" => "bind4", "bind6" => "bind6", "post_bind4" => "postbind4", "post_bind6" => "postbind6",
    "sock_release" => "sockrelease", "connect4" => "connect4", "connect6" => "connect6",
    "sendmsg4" => "sendmsg4", "sendmsg6" => "sendmsg6"
}.freeze

def install(root, path, contents, mode: 0o644)
    destination = File.join(root, path.delete_prefix("/"))
    FileUtils.mkdir_p(File.dirname(destination))
    File.binwrite(destination, contents)
    File.chmod(mode, destination)
end

def guest_policy_dropin(recorder_ports, split_data)
    start = [
        "+/usr/bin/sha256sum --check #{ASSET_DIR}/stock-computer.sha256",
        "+/usr/bin/mkdir -p #{PINS}/maps",
        "+#{BPFT} prog loadall #{ASSET_DIR}/guest-policy.bpf.o #{PINS}/programs pinmaps #{PINS}/maps"
    ]
    recorder_ports.each do |port|
        key = [port].pack("V").bytes.map { |byte| "%02x" % byte }.join(" ")
        start << "+#{BPFT} map update pinned #{PINS}/maps/openbot_rec key hex #{key} value hex 01 00 00 00"
    end
    stop = []
    HOOKS.each do |hook, program|
        command = "#{CGROUP} #{hook} pinned #{PINS}/programs/#{program}"
        start << "+#{BPFT} cgroup attach #{command}"
        stop << "-+#{BPFT} cgroup detach #{command}"
    end
    files = HOOKS.values.map { |name| "#{PINS}/programs/#{name}" }
    files.concat(%w[openbot_owner openbot_binding openbot_listen openbot_rec openbot_local].map { |name| "#{PINS}/maps/#{name}" })
    stop << "-+/usr/bin/rm -f #{files.join(" ")}"
    stop << "-+/usr/bin/rmdir #{PINS}/maps #{PINS}/programs #{PINS}"

    lines = [
        "[Unit]",
        "Requires=openbot-vnext-private-uplink.service",
        "After=openbot-vnext-private-uplink.service",
        "ConditionPathExists=/dev/virtio-ports/openbot-vnext.ready"
    ]
    if split_data
        lines << "Requires=openbot-vnext-guest-data.service"
        lines << "After=openbot-vnext-guest-data.service"
    end
    lines.concat([
        "",
        "[Service]",
        "RootDirectoryStartOnly=yes",
        "Slice=openbotvnext.slice",
        "BindReadOnlyPaths=#{ASSET_DIR}/resolv.conf:/etc/resolv.conf",
        # The stock root's own /etc/hosts is empty, so every `sudo` in a Bot's shell said "unable to
        # resolve host openbot-computer" (the guest's hostname, from the seed). Regular's container
        # gets these lines from its engine.
        "BindReadOnlyPaths=#{ASSET_DIR}/hosts:/etc/hosts",
        "BindReadOnlyPaths=#{GUEST_ROOT}/app/bin/openbot-computer:/app/bin/openbot-computer",
        # As in Regular, whose s6 `computer` service starts it with `s6-setuidgid pwuser env -i ...`:
        # the Computer, and so every Bot's shell, runs as pwuser (uid 1001 in the stock root), never
        # root, and reaches root only through `sudo openbot-apt`, the one command the stock root's
        # sudoers allows it. systemd resolves it in the guest's own user database, so
        # computer.sysusers gives the guest the same uid and gid.
        "User=1001",
        "Group=1001",
        # The environment Regular's `env -i` hands the Computer: the image's variables a shell needs,
        # then the app's managed.env. The empty line drops the unit's own list (image.env with it).
        "EnvironmentFile=",
        "EnvironmentFile=/etc/openbot-computer/managed.env",
        "Environment=PATH=/usr/local/bin:/usr/local/sbin:/usr/sbin:/usr/bin:/sbin:/bin",
        "Environment=BUN_INSTALL=/usr/local PLAYWRIGHT_BROWSERS_PATH=/ms-playwright NODE_PATH=/usr/local/lib/node_modules",
        "Environment=HOME=/home/pwuser WORKSPACE_DIR=/workspace PROFILES_DIR=/profiles",
        # Only what `sudo openbot-apt` needs as root: sudo (setuid, setgid, audit_write), dpkg's
        # unpacking (chown, fowner, fsetid), and dac_override for apt's own folders, which it keeps
        # owned by _apt with mode 0700 (lists/partial, archives/partial). Without dac_override,
        # `sudo openbot-apt update` failed on a recipe-built guest (23 Dec 2026, a local archive):
        # "Problem unlinking the file /var/lib/apt/lists/partial/... (13: Permission denied)", and
        # every install after it found no package. The empty line drops the unit's own,
        # longer list. The Computer itself, as pwuser, holds none. No NoNewPrivileges: it would
        # stop sudo. No CAP_NET_RAW: a file capability or setuid bit a package installs takes only
        # what this set allows, so no program here opens a raw socket. `ping` uses an unprivileged
        # ICMP socket instead (net.ipv4.ping_group_range, below).
        "CapabilityBoundingSet=",
        "CapabilityBoundingSet=CAP_CHOWN CAP_DAC_OVERRIDE CAP_FOWNER CAP_FSETID CAP_SETUID CAP_SETGID CAP_AUDIT_WRITE"
    ])
    if split_data
        lines << "BindPaths=/run/openbot-vnext-guest-data/data/workspace:/workspace"
        lines << "BindPaths=/run/openbot-vnext-guest-data/data/profiles:/profiles"
    end
    lines.concat(start.map { |command| "ExecStartPre=#{command}" })
    lines << "ExecStartPost=+/usr/bin/systemctl --no-block start openbot-vnext-guest-ready.service"
    lines.concat(stop.map { |command| "ExecStopPost=#{command}" })
    lines.join("\n") + "\n"
end

abort "Usage: ruby build.rb OUTPUT_DIRECTORY [--arch=arm64|amd64] [--split-data] [RECORDER_LOOPBACK_PORT ...]" if ARGV.empty?
output = File.expand_path(ARGV.shift)
abort "The output directory must be new." if File.exist?(output) || File.symlink?(output)
architecture = "arm64"
if ARGV.first&.start_with?("--arch=")
    architecture = ARGV.shift.delete_prefix("--arch=")
    abort "Unsupported guest architecture #{architecture.inspect}." unless ARCHITECTURES.key?(architecture)
end
stock_sha256 = ARCHITECTURES.fetch(architecture).fetch(:stock)
split_data = ARGV.first == "--split-data"
ARGV.shift if split_data
recorder_ports = ARGV.map do |token|
    abort "Invalid Recorder loopback port #{token.inspect}." unless token.match?(/\A[1-9]\d{0,4}\z/)
    port = Integer(token, 10)
    abort "Invalid Recorder loopback port #{port}." unless port.between?(1, 65535) && port != 4100
    port
end.uniq.sort
abort "At most eight explicit Recorder loopback ports are supported." if recorder_ports.length > 8

clang = ENV.fetch("OPENBOT_BPF_CLANG", "/opt/homebrew/opt/llvm/bin/clang")
version, status = Open3.capture2e(clang, "--version")
abort "This bundle requires LLVM #{LLVM_VERSION}." unless status.success? && version.match?(/clang version #{Regexp.escape(LLVM_VERSION)}\b/)
lld = ENV.fetch("OPENBOT_BPF_LLD", "/opt/homebrew/bin/ld.lld")
version, status = Open3.capture2e(lld, "--version")
abort "This bundle requires LLD #{LLVM_VERSION}." unless status.success? && version.match?(/LLD #{Regexp.escape(LLVM_VERSION)}\b/)
source = File.join(__dir__, "guest-policy.bpf.c")

Dir.mktmpdir(".openbot-guest-", File.dirname(output)) do |temporary|
    root = File.join(temporary, "root")
    object = File.join(temporary, "guest-policy.bpf.o")
    options = [
        "--target=bpfel", "-mcpu=v3", "-O2", "-g", "-Wall", "-Wextra", "-Werror",
        "-Wno-unused-parameter", "-fdebug-compilation-dir=/openbot-qemu-guest",
        "-fdebug-prefix-map=#{__dir__}=/openbot-qemu-guest"
    ]
    abort "The guest policy failed to compile." unless system(clang, *options, "-c", source, "-o", object)

    reporter = File.join(temporary, "guest-ready")
    reporter_flags = [
        "--target=#{ARCHITECTURES.fetch(architecture).fetch(:target)}", "--ld-path=#{lld}", "-std=c11", "-O2", "-nostdlib", "-static",
        "-ffreestanding", "-fno-stack-protector", "-Werror", "-Wall", "-Wextra", "-Wl,-e,_start", "-Wl,--build-id=none"
    ]
    reporter_source = File.join(__dir__, "guest-ready.c")
    abort "The guest reporter failed to compile." unless system(clang, *reporter_flags, reporter_source, "-o", reporter)
    install(root, "#{ASSET_DIR}/guest-ready", File.binread(reporter), mode: 0o755)
    install(root, "#{ASSET_DIR}/guest-policy.bpf.o", File.binread(object))
    install(root, "#{ASSET_DIR}/stock-computer.sha256", "#{stock_sha256}  #{GUEST_ROOT}/app/bin/openbot-computer\n")
    # The Computer's own resolver keeps TCP; a Bot's `dig` or `nslookup` asks the same server over UDP.
    install(root, "#{ASSET_DIR}/resolv.conf", "nameserver 192.0.2.1\noptions use-vc timeout:2 attempts:1\n")
    install(root, "#{ASSET_DIR}/hosts", "127.0.0.1 localhost\n127.0.1.1 openbot-computer\n::1 localhost ip6-localhost ip6-loopback\n")
    install(root, "#{ASSET_DIR}/uplink.nft", File.binread(File.join(__dir__, "uplink.nft")))
    install(root, "/etc/systemd/network/10-openbot-egress.link", File.binread(File.join(__dir__, "uplink.link")))
    install(root, "/etc/systemd/networkd.conf.d/10-openbot-uplink.conf", File.binread(File.join(__dir__, "uplink-networkd.conf")))
    install(root, "/etc/systemd/system/openbotvnext.slice",
            "[Unit]\nDescription=OpenBot Desktop vNext Computer policy scope\n\n[Slice]\n")
    install(root, "/etc/systemd/system/openbot-vnext-private-uplink.service", File.binread(File.join(__dir__, "uplink.service")))
    install(root, "/etc/systemd/system/openbot-vnext-guest-ready.service", File.binread(File.join(__dir__, "guest-ready.service")))
    if split_data
        data_helper = File.join(temporary, "guest-data")
        data_source = File.join(__dir__, "guest-data.c")
        abort "The guest data helper failed to compile." unless system(clang, *reporter_flags, data_source, "-o", data_helper)
        install(root, "#{ASSET_DIR}/guest-data", File.binread(data_helper), mode: 0o755)
        install(root, "/etc/systemd/system/openbot-vnext-guest-data.service", File.binread(File.join(__dir__, "guest-data.service")))
        install(root, "#{ASSET_DIR}/host-share-agent.py", File.binread(File.join(__dir__, "host-share-agent.py")), mode: 0o755)
        install(root, "/etc/systemd/system/#{HOST_SHARE_SERVICE}", File.binread(File.join(__dir__, "host-share.service")))
        install(root, "/usr/lib/sysusers.d/openbot-host-share.conf", File.binread(File.join(__dir__, "host-share.sysusers")))
        install(root, "/usr/lib/modules-load.d/openbot-host-share.conf", "9pnet_fd\n9p\n")
        # The Bot's engine, run from its own image (engine-prepare.py). The seal applies the sysusers
        # and tmpfiles entries and enables ENGINE_UNITS, as it does the host share's.
        install(root, "#{ASSET_DIR}/engine-prepare.py", File.binread(File.join(__dir__, "engine-prepare.py")), mode: 0o755)
        %w[engine engine-rules engine-prepare engine-settle].each do |name|
            install(root, "/etc/systemd/system/openbot-#{name}.service", File.binread(File.join(__dir__, "#{name}.service")))
        end
        install(root, "/usr/lib/sysusers.d/openbot-engine.conf", File.binread(File.join(__dir__, "engine.sysusers")))
        install(root, ENGINE_TMPFILES, File.binread(File.join(__dir__, "engine.tmpfiles")))
    end
    install(root, "/usr/lib/sysusers.d/openbot-computer.conf", File.binread(File.join(__dir__, "computer.sysusers")))
    # The Computer's group (1001) may open unprivileged ICMP echo sockets, so `ping` works without
    # CAP_NET_RAW.
    install(root, "/usr/lib/sysctl.d/60-openbot-ping.conf", "net.ipv4.ping_group_range = 1001 1001\n")
    install(root, "/etc/systemd/system/#{SERVICE}.d/20-vnext-guest-policy.conf", guest_policy_dropin(recorder_ports, split_data))
    assets = Dir.glob("**/*", base: root).sort.select { |path| File.file?(File.join(root, path)) }
    manifest = {
        "stockComputerSha256" => stock_sha256,
        "llvmVersion" => LLVM_VERSION,
        "recorderLoopbackPorts" => recorder_ports,
        "files" => assets.to_h { |path| [path, Digest::SHA256.file(File.join(root, path)).hexdigest] }
    }
    if split_data
        manifest["guestDataLayout"] = 1
        manifest["features"] = [HOST_SHARE_FEATURE]
        manifest["enableUnits"] = [HOST_SHARE_SERVICE, *ENGINE_UNITS]
        manifest["tmpfiles"] = [ENGINE_TMPFILES]
        # The engine's root is empty in the image: openbot-engine-prepare.service fills it at each
        # start and refuses to finish when the engine's programs are not in it. The image build
        # checks that unit for this one instead of the root's programs (guest-image/unit_programs.rb).
        manifest["runtimeRoots"] = ENGINE_RUNTIME_ROOTS
    end
    install(root, "#{ASSET_DIR}/manifest.json", JSON.pretty_generate(manifest) + "\n")
    File.rename(root, output)
end
