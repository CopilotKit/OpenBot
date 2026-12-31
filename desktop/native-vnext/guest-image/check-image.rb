#!/usr/bin/env ruby
# Check a finished guest image, read-only, before it is published (the build workflow runs it on what it
# built). Nothing boots. Each check prints PASS or FAIL; the exit status is 1 when any check fails.
#
#   no SSH access: no authorized_keys file anywhere, no sshd, no ssh unit
#   no working password: every /etc/shadow password field is * or ! (the guest and the stock Computer root)
#   no private keys: no SSH host key, no PEM or OpenSSH private key in /etc, /root, /home, /var, /usr/local
#   an empty /etc/machine-id, no logs, no cloud-init state or generated network config
#   setuid and setgid files only from setuid-allow.txt
#   the network limits and the in-guest seal: every overlay file as its manifest pins it, the managed
#   Computer's policy drop-in, the units enabled, and the stock Computer the overlay pins
#   the stock root's openbot-apt, byte for byte the wrapper of the release the Computer is pinned to
#   the folder-share agent's VERSION at least Desktop's LOWEST_AGENT_VERSION (native_host_access.rs)
#
# usage: sudo ruby check-image.rb IMAGE.qcow2 [--allow FILE]
require "digest"
require "fileutils"
require "find"
require "json"
require "open3"
require_relative "share_agent_version"

HERE = __dir__
image = ARGV.shift or abort "usage: check-image.rb IMAGE.qcow2 [--allow FILE]"
allow_file = ARGV.first == "--allow" ? ARGV[1] : File.join(HERE, "setuid-allow.txt")
abort "Run as root." unless Process.euid.zero?
$stdout.sync = true

def capture(*command)
    out, status = Open3.capture2e(*command)
    [out, status.success?]
end

results = []
check = lambda do |name, failures|
    results << failures.empty?
    puts "#{failures.empty? ? 'PASS' : 'FAIL'} #{name}#{failures.empty? ? '' : ': ' + failures.first(12).join('; ')}#{failures.size > 12 ? " (+#{failures.size - 12} more)" : ''}"
end

mount = Dir.mktmpdir("openbot-check-") rescue (require "tmpdir"; Dir.mktmpdir("openbot-check-"))
# The root partition is mounted from a raw copy through a loop device: not every runner's kernel has
# nbd. The copy is sparse, sits beside the image and is deleted at the end; the image is only read.
copy = Dir.mktmpdir("openbot-check-raw-", File.dirname(File.expand_path(image)))
begin
    raw = File.join(copy, "disk.raw")
    system("qemu-img", "convert", "-O", "raw", image, raw, exception: true)
    listing, listed = Open3.capture2("sfdisk", "--json", raw)
    abort "sfdisk can't read the image's partitions." unless listed.success?
    table = JSON.parse(listing).fetch("partitiontable")
    root_partition = table.fetch("partitions").max_by { |partition| partition.fetch("size") }
    offset, size = root_partition.values_at("start", "size").map { |sectors| sectors * table.fetch("sectorsize", 512) }
    system("mount", "-o", "ro,noload,loop,offset=#{offset},sizelimit=#{size}", raw, mount, exception: true)
    stock = File.join(mount, "opt/openbot-managed-stock")
    roots = { "guest" => mount, "stock Computer" => stock }
    rel = ->(path) { path.delete_prefix(mount) }

    keys = []
    sshd = []
    Find.find(mount) do |path|
        base = File.basename(path)
        keys << rel.(path) if %w[authorized_keys authorized_keys2].include?(base)
        sshd << rel.(path) if %w[sshd ssh.service ssh.socket sshd.service].include?(base) && !File.directory?(path)
    end
    check.("no authorized_keys file", keys)
    check.("no sshd and no ssh unit", sshd)

    weak = []
    roots.each do |label, root|
        shadow = File.join(root, "etc/shadow")
        next unless File.file?(shadow)
        File.readlines(shadow).each do |line|
            user, password = line.split(":", 3)
            weak << "#{label} #{user}" unless password.to_s.start_with?("*", "!")
        end
    end
    check.("no working password (shadow fields * or ! only)", weak)

    private_keys = []
    roots.each_value do |root|
        %w[etc root home var usr/local].each do |top|
            dir = File.join(root, top)
            next unless File.directory?(dir)
            Find.find(dir) do |path|
                Find.prune if path == stock && root == mount
                next unless File.file?(path) && !File.symlink?(path)
                private_keys << rel.(path) if File.basename(path).match?(/\Assh_host_.*_key\z/)
                next if File.size(path) > 1_048_576
                head = File.binread(path, 65_536) || ""
                # A real PEM or OpenSSH private key: the armour line at the start of a line, then base64.
                private_keys << rel.(path) if head.include?("PRIVATE KEY-----") &&
                                              head.match?(%r{^-----BEGIN [A-Z ]*PRIVATE KEY-----\r?\n(?:[A-Za-z-]+: .*\r?\n)*\r?\n?[A-Za-z0-9+/=]{60,}\r?$}n)
            end
        end
    end
    check.("no private keys", private_keys.uniq)

    machine_id = File.join(mount, "etc/machine-id")
    dbus_id = File.join(mount, "var/lib/dbus/machine-id")
    ids = []
    ids << "/etc/machine-id is missing" unless File.file?(machine_id)
    ids << "/etc/machine-id holds #{File.size(machine_id)} bytes" if File.file?(machine_id) && File.size(machine_id) != 0
    ids << "/var/lib/dbus/machine-id holds an id" if File.file?(dbus_id) && !File.symlink?(dbus_id) && File.size(dbus_id) != 0
    check.("empty machine-id", ids)

    logs = []
    roots.each_value do |root|
        dir = File.join(root, "var/log")
        next unless File.directory?(dir)
        Find.find(dir) { |path| logs << "#{rel.(path)} (#{File.size(path)} bytes)" if File.file?(path) && File.size(path).positive? }
    end
    check.("no logs", logs)

    cloud = []
    state = File.join(mount, "var/lib/cloud")
    cloud << "/var/lib/cloud holds #{Dir.children(state).sort.join(', ')}" if File.directory?(state) && !Dir.empty?(state)
    cloud.concat(Dir.glob(File.join(mount, "var/log/cloud-init*")).map(&rel))
    cloud.concat(Dir.glob(File.join(mount, "etc/netplan/50-cloud-init.yaml")).map(&rel))
    cloud.concat(Dir.glob(File.join(mount, "etc/cloud/cloud.cfg.d/*{cloud-init-instance,curtin,installer}*")).map(&rel))
    check.("no cloud-init leftovers", cloud)

    allowed = File.readlines(allow_file).map(&:strip).reject { |line| line.empty? || line.start_with?("#") }
    setuid = []
    Find.find(mount) do |path|
        stat = File.lstat(path)
        setuid << "#{'%04o' % (stat.mode & 0o7777)} #{rel.(path)}" if stat.file? && (stat.mode & 0o6000) != 0
    end
    check.("setuid/setgid files only from setuid-allow.txt", setuid - allowed)

    seal = []
    manifest_file = File.join(mount, "usr/lib/openbot-vnext-qemu/manifest.json")
    if File.file?(manifest_file)
        manifest = JSON.parse(File.read(manifest_file))
        manifest.fetch("files").each do |name, digest|
            path = File.join(mount, name)
            seal << "/#{name} differs from the overlay manifest" unless File.file?(path) && Digest::SHA256.file(path).hexdigest == digest
        end
        %w[usr/lib/openbot-vnext-qemu/uplink.nft usr/lib/openbot-vnext-qemu/guest-policy.bpf.o etc/systemd/network/10-openbot-egress.link
           etc/systemd/networkd.conf.d/10-openbot-uplink.conf
           etc/systemd/system/openbot-managed-computer.service.d/20-vnext-guest-policy.conf
           etc/systemd/system/openbot-vnext-private-uplink.service etc/systemd/system/openbotvnext.slice].each do |name|
            seal << "/#{name} is missing or not in the overlay manifest" unless manifest["files"].key?(name)
        end
        ["openbot-managed-computer.service", *manifest.fetch("enableUnits", [])].each do |unit|
            seal << "#{unit} is not enabled" unless File.symlink?(File.join(mount, "etc/systemd/system/multi-user.target.wants", unit))
        end
        pin = File.read(File.join(mount, "usr/lib/openbot-vnext-qemu/stock-computer.sha256")).split.first
        computer = File.join(stock, "app/bin/openbot-computer")
        seal << "the stock Computer is not the pinned #{pin}" unless File.file?(computer) && Digest::SHA256.file(computer).hexdigest == pin
    else
        seal << "no overlay manifest"
    end
    check.("network limits and in-guest seal present", seal)

    # The folder-share agent must be one Desktop accepts (LOWEST_AGENT_VERSION, native_host_access.rs).
    agent = File.join(mount, "usr/lib/openbot-vnext-qemu/host-share-agent.py")
    agent_problem = File.file?(agent) ? share_agent_version_problem(agent) : "no /usr/lib/openbot-vnext-qemu/host-share-agent.py"
    check.("the folder-share agent is a version Desktop accepts", [agent_problem].compact)

    # The Computer, and so every Bot's shell, runs as an unprivileged user with a short bounding set,
    # as in Regular. Read from the unit and its drop-ins, last setting wins (systemd's order).
    unit_dir = File.join(mount, "etc/systemd/system")
    unit_texts = [File.join(unit_dir, "openbot-managed-computer.service"),
                  *Dir.glob(File.join(unit_dir, "openbot-managed-computer.service.d", "*.conf")).sort]
                 .select { |f| File.file?(f) }.map { |f| File.read(f) }
    setting = ->(key) { unit_texts.flat_map { |text| text.scan(/^#{key}=(.*)$/).flatten }.last.to_s.strip }
    user = setting.("User")
    # systemd's order: an empty line resets, a list adds, a ~list removes from what is set so far.
    caps = nil
    unit_texts.flat_map { |text| text.scan(/^CapabilityBoundingSet=(.*)$/).flatten }.each do |value|
        value = value.strip
        if value.empty? then caps = []
        elsif value.start_with?("~") then caps = (caps || []) - value.delete_prefix("~").split
        else caps = (caps || []) | value.split
        end
    end
    caps ||= []
    shell = []
    shell << "User= is #{user.empty? ? 'unset (root)' : user}" if user.empty? || %w[0 root].include?(user)
    shell << "no explicit CapabilityBoundingSet" if caps.empty?
    # CAP_DAC_OVERRIDE stays allowed: `sudo openbot-apt` needs it for apt's _apt-owned 0700 folders.
    # No CAP_NET_RAW: `ping` uses an unprivileged ICMP socket (net.ipv4.ping_group_range).
    banned = %w[CAP_SYS_ADMIN CAP_SYS_MODULE CAP_DAC_READ_SEARCH CAP_SYS_CHROOT CAP_SETPCAP CAP_SETFCAP
                CAP_MKNOD CAP_NET_ADMIN CAP_SYS_PTRACE CAP_BPF CAP_NET_RAW]
    shell << "bounding set holds #{(caps & banned).join(' ')}" unless (caps & banned).empty?
    check.("the Computer and a Bot's shell run unprivileged", shell)

    # `sudo openbot-apt` is the one root command a Bot's shell has. It must be the wrapper of the
    # release the stock Computer is pinned to, byte for byte: the server's v1.3.3 release.
    apt_sha256 = "980b63edc3e4d0c57439b321012366681a15229c244f3c0092e2c56f964b0dd7"
    apt = File.join(stock, "usr/local/sbin/openbot-apt")
    wrapper = []
    if !File.file?(apt) || File.symlink?(apt)
        wrapper << "/opt/openbot-managed-stock/usr/local/sbin/openbot-apt is missing or not a file"
    elsif (actual = Digest::SHA256.file(apt).hexdigest) != apt_sha256
        wrapper << "openbot-apt is #{actual}, not v1.3.3's #{apt_sha256}"
    end
    check.("openbot-apt is v1.3.3's wrapper, byte for byte", wrapper)
ensure
    system("umount", mount)
    FileUtils.rm_rf(copy)
    Dir.rmdir(mount) rescue nil
end
ok = results.all?
puts ok ? "GREEN: every check passed" : "RED: #{results.count(false)} check(s) failed"
exit(ok ? 0 : 1)
