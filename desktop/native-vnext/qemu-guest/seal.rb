#!/usr/bin/env ruby
# Seals a split-data guest: the build.rb overlay (`ruby build.rb OVERLAY --split-data`) installed
# into a copy of an existing sealed arm64 guest, in one boot under HVF on an Apple Silicon Mac (KVM
# on a Linux arm64 host). cloud-init writes every overlay file (each checked against its manifest),
# checks the stock Computer pin and the engine's tools, applies sysusers and the manifest's tmpfiles,
# enables the manifest's units, cleans itself and powers off. The boot's changes are committed into
# a copy of the base and compressed as the published guests are (qemu-img convert -c, 64 KiB
# clusters). No network, account or key is involved; the base is never changed.
#
#     ruby seal.rb BASE.qcow2 OVERLAY NEW_OUTPUT.qcow2
#
# On a Mac it uses Homebrew's QEMU (OPENBOT_SEAL_QEMU, OPENBOT_SEAL_QEMU_IMG and
# OPENBOT_SEAL_FIRMWARE name others).
require "base64"
require "digest"
require "fileutils"
require "json"
require "open3"
require "securerandom"
require "timeout"
require "yaml"

File.umask(0o022)
$stdout.sync = true

BASE, OVERLAY, OUTPUT = ARGV.map { |path| File.expand_path(path) }
abort "usage: ruby seal.rb BASE.qcow2 OVERLAY NEW_OUTPUT.qcow2" unless OUTPUT && ARGV.length == 3
abort "The output must be new." if File.exist?(OUTPUT) || File.exist?(OUTPUT + ".json")
LINUX = RUBY_PLATFORM.include?("linux")
QEMU = ENV.fetch("OPENBOT_SEAL_QEMU", LINUX ? "/usr/bin/qemu-system-aarch64" : "/opt/homebrew/bin/qemu-system-aarch64")
QEMU_IMG = ENV.fetch("OPENBOT_SEAL_QEMU_IMG", LINUX ? "/usr/bin/qemu-img" : "/opt/homebrew/bin/qemu-img")
FIRMWARE = ENV.fetch("OPENBOT_SEAL_FIRMWARE",
                     LINUX ? "/usr/share/AAVMF/AAVMF_CODE.fd" : "/opt/homebrew/share/qemu/edk2-aarch64-code.fd")
ACCEL = LINUX ? "kvm" : "hvf"
TTY = "/dev/ttyAMA0"
SEALED = "OPENBOT_GUEST_SEALED_#{SecureRandom.hex(8)}"
ASSETS = "/usr/lib/openbot-vnext-qemu"
# The guest's own users, made by sysusers in the seal boot.
# One folder-share user per slot (host-share.sysusers, host-share-agent.py's SANDBOX_USERS).
USERS = %w[openbot-share-0 openbot-share-1 openbot-share-2 openbot-share-3 openbot-engine].freeze

def now = Time.now.strftime("%-I:%M:%S %p %Z")

def run!(*arguments)
    raise "#{File.basename(arguments.first)} failed" unless system(*arguments)
end

base_sha = Digest::SHA256.file(BASE).hexdigest
manifest_file = File.join(OVERLAY, ASSETS.delete_prefix("/"), "manifest.json")
manifest = JSON.parse(File.read(manifest_file))
abort "The overlay has Recorder ports; a published guest has none." unless manifest.fetch("recorderLoopbackPorts").empty?
abort "Not a split-data overlay (build.rb --split-data)." unless manifest["guestDataLayout"] == 1
files = manifest.fetch("files").map do |name, digest|
    abort "Invalid overlay path #{name}." if name.start_with?("/") || name.split("/").include?("..")
    path = File.join(OVERLAY, name)
    abort "Changed overlay file #{name}." unless Digest::SHA256.file(path).hexdigest == digest
    { "path" => "/" + name, "permissions" => "%04o" % (File.stat(path).mode & 0o777),
      "encoding" => "b64", "content" => Base64.strict_encode64(File.binread(path)) }
end
files << { "path" => "#{ASSETS}/manifest.json", "permissions" => "0644", "content" => File.read(manifest_file) }
files << { "path" => "/run/openbot-guest-files.sha256", "permissions" => "0600",
           "content" => manifest.fetch("files").map { |path, hash| "#{hash}  /#{path}" }.join("\n") + "\n" }
units = manifest.fetch("enableUnits", [])
tmpfiles = manifest.fetch("tmpfiles", [])
seed = {
    "package_update" => false, "package_upgrade" => false,
    "ssh_pwauth" => false, "ssh_deletekeys" => true, "ssh_genkeytypes" => [],
    "write_files" => files,
    "runcmd" => [
        "set -eu",
        "test \"$(uname -m)\" = aarch64",
        ["sha256sum", "--check", "#{ASSETS}/stock-computer.sha256"],
        ["sha256sum", "--check", "/run/openbot-guest-files.sha256"],
        ["test", "!", "-e", "/etc/openbot-computer/managed.env"],
        ["test", "!", "-e", "/etc/openbot-vnext-qemu/ready.env"],
        ["test", "-x", "#{ASSETS}/guest-ready"],
        ["test", "-x", "#{ASSETS}/guest-data"],
        "for tool in python3 nft mount umount; do command -v $tool > /dev/null; done",
        ["python3", "-I", "-m", "py_compile", "#{ASSETS}/host-share-agent.py", "#{ASSETS}/engine-prepare.py"],
        ["rm", "-rf", "#{ASSETS}/__pycache__"],
        ["systemd-sysusers"],
        *tmpfiles.map { |file| ["systemd-tmpfiles", "--create", file] },
        # Each check is its own assignment, so a missing user or a unit that is not enabled stops the
        # script (set -e) before the seal line; the host checks the printed lines as well.
        "for user in #{USERS.join(' ')}; do uid=\"$(id -u $user)\"; printf 'USER %s %s\\n' $user \"$uid\"; done > #{TTY}",
        ["systemctl", "daemon-reload"],
        ["systemctl", "enable", *units],
        "for unit in #{units.join(' ')}; do state=\"$(systemctl is-enabled $unit)\"; test \"$state\" = enabled; " \
            "printf 'ENABLED %s %s\\n' $unit \"$state\"; done > #{TTY}",
        ["cloud-init", "clean", "--logs", "--seed", "--machine-id"],
        ["sync"],
        "printf '%s\\n' '#{SEALED}' > #{TTY}",
        ["systemctl", "poweroff"]
    ]
}

work = OUTPUT + ".work"
FileUtils.rm_rf(work)
Dir.mkdir(work, 0o700)
started = Time.now
Dir.chdir(work) do
    Dir.mkdir("seed", 0o700)
    File.write("seed/user-data", "#cloud-config\n#{seed.to_yaml}")
    File.write("seed/meta-data", { "instance-id" => "openbot-seal-#{SecureRandom.hex(8)}",
                                   "local-hostname" => "openbot-computer" }.to_yaml)
    if LINUX
        run!("genisoimage", "-quiet", "-output", "seed.iso", "-volid", "cidata", "-joliet", "-rock", "seed")
    else
        run!("hdiutil", "makehybrid", "-quiet", "-iso", "-joliet", "-default-volume-name", "cidata", "-o", "seed.iso", "seed")
    end
    File.open("vars.fd", "w") { |io| io.truncate(File.size(FIRMWARE)) }
    run!(QEMU_IMG, "create", "-q", "-f", "qcow2", "-F", "qcow2", "-b", BASE, "seal.qcow2")
    args = ["-machine", "virt", "-accel", ACCEL, "-cpu", "host", "-smp", "4", "-m", "4096",
        "-no-user-config", "-nodefaults", "-no-reboot", "-display", "none", "-monitor", "none",
        "-serial", "file:serial.log",
        "-netdev", "user,id=provision,restrict=on,ipv6=off", "-device", "virtio-net-pci,netdev=provision,romfile=",
        "-drive", "if=pflash,format=raw,file=#{FIRMWARE},readonly=on", "-drive", "if=pflash,format=raw,file=vars.fd",
        "-drive", "if=none,id=primary,format=qcow2,file=seal.qcow2", "-device", "virtio-blk-pci,drive=primary,bootindex=0",
        "-drive", "if=none,id=seed,format=raw,file=seed.iso,readonly=on", "-device", "virtio-blk-pci,drive=seed"]
    pid = Process.spawn(QEMU, *args, in: File::NULL, out: "qemu.log", err: [:child, :out])
    puts "#{now} seal boot (#{ACCEL}) pid #{pid}"
    finished = nil
    begin
        finished = Timeout.timeout(1200) { Process.waitpid2(pid).last }
    ensure
        unless finished
            Process.kill("KILL", pid) rescue nil
            Process.wait(pid) rescue nil
        end
        FileUtils.cp("serial.log", OUTPUT + ".seal.log") if File.exist?("serial.log")
    end
    serial = File.binread("serial.log")
    serial.each_line { |line| puts line if line.match?(/\A(USER|ENABLED) /) }
    raise "QEMU exited unsuccessfully: #{File.read('qemu.log')}" unless finished&.success?
    raise "The seal did not complete; see #{OUTPUT}.seal.log" unless serial.include?("#{SEALED}\r\n") || serial.include?("#{SEALED}\n")
    lines = serial.each_line.map(&:chomp).map { |line| line.delete_suffix("\r") }
    missing = USERS.reject { |user| lines.any? { |line| line.match?(/\AUSER #{Regexp.escape(user)} [0-9]+\z/) } }
    raise "The sealed guest has no user #{missing.join(', ')}; see #{OUTPUT}.seal.log" unless missing.empty?
    disabled = units.reject { |unit| lines.include?("ENABLED #{unit} enabled") }
    raise "Not enabled in the sealed guest: #{disabled.join(', ')}; see #{OUTPUT}.seal.log" unless disabled.empty?
    puts "#{now} sealed in the guest; committing"
    # A copy of the base takes the boot's changes; the base itself stays as it was.
    run!("/bin/cp", LINUX ? "--reflink=auto" : "-c", BASE, "sealed.qcow2")
    File.chmod(0o600, "sealed.qcow2")
    clone = File.expand_path("sealed.qcow2")
    run!(QEMU_IMG, "rebase", "-u", "-f", "qcow2", "-F", "qcow2", "-b", clone, "seal.qcow2")
    run!(QEMU_IMG, "commit", "-d", "-f", "qcow2", "-b", clone, "seal.qcow2")
    run!(QEMU_IMG, "compare", "-q", "seal.qcow2", "sealed.qcow2")
    raise "The base image was changed." unless Digest::SHA256.file(BASE).hexdigest == base_sha
    run!(QEMU_IMG, "convert", "-c", "-O", "qcow2", "-o", "cluster_size=65536", "sealed.qcow2", OUTPUT)
    run!(QEMU_IMG, "check", "-q", OUTPUT)
    info = JSON.parse(Open3.capture2(QEMU_IMG, "info", "--output=json", OUTPUT).first)
    raise "The sealed guest is not standalone." if info.key?("backing-filename") || info.dig("format-specific", "data", "data-file")
end
FileUtils.rm_rf(work)
receipt = {
    "time_local" => Time.now.strftime("%Y-%m-%d %-I:%M:%S %p %Z"), "arch" => "arm64", "accelerator" => ACCEL,
    "baseSha256" => base_sha, "sha256" => Digest::SHA256.file(OUTPUT).hexdigest, "byte_length" => File.size(OUTPUT),
    "manifestSha256" => Digest::SHA256.file(manifest_file).hexdigest, "stockComputerSha256" => manifest["stockComputerSha256"],
    "enabledUnits" => units, "guestFiles" => manifest.fetch("files"), "sealSeconds" => (Time.now - started).round
}
File.write(OUTPUT + ".json", JSON.pretty_generate(receipt) + "\n")
puts "#{now} sealed guest #{OUTPUT} sha256 #{receipt['sha256']} (#{receipt['byte_length']} bytes)"
