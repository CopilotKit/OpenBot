#!/usr/bin/env ruby
# The guest a release ships, tested against that release's server, before the native Desktop is
# signed (release-guest-test.yml, which release-signing.yml's native run needs).
#
# The guest is exactly the image guest-image/pinned.json pins for ARCH: downloaded from the release
# origin by its sha256, or the file --image names (native-part-publish.yml, before it publishes
# a Guest image run's image), and refused unless its bytes have that sha256. Its Computer must be the one
# recipe.json names, by digest: the image's stock-computer.sha256 and its openbot-computer binary
# both equal recipe.json's computerSha256 for ARCH, the pin's stockComputerRelease is recipe.json's
# release, and that release is a vX.Y.Z not newer than the server's. Then, from the image itself
# (mounted read-only, nothing boots), on this real Linux kernel:
#
#   engine-prepare   engine-prepare-test.py, against the image's engine-prepare.py
#   engine-carried   engine-carried-test.py, the same, with the carried relay rules
#   engine images    engine-server-test.py: every engine image the server's container-images.json
#                    names, pulled by digest, unpacked by the image's engine-prepare.py
#   recorder relay   guest-policy-test.rb with the image's own guest-policy.bpf.o and uplink.nft:
#                    the Recorder relay and the engine relay stay refused to a Bot's shell
#
# Each prints PASS or FAIL; the exit status is 1 when any fails or cannot run.
#
# usage: sudo ruby release-guest-test.rb --arch arm64|amd64 --server vX.Y.Z --images container-images.json
#        [--image GUEST.qcow2] [--pins PATH --recipe PATH]   (--pins, --recipe: local tests only;
#        refused when CI is set)
require "digest"
require "fileutils"
require "json"
require "net/http"
require "open3"
require "optparse"
require "tmpdir"

HERE = __dir__
QEMU_GUEST = File.expand_path("../qemu-guest", HERE)
ORIGIN = "https://downloads.copilotkit.ai"
HOST_TARGETS = { "arm64" => "aarch64-apple-darwin", "amd64" => "x86_64-pc-windows-msvc" }.freeze
STABLE = /\Av\d+\.\d+\.\d+\z/
ASSETS = "usr/lib/openbot-vnext-qemu"
$stdout.sync = true

options = {}
OptionParser.new do |opts|
    opts.on("--arch ARCH") { |value| options[:arch] = value }
    opts.on("--server TAG") { |value| options[:server] = value }
    opts.on("--images PATH") { |value| options[:images] = value }
    opts.on("--image PATH") { |value| options[:image] = value }
    opts.on("--pins PATH") { |value| options[:pins] = value }
    opts.on("--recipe PATH") { |value| options[:recipe] = value }
end.parse!
if !ENV["CI"].to_s.empty? && (options[:pins] || options[:recipe])
    abort "FAIL --pins and --recipe are for local tests only; refused when CI is set"
end
arch = options[:arch].to_s
abort "FAIL --arch must be arm64 or amd64, not #{arch.inspect}" unless HOST_TARGETS.key?(arch)
server = options[:server].to_s
abort "FAIL the server #{server.inspect} is not a vX.Y.Z release" unless STABLE.match?(server)

pin = JSON.parse(File.read(options[:pins] || File.join(HERE, "pinned.json")))[arch]
abort "FAIL pinned.json pins no #{arch} guest" unless pin.is_a?(Hash) && /\A[0-9a-f]{64}\z/.match?(pin["sha256"].to_s)
stock = JSON.parse(File.read(options[:recipe] || File.join(HERE, "recipe.json"))).fetch("stockComputer")
release = stock["release"].to_s
abort "FAIL recipe.json's Computer #{release.inspect} is not a vX.Y.Z release" unless STABLE.match?(release)
unless pin["stockComputerRelease"] == release
    abort "FAIL the pinned #{arch} guest carries Computer #{pin['stockComputerRelease'].inspect}, " \
        "not the #{release} recipe.json names"
end
if Gem::Version.new(release.delete_prefix("v")) > Gem::Version.new(server.delete_prefix("v"))
    abort "FAIL the guest's Computer #{release} is newer than the server #{server}"
end
computer_sha256 = stock.dig("platforms", arch, "computerSha256").to_s

# The pinned bytes, and only them.
image = options[:image]
unless image
    image = File.join(Dir.mktmpdir("openbot-release-guest-"), "guest-#{arch}.qcow2")
    uri = URI("#{ORIGIN}/native/guest/#{HOST_TARGETS.fetch(arch)}/objects/#{pin['sha256']}.qcow2")
    Net::HTTP.start(uri.host, uri.port, use_ssl: true, open_timeout: 30, read_timeout: 120) do |http|
        http.request(Net::HTTP::Get.new(uri)) do |response|
            abort "FAIL #{uri} answered HTTP #{response.code}" unless response.code == "200"
            File.open(image, "wb") { |file| response.read_body { |chunk| file.write(chunk) } }
        end
    end
end
got = Digest::SHA256.file(image).hexdigest
abort "FAIL the guest #{got} is not the #{arch} image pinned.json pins (#{pin['sha256']})" unless got == pin["sha256"]
puts "PASS the guest is the #{arch} image pinned.json pins (#{got}), with Computer #{release}, for server #{server}"

abort "FAIL the tests need root (nbd, namespaces, nft, cgroups)" unless Process.euid.zero?
images = JSON.parse(File.read(options[:images] || abort("FAIL --images names no container-images.json")))
abort "FAIL #{options[:images]} is for #{images['version'].inspect}, not the server #{server}" unless images["version"] == server

results = []
check = lambda do |name, ok, detail = ""|
    results << ok
    puts "#{ok ? 'PASS' : 'FAIL'} #{name}#{detail.empty? ? '' : ": #{detail}"}"
end
run = lambda do |name, *command, env: {}|
    out, status = Open3.capture2e(env, *command)
    puts out
    check.(name, status.success?)
end

work = Dir.mktmpdir("openbot-release-guest-work-")
mount = File.join(work, "mount")
Dir.mkdir(mount)
device = nil
system("modprobe", "nbd", "max_part=16", exception: true)
(0..15).each do |n|
    candidate = "/dev/nbd#{n}"
    next unless File.read("/sys/block/nbd#{n}/size").to_i.zero?
    next unless system("qemu-nbd", "--read-only", "--connect=#{candidate}", image, out: File::NULL, err: File::NULL)
    device = candidate
    break
end
abort "FAIL no free nbd device" unless device
begin
    sleep 1
    system("udevadm", "settle")
    root_partition = Dir.glob("#{device}p*").max_by { |p| Open3.capture2("blockdev", "--getsize64", p).first.to_i }
    system("mount", "-o", "ro,noload", root_partition, mount, exception: true)

    # The Computer, by digest.
    sealed = File.read(File.join(mount, ASSETS, "stock-computer.sha256")).split.first.to_s
    binary = File.join(mount, "opt/openbot-managed-stock/app/bin/openbot-computer")
    actual = File.file?(binary) ? Digest::SHA256.file(binary).hexdigest : "missing"
    check.("the guest's Computer is #{release}'s by digest", sealed == computer_sha256 && actual == computer_sha256,
        "sealed #{sealed}, binary #{actual}, recipe #{computer_sha256}")

    # The image's own code, beside the tests that load it from their own folder.
    tests = File.join(work, "qemu-guest")
    Dir.mkdir(tests)
    %w[engine-prepare.py uplink.nft guest-policy.bpf.o].each do |name|
        FileUtils.cp(File.join(mount, ASSETS, name), tests)
    end
    %w[engine-prepare-test.py engine-carried-test.py engine-server-test.py guest-policy-test.rb].each do |name|
        FileUtils.cp(File.join(QEMU_GUEST, name), tests)
    end
ensure
    system("umount", mount)
    system("qemu-nbd", "--disconnect", device)
end

run.("engine-prepare", "python3", "-I", File.join(tests, "engine-prepare-test.py"))
run.("engine-carried", "python3", "-I", File.join(tests, "engine-carried-test.py"))

# Every engine image of the server, by the digest it names, for this architecture.
engines = images.fetch("images").select do |name, value|
    name.start_with?("agent-") && value["repository"] != stock["image"]
end
check.("the server names engine images", !engines.empty?, engines.keys.join(", "))
archives = engines.map do |name, value|
    archive = File.join(work, "#{name}.tar")
    # Retried as registry-retry.sh retries a registry command: a registry's passing 5xx is not a red.
    out, status = Open3.capture2e("skopeo", "copy", "--retry-times", "4", "--override-arch", arch,
        "docker://#{value.fetch('reference')}", "docker-archive:#{archive}")
    check.("pull #{name} by its digest", status.success?, status.success? ? "" : out.lines.last.to_s.strip)
    archive
end
run.("engine images", "python3", "-I", File.join(tests, "engine-server-test.py"), *archives) unless archives.empty?

run.("recorder relay", "ruby", File.join(tests, "guest-policy-test.rb"), File.join(tests, "guest-policy.bpf.c"),
    File.join(tests, "uplink.nft"), env: { "OPENBOT_BPF_OBJECT" => File.join(tests, "guest-policy.bpf.o") })

FileUtils.rm_rf(work)
puts results.all? ? "GREEN: the pinned #{arch} guest passed against #{server}" : "RED: #{results.count(false)} failed"
exit(results.all? ? 0 : 1)
