#!/usr/bin/env ruby
# Build the native Self-Contained Computer's guest image (base.qcow2) from scratch: no earlier image, no
# downloaded disk. Everything comes from recipe.json, the committed archive key and the repository.
#
#   1. The first stage: each suite's InRelease from the one frozen Ubuntu snapshot, verified with gpgv
#      against keys/ubuntu-archive-2018.gpg (exactly one key, pinned by fingerprint and sha256).
#   2. The root: mmdebstrap from that snapshot, apt trusting only that key (signed-by, no other source,
#      nothing unauthenticated). Every installed package and its .deb sha256 must match
#      packages-<arch>.lock.
#   3. The stock Computer: the released OpenBot image named in recipe.json, by digest, unpacked at
#      /opt/openbot-managed-stock; its openbot-computer must have the pinned sha256.
#   4. The OpenBot layers: the build.rb --split-data overlay (each file checked against its manifest),
#      rootfs/ from this directory, the units enabled, sysusers applied. This is what the old seal did
#      inside a booted guest; here it is done offline, so nothing ever ran in the image.
#   5. Cleanup: no password, no SSH, empty machine-id, no logs, caches, apt lists or cloud-init state.
#      Setuid files must be in setuid-allow.txt.
#   6. A GPT disk (EFI system partition with systemd-boot, ext4 root), compressed to qcow2.
#
# Output: guest-<arch>.qcow2, its receipt (the build's manifest, sha256 and every input), the file
# manifest and the package lock. Run as root on Ubuntu 24.04 of the same architecture.
#
# usage: sudo ruby build-image.rb --arch arm64|amd64 --overlay DIR --out NEW_DIR
#            [--max-snapshot-age-days N] [--cosign PATH] [--write-locks]
require "digest"
require "fileutils"
require "find"
require "json"
require "open3"
require "optparse"
require "stringio"
require "time"
require "zlib"

HERE = __dir__
REPO = File.expand_path("../../..", HERE)
$stdout.sync = true

def now = Time.now.getlocal.strftime("%-I:%M:%S %p %Z")
def say(text) = puts("[#{now}] #{text}")

def run(*command, env: {}, **options)
    say("$ #{command.join(' ')[0, 400]}")
    ok = system(env, *command, **options)
    abort "Failed: #{command.first(4).join(' ')}" unless ok
end

def capture(*command, env: {}, stdin: nil)
    out, err, status = Open3.capture3(env, *command, stdin_data: stdin.to_s)
    abort "Failed: #{command.first(4).join(' ')}: #{err.strip[0, 2000]}" unless status.success?
    out
end

def sha256(path) = Digest::SHA256.file(path).hexdigest

options = {}
OptionParser.new do |parser|
    parser.on("--arch ARCH") { |value| options[:arch] = value }
    parser.on("--overlay DIR") { |value| options[:overlay] = File.realpath(value) }
    parser.on("--out DIR") { |value| options[:out] = File.expand_path(value) }
    parser.on("--max-snapshot-age-days N", Integer) { |value| options[:max_age] = value }
    parser.on("--cosign PATH") { |value| options[:cosign] = value }
    parser.on("--write-locks") { options[:write_locks] = true }
end.parse!
abort "usage: --arch arm64|amd64 --overlay DIR --out NEW_DIR" unless options.values_at(:arch, :overlay, :out).all?

recipe_file = File.join(HERE, "recipe.json")
recipe = JSON.parse(File.read(recipe_file))
# The Computer is a released one, baked by the recipe's own digests (step 3), never a moving tag
# such as `main`, and never the tag in backend-images.env.
release = recipe.dig("stockComputer", "release").to_s
abort "The recipe's stockComputer.release #{release.inspect} is not a vX.Y.Z release." unless release.match?(/\Av\d+\.\d+\.\d+\z/)
abort "Run as root." unless Process.euid.zero?
abort "The output directory must be new." if File.exist?(options[:out])
ARCH = options[:arch]
target = recipe.fetch("architectures").fetch(ARCH)
host_arch = capture("dpkg", "--print-architecture").strip
abort "Build #{ARCH} on a #{ARCH} host (this is #{host_arch})." unless host_arch == ARCH
dist = recipe.fetch("distribution")
STAMP = dist.fetch("snapshot")
abort "Invalid snapshot #{STAMP}" unless STAMP.match?(/\A\d{8}T\d{6}Z\z/)
EPOCH = Time.strptime(STAMP + "+0000", "%Y%m%dT%H%M%SZ%z").to_i
age_days = ((Time.now.to_i - EPOCH) / 86_400.0).round(1)
say("snapshot #{STAMP} is #{age_days} days old")
if options[:max_age] && age_days > options[:max_age]
    abort "The snapshot is #{age_days} days old, over #{options[:max_age]}: move recipe.json's snapshot to a fresh date."
end
KVER = recipe.fetch("kernel")
OUT = options[:out]
WORK = File.join(OUT, "work")
ROOT = File.join(WORK, "root")
FileUtils.mkdir_p(WORK, mode: 0o700)
ENV["SOURCE_DATE_EPOCH"] = EPOCH.to_s
ENV["LC_ALL"] = "C.UTF-8"
TOOL_ENV = { "SOURCE_DATE_EPOCH" => EPOCH.to_s, "E2FSPROGS_FAKE_TIME" => EPOCH.to_s, "TZ" => "UTC" }.freeze

# 1. The key and the first stage.
keyring = File.join(HERE, dist.fetch("keyring"))
abort "The archive keyring differs from its pin." unless sha256(keyring) == dist.fetch("keyringSha256")
fingerprints = capture("gpg", "--show-keys", "--with-colons", keyring).lines.grep(/\Afpr:/).map { |line| line.split(":")[9] }
abort "The archive keyring must hold exactly #{dist['keyFingerprint']}, it holds #{fingerprints.inspect}" unless
    fingerprints == [dist.fetch("keyFingerprint")]
TRUSTED = "/usr/share/keyrings/openbot-ubuntu-archive-2018.gpg"
FileUtils.cp(keyring, TRUSTED)
File.chmod(0o644, TRUSTED)
trusted_dir = File.join(WORK, "trusted.gpg.d")
FileUtils.mkdir_p(trusted_dir)
FileUtils.cp(keyring, File.join(trusted_dir, "openbot-ubuntu-archive-2018.gpg"))
mirror = "#{dist.fetch('mirror')}/#{STAMP}"
first_stage = dist.fetch("suites").to_h do |suite|
    file = File.join(WORK, "InRelease-#{suite}")
    run("curl", "--fail", "--silent", "--show-error", "--proto", "=https", "--retry", "5", "--output", file,
        "#{mirror}/dists/#{suite}/InRelease")
    status = capture("gpgv", "--status-fd", "1", "--keyring", keyring, file)
    valid = status.lines.grep(/\A\[GNUPG:\] VALIDSIG /).map { |line| line.split[-1] }
    abort "#{suite} InRelease is not signed by #{dist['keyFingerprint']} alone: #{valid.inspect}" unless
        valid == [dist.fetch("keyFingerprint")] && status.include?("[GNUPG:] GOODSIG ")
    date = File.read(file)[/^Date: (.*)$/, 1]
    say("#{suite} InRelease: good signature by #{valid.first}, dated #{date}")
    [suite, { "sha256" => sha256(file), "date" => date }]
end

# 2. The root, from the snapshot only.
components = dist.fetch("components").join(" ")
sources = dist.fetch("suites").map { |suite| "deb [signed-by=#{TRUSTED}] #{mirror} #{suite} #{components}" }
apt_options = [
    'Acquire::Check-Valid-Until "false"', 'APT::Install-Recommends "false"', 'APT::Install-Suggests "false"',
    'Acquire::AllowInsecureRepositories "false"', 'Acquire::AllowDowngradeToInsecureRepositories "false"',
    'APT::Get::AllowUnauthenticated "false"', 'Acquire::Languages "none"', 'Acquire::GzipIndexes "false"'
]
dpkg_options = %w[path-exclude=/usr/share/man/* path-exclude=/usr/share/info/* path-exclude=/usr/share/doc/*
                  path-include=/usr/share/doc/*/copyright path-exclude=/usr/share/locale/* path-exclude=/usr/share/lintian/*]
run("mmdebstrap", "--mode=root", "--format=directory", "--variant=apt", "--architectures=#{ARCH}",
    "--keyring=#{trusted_dir}", *apt_options.map { |option| "--aptopt=#{option}" },
    *dpkg_options.map { |option| "--dpkgopt=#{option}" },
    "--include=#{recipe.fetch('packages').join(',')}",
    "--skip=cleanup/apt/lists", "--skip=cleanup/apt/cache",
    dist.fetch("codename"), ROOT, *sources, env: TOOL_ENV)

# The lock: every installed package, and the sha256 of the .deb apt verified for it.
indexed = {}
Dir.glob(File.join(ROOT, "var/lib/apt/lists/*_Packages")).each do |list|
    File.read(list).split("\n\n").each do |stanza|
        name, version, arch, digest = %w[Package Version Architecture SHA256].map { |field| stanza[/^#{field}: (.*)$/, 1] }
        indexed[[name, version, arch]] = digest if name
    end
end
cached = Dir.glob(File.join(ROOT, "var/cache/apt/archives/*.deb")).to_h { |deb| [File.basename(deb), sha256(deb)] }
installed = capture("dpkg-query", "--admindir=#{ROOT}/var/lib/dpkg", "-W", "-f", "${Package}\t${Version}\t${Architecture}\n")
            .lines.map { |line| line.chomp.split("\t") }.sort
lock_lines = installed.map do |name, version, arch|
    digest = indexed[[name, version, arch]] or abort "No index entry for #{name} #{version} #{arch}"
    deb = "#{name}_#{version.sub(/\A\d+:/, '')}_#{arch}.deb"
    abort "#{deb}: the cached archive differs from the signed index" if cached[deb] && cached[deb] != digest
    "#{name}\t#{version}\t#{arch}\t#{digest}"
end
lock_text = "# #{recipe.dig('distribution', 'id')} #{dist['version']} #{ARCH}, snapshot #{STAMP}: package, version, architecture, .deb sha256\n" +
            lock_lines.join("\n") + "\n"
lock_file = File.join(HERE, "packages-#{ARCH}.lock")
if options[:write_locks]
    File.write(File.join(OUT, "packages-#{ARCH}.lock"), lock_text)
    say("wrote packages-#{ARCH}.lock (#{lock_lines.size} packages) for review")
else
    abort "No #{lock_file}: build once with --write-locks and commit it." unless File.exist?(lock_file)
    unless File.read(lock_file) == lock_text
        File.write(File.join(OUT, "packages-#{ARCH}.lock.new"), lock_text)
        abort "The installed packages differ from packages-#{ARCH}.lock (see packages-#{ARCH}.lock.new)."
    end
    say("packages match packages-#{ARCH}.lock (#{lock_lines.size} packages)")
end

# 3. The stock Computer: the released image, by digest.
stock = recipe.fetch("stockComputer")
platform = stock.fetch("platforms").fetch(ARCH)
reference = stock.fetch("image")
index_raw = capture("skopeo", "inspect", "--raw", "docker://#{reference}@#{stock.fetch('indexDigest')}")
abort "The stock image index differs from its digest." unless "sha256:#{Digest::SHA256.hexdigest(index_raw)}" == stock["indexDigest"]
entry = JSON.parse(index_raw).fetch("manifests").find { |m| m.dig("platform", "os") == "linux" && m.dig("platform", "architecture") == ARCH }
abort "The stock index's linux/#{ARCH} entry is not #{platform['digest']}." unless entry && entry["digest"] == platform.fetch("digest")
cosign = "not run here"
if options[:cosign]
    capture(options[:cosign], "verify", "--key", File.join(REPO, stock.fetch("cosignKey")), "--insecure-ignore-tlog=true",
            "#{reference}@#{stock['indexDigest']}")
    cosign = "verified #{reference}@#{stock['indexDigest']} with #{stock['cosignKey']} (sha256 #{sha256(File.join(REPO, stock['cosignKey']))})"
    say("stock image signature: #{cosign}")
end
oci = File.join(WORK, "stock-oci")
run("skopeo", "copy", "--quiet", "docker://#{reference}@#{platform['digest']}", "oci:#{oci}:stock")
stock_root = File.join(ROOT, "opt/openbot-managed-stock")
run("umoci", "raw", "unpack", "--image", "#{oci}:stock", stock_root)
File.chmod(0o755, stock_root)
manifest_blob = JSON.parse(File.read(File.join(oci, "blobs", *platform["digest"].split(":"))))
config = JSON.parse(File.read(File.join(oci, "blobs", *manifest_blob.dig("config", "digest").split(":"))))
computer = File.join(stock_root, "app/bin/openbot-computer")
abort "The stock Computer is not the pinned executable." unless sha256(computer) == platform.fetch("computerSha256")
say("stock Computer #{stock['release']} (#{stock['commit'][0, 12]}) linux/#{ARCH} #{platform['digest']}: openbot-computer #{platform['computerSha256']}")
FileUtils.mkdir_p(File.join(ROOT, "etc/openbot-computer"))
File.write(File.join(ROOT, "etc/openbot-computer/image.env"), config.dig("config", "Env").join("\n") + "\n")
File.write(File.join(ROOT, "etc/openbot-computer/release-executable.sha256"),
           "#{platform['computerSha256']}  /opt/openbot-managed-stock/app/bin/openbot-computer\n")

# 4. The OpenBot layers.
asset_dir = "usr/lib/openbot-vnext-qemu"
overlay_manifest_file = File.join(options[:overlay], asset_dir, "manifest.json")
overlay = JSON.parse(File.read(overlay_manifest_file))
abort "The overlay is not a split-data overlay." unless overlay["guestDataLayout"] == 1
abort "The overlay pins another stock Computer." unless overlay.fetch("stockComputerSha256") == platform["computerSha256"]
abort "Recorder ports in the base overlay." unless overlay.fetch("recorderLoopbackPorts").empty?
overlay.fetch("files").each do |name, digest|
    abort "Invalid overlay path #{name}" if name.start_with?("/") || name.split("/").include?("..")
    source = File.join(options[:overlay], name)
    abort "Changed overlay file #{name}" unless File.file?(source) && !File.symlink?(source) && sha256(source) == digest
    destination = File.join(ROOT, name)
    FileUtils.mkdir_p(File.dirname(destination))
    FileUtils.cp(source, destination)
    File.chmod(File.stat(source).mode & 0o755, destination)
end
FileUtils.cp(overlay_manifest_file, File.join(ROOT, asset_dir, "manifest.json"))
File.chmod(0o644, File.join(ROOT, asset_dir, "manifest.json"))
rootfs = File.join(HERE, "rootfs")
Find.find(rootfs) do |path|
    next if File.directory?(path)
    name = path.delete_prefix(rootfs + "/")
    destination = File.join(ROOT, name)
    FileUtils.mkdir_p(File.dirname(destination))
    FileUtils.cp(path, destination)
    File.chmod(name.start_with?("etc/netplan/") ? 0o600 : 0o644, destination)
end
pinned = File.read(File.join(ROOT, asset_dir, "stock-computer.sha256")).split.first
abort "The overlay's stock pin does not match the installed Computer." unless sha256(computer) == pinned
run("python3", "-I", "-c", "import sys; compile(open(sys.argv[1], 'rb').read(), sys.argv[1], 'exec')",
    File.join(ROOT, asset_dir, "host-share-agent.py"))
%w[kernel/fs/9p/9p kernel/net/9p/9pnet kernel/net/9p/9pnet_fd].each do |mod|
    abort "The kernel has no #{File.basename(mod)} module." if Dir.glob(File.join(ROOT, "usr/lib/modules", KVER, "#{mod}.ko*")).empty?
end
run("systemd-sysusers", "--root=#{ROOT}")
units = ["openbot-managed-computer.service", *overlay.fetch("enableUnits", [])]
run("systemctl", "--root=#{ROOT}", "enable", *units)

# Every absolute program an OpenBot unit runs must exist in the image.
unit_files = Dir.glob(File.join(ROOT, "etc/systemd/system/{openbot*,openbot-managed-computer.service.d/*}")).select { |p| File.file?(p) }
unit_root = lambda do |unit|
    main = unit.end_with?(".d/" + File.basename(unit)) ? unit.sub(%r{\.d/[^/]+\z}, "") : unit
    directory = File.file?(main) ? File.read(main)[/^RootDirectory=(.+)$/, 1] : nil
    directory ? File.join(ROOT, directory) : ROOT
end
unit_files.each do |unit|
    File.readlines(unit).grep(/\AExec[A-Za-z]*=/).each do |line|
        command = line.split("=", 2).last
        prefix = command[/\A[-+@!:|]*/]
        program = command.delete_prefix(prefix).split.first
        next unless program&.start_with?("/")
        # "+" runs on the guest itself; otherwise a unit with RootDirectory= runs inside that root.
        base = prefix.include?("+") ? ROOT : unit_root.(unit)
        resolved = File.join(base, program)
        resolved = File.join(base, File.readlink(resolved)) while File.symlink?(resolved) && File.readlink(resolved).start_with?("/")
        abort "#{File.basename(unit)} runs #{program}, which the image does not have." unless File.exist?(resolved)
    end
end
abort "No bpftool for #{KVER}." unless File.executable?(File.join(ROOT, "usr/lib/linux-tools", KVER, "bpftool"))

# 5. Base configuration and cleanup.
File.write(File.join(ROOT, "etc/hostname"), "openbot-computer\n")
File.write(File.join(ROOT, "etc/hosts"), "127.0.0.1 localhost\n127.0.1.1 openbot-computer\n::1 localhost ip6-localhost ip6-loopback\n")
disk = recipe.fetch("disk")
File.write(File.join(ROOT, "etc/fstab"), "PARTUUID=#{disk.fetch('rootPartuuid').downcase} / ext4 defaults,discard,errors=remount-ro 0 1\n")
File.write(File.join(ROOT, "etc/machine-id"), "")
FileUtils.rm_f(File.join(ROOT, "var/lib/dbus/machine-id")) unless File.symlink?(File.join(ROOT, "var/lib/dbus/machine-id"))
FileUtils.rm_f(Dir.glob(File.join(ROOT, "etc/apt/sources.list{,.d/*}")))
FileUtils.mkdir_p(File.join(ROOT, "etc/apt/sources.list.d"))
FileUtils.cp(keyring, File.join(ROOT, TRUSTED.delete_prefix("/")))
File.write(File.join(ROOT, "etc/apt/sources.list.d/ubuntu.sources"),
           "Types: deb\nURIs: #{mirror}\nSuites: #{dist['suites'].join(' ')}\nComponents: #{components}\nSigned-By: #{TRUSTED}\n")
FileUtils.rm_f(Dir.glob(File.join(ROOT, "etc/apt/trusted.gpg{,.d/*}")))
shadow_file = File.join(ROOT, "etc/shadow")
shadow = File.readlines(shadow_file).map do |line|
    fields = line.chomp.split(":", -1)
    fields[1] = "*" unless fields[1].start_with?("!", "*")
    fields[2] = (EPOCH / 86_400).to_s unless fields[2].to_s.empty?
    fields.join(":")
end
File.write(shadow_file, shadow.join("\n") + "\n")
garbage = %w[var/lib/apt/lists/* var/cache/apt/*.bin var/cache/apt/archives/*.deb var/cache/apt/archives/partial/*
             var/cache/debconf/*-old var/lib/dpkg/*-old etc/passwd- etc/group- etc/shadow- etc/gshadow- etc/subuid- etc/subgid-
             tmp/* tmp/.[!.]* var/tmp/* root/.*_history var/lib/systemd/random-seed var/lib/cloud etc/ssh/ssh_host_*
             var/cache/ldconfig/aux-cache usr/share/keyrings/ubuntu-archive-removed-keys.gpg
             opt/openbot-managed-stock/etc/ssl/private/ssl-cert-snakeoil.key
             opt/openbot-managed-stock/etc/ssl/certs/ssl-cert-snakeoil.pem]
# The released Computer image carries ssl-cert's "snakeoil" pair, made once when that image was built,
# so every install would share one private key. Nothing in the Computer uses it; it is removed.
FileUtils.rm_rf(garbage.flat_map { |pattern| Dir.glob(File.join(ROOT, pattern)) })
# With it, the hash link that put the snakeoil certificate in OpenSSL's CApath (/etc/ssl/certs/<hash>.0).
Dir.glob(File.join(stock_root, "etc/ssl/certs/*")).each do |path|
    File.delete(path) if File.symlink?(path) && File.readlink(path).include?("ssl-cert-snakeoil")
end
[File.join(ROOT, "var/log"), File.join(stock_root, "var/log")].each do |logs|
    Find.find(logs) { |path| File.delete(path) if File.file?(path) || File.symlink?(path) } if File.directory?(logs)
end
FileUtils.rm_rf(Dir.glob(File.join(stock_root, "var/lib/apt/lists/*")))
# Clamp every time to the snapshot, so the same inputs give the same file system.
Find.find(ROOT) do |path|
    stat = File.lstat(path)
    File.lutime(EPOCH, EPOCH, path) if stat.mtime.to_i > EPOCH || stat.atime.to_i > EPOCH
end

setuid = []
Find.find(ROOT) do |path|
    stat = File.lstat(path)
    setuid << "#{'%04o' % (stat.mode & 0o7777)} #{path.delete_prefix(ROOT)}" if stat.file? && (stat.mode & 0o6000) != 0
end
setuid.sort!
allow_file = File.join(HERE, "setuid-allow.txt")
if options[:write_locks]
    File.write(File.join(OUT, "setuid-#{ARCH}.txt"), setuid.join("\n") + "\n")
else
    allowed = File.readlines(allow_file).map(&:strip).reject { |line| line.empty? || line.start_with?("#") }
    extra = setuid - allowed
    abort "Setuid or setgid files not in setuid-allow.txt: #{extra.join(', ')}" unless extra.empty?
end
say("#{setuid.size} setuid/setgid files, all in setuid-allow.txt")

# The file manifest: what two builds must agree on. Per entry: kind, mode (setuid/setgid/sticky
# included), owner, group, size, content (sha256, or a link's target), path, file capabilities.
capabilities = {}
Open3.capture2("getcap", "-r", ROOT).first.each_line do |line|
    path, caps = line.chomp.split(/\s+(?=cap_)|\s+=\s+/, 2)
    capabilities[path] = caps.to_s.strip if path && caps
end
manifest_lines = []
Find.find(ROOT) do |path|
    stat = File.lstat(path)
    name = path == ROOT ? "/" : path.delete_prefix(ROOT)
    kind, content = if stat.symlink? then ["l", File.readlink(path)]
                    elsif stat.file? then ["f", sha256(path)]
                    elsif stat.directory? then ["d", "-"]
                    else ["o", "%x" % stat.rdev]
                    end
    manifest_lines << [kind, "%04o" % (stat.mode & 0o7777), stat.uid, stat.gid, stat.file? ? stat.size : 0, content, name,
                       capabilities.fetch(path, "-")].join("\t")
end
manifest_lines.sort_by! { |line| line.split("\t")[6] }
manifest_file = File.join(OUT, "manifest-#{ARCH}.tsv")
File.write(manifest_file, manifest_lines.join("\n") + "\n")
say("file manifest: #{manifest_lines.size} entries, sha256 #{sha256(manifest_file)}")

# 6. The disk.
sector = 512
esp_bytes = disk.fetch("espMiB") * 1024 * 1024
esp_start = 2048
root_start = esp_start + esp_bytes / sector
total = disk.fetch("bytes")
root_sectors = total / sector - root_start - 33
esp = File.join(WORK, "esp.img")
File.open(esp, "wb") { |file| file.truncate(esp_bytes) }
run("mkfs.vfat", "-F", "32", "-n", "OPENBOT-EFI", "-i", disk.fetch("espVolumeId"), "--invariant", esp, env: TOOL_ENV)
vmlinuz = File.join(ROOT, "boot/vmlinuz-#{KVER}")
initrd = File.join(ROOT, "boot/initrd.img-#{KVER}")
abort "No kernel or initrd for #{KVER}." unless File.file?(vmlinuz) && File.file?(initrd)
staging = File.join(WORK, "esp")
FileUtils.mkdir_p(File.join(staging, "EFI/BOOT"))
FileUtils.mkdir_p(File.join(staging, "loader/entries"))
FileUtils.cp(File.join(ROOT, "usr/lib/systemd/boot/efi", target.fetch("systemdBoot")), File.join(staging, "EFI/BOOT", target.fetch("efiBoot")))
kernel = File.binread(vmlinuz)
# An arm64 Ubuntu kernel is a gzip of the EFI-stub Image; firmware loads only the Image.
kernel = Zlib::GzipReader.new(StringIO.new(kernel)).read if kernel.byteslice(0, 2) == "\x1f\x8b".b
abort "The kernel is not an EFI application." unless kernel.byteslice(0, 2) == "MZ"
File.binwrite(File.join(staging, "vmlinuz"), kernel)
FileUtils.cp(initrd, File.join(staging, "initrd.img"))
File.write(File.join(staging, "loader/loader.conf"), "default openbot.conf\ntimeout 0\neditor no\n")
File.write(File.join(staging, "loader/entries/openbot.conf"),
           "title OpenBot Computer\nlinux /vmlinuz\ninitrd /initrd.img\n" \
           "options root=PARTUUID=#{disk['rootPartuuid'].downcase} ro rootwait console=#{target.fetch('console')} panic=10\n")
%w[EFI EFI/BOOT loader loader/entries].each do |directory|
    run("mmd", "-i", esp, "::/#{directory}", env: TOOL_ENV)
end
Dir.glob("**/*", base: staging).sort.each do |name|
    path = File.join(staging, name)
    next if File.directory?(path)
    File.utime(EPOCH, EPOCH, path)
    run("mcopy", "-i", esp, "-m", path, "::/#{name}", env: TOOL_ENV)
end
root_image = File.join(WORK, "root.img")
File.open(root_image, "wb") { |file| file.truncate(root_sectors * sector) }
run("mkfs.ext4", "-q", "-F", "-L", "openbot-root", "-U", disk.fetch("rootFsUuid"), "-b", "4096",
    "-E", "hash_seed=#{disk.fetch('rootHashSeed')},lazy_itable_init=0,lazy_journal_init=0,root_owner=0:0",
    "-d", ROOT, root_image, env: TOOL_ENV)
run("e2fsck", "-fn", root_image)
raw = File.join(WORK, "disk.raw")
File.open(raw, "wb") { |file| file.truncate(total) }
table = <<~TABLE
    label: gpt
    label-id: #{disk.fetch('diskGuid')}
    unit: sectors
    first-lba: 2048
    sector-size: 512

    start=#{esp_start}, size=#{esp_bytes / sector}, type=C12A7328-F81F-11D2-BA4B-00A0C93EC93B, uuid=#{disk.fetch('espPartuuid')}, name="EFI"
    start=#{root_start}, size=#{root_sectors}, type=0FC63DAF-8483-4772-8E79-3D69D8477DE4, uuid=#{disk.fetch('rootPartuuid')}, name="openbot-root"
TABLE
capture("sfdisk", "--no-reread", "--no-tell-kernel", "--wipe", "never", raw, stdin: table)
run("dd", "if=#{esp}", "of=#{raw}", "bs=1M", "seek=#{esp_start * sector / (1024 * 1024)}", "conv=notrunc,sparse", "status=none")
run("dd", "if=#{root_image}", "of=#{raw}", "bs=1M", "seek=#{root_start * sector / (1024 * 1024)}", "conv=notrunc,sparse", "status=none")
image = File.join(OUT, "guest-#{ARCH}.qcow2")
run("qemu-img", "convert", "-f", "raw", "-O", "qcow2", "-c", "-o", "cluster_size=65536,compression_type=zlib", raw, image)
run("qemu-img", "check", image)
info = JSON.parse(capture("qemu-img", "info", "--output=json", image))
abort "The image is not standalone." if info.key?("backing-filename") || info.dig("format-specific", "data", "data-file")

tools = %w[mmdebstrap apt dpkg gpgv gpg skopeo umoci qemu-utils e2fsprogs dosfstools mtools fdisk coreutils systemd python3 ruby curl libcap2-bin]
tool_versions = capture("dpkg-query", "-W", "-f", "${Package}\t${Version}\t${Architecture}\n", *tools)
                .lines.to_h { |line| name, version, arch = line.chomp.split("\t"); [name, "#{version} #{arch}"] }
receipt = {
    "receipt" => 1,
    "arch" => ARCH,
    "sha256" => sha256(image),
    "byteLength" => File.size(image),
    "virtualSize" => info.fetch("virtual-size"),
    "rawSha256" => sha256(raw),
    "manifestSha256" => sha256(manifest_file),
    "packagesLockSha256" => Digest::SHA256.hexdigest(lock_text),
    "recipeSha256" => sha256(recipe_file),
    "sourceDateEpoch" => EPOCH,
    "distribution" => dist.slice("id", "version", "codename", "snapshot", "mirror", "keyFingerprint", "keyringSha256"),
    "firstStage" => first_stage,
    "kernel" => KVER,
    "stockComputer" => stock.slice("image", "release", "commit", "indexDigest").merge(platform, "signature" => cosign),
    "overlay" => { "manifestSha256" => sha256(overlay_manifest_file), "files" => overlay["files"],
                   "stockComputerSha256" => overlay["stockComputerSha256"], "llvmVersion" => overlay["llvmVersion"] },
    "enabledUnits" => units,
    "setuid" => setuid,
    "buildTools" => tool_versions,
    "builtAtLocal" => Time.now.getlocal.strftime("%Y-%m-%d %-I:%M:%S %p %Z")
}
File.write(File.join(OUT, "guest-#{ARCH}.receipt.json"), JSON.pretty_generate(receipt) + "\n")
File.write(File.join(OUT, "SHA256SUMS"), "#{receipt['sha256']}  guest-#{ARCH}.qcow2\n")
FileUtils.rm_rf(WORK) unless ENV["OPENBOT_KEEP_WORK"] == "1"
say("built guest-#{ARCH}.qcow2 sha256 #{receipt['sha256']} (#{receipt['byteLength']} bytes; raw #{receipt['rawSha256']}; manifest #{receipt['manifestSha256']})")
