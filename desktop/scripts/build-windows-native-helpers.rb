require "base64"
require "digest"
require "fileutils"
require "json"
require "open3"
require "rubygems/package"
require "tmpdir"
require "zlib"
require_relative "native_build_pins"

# Builds the Windows x64 native helpers that the native Start path runs, the same way the
# Mac bundle builds them, into an empty output tree laid out like the bundled resources:
#   intelligence/bin/psql.exe (+ the DLLs it loads from the PostgreSQL bin directory)
#   intelligence/bin/graphile-migrate.exe     bun --compile of graphile-migrate's CLI
#   intelligence/bin/buffer-guard.exe         bun --compile of app-api's buffer-guard-main.ts
#   intelligence/bin/learning-queue-migrate.exe  bun --compile of learning-queue-migrate-main.ts
#   openbot/bin/esbuild.exe                   @esbuild/win32-x64 at the version bun.lock pins
#   computer-vm/bin/qemu-egress.exe           go build of desktop/native-vnext/qemu-egress, the
#                                             guest's governed uplink (the Mac bundle's qemu-egress)
# openbot-computer is not built: Start does not run it on Windows.
#
# Usage: ruby build-windows-native-helpers.rb INTELLIGENCE_CHECKOUT POSTGRES_BIN_DIR EMPTY_OUTPUT

BUN_TARGET = "bun-windows-x64-v#{NativeBuildPins::WINDOWS_BUN.fetch(:version)}"
LOCK = File.expand_path("../../bun.lock", __dir__)
BUN_HELPERS = {
    "intelligence/bin/graphile-migrate.exe" => "node_modules/graphile-migrate/dist/cli.js",
    "intelligence/bin/buffer-guard.exe" => "apps/app-api/src/buffer-guard-main.ts",
    "intelligence/bin/learning-queue-migrate.exe" => "apps/app-api/src/learning-queue-migrate-main.ts",
}.freeze

abort "Usage: ruby build-windows-native-helpers.rb INTELLIGENCE_CHECKOUT POSTGRES_BIN_DIR EMPTY_OUTPUT" unless ARGV.length == 3
intelligence = File.realpath(ARGV.fetch(0))
postgres_bin = File.realpath(ARGV.fetch(1))
output = File.realpath(ARGV.fetch(2))
abort "Output must be an empty directory" unless File.directory?(output) && Dir.empty?(output)

def ensure_parent(path)
    FileUtils.mkdir_p(File.dirname(path), mode: 0o755)
end

# The DLL names a PE image imports (the plain import table), lowercased.
def pe_imports(path)
    data = File.binread(path)
    abort "Not a PE image: #{path}" unless data[0, 2] == "MZ"
    pe = data[0x3c, 4].unpack1("V")
    abort "Not a PE image: #{path}" unless data[pe, 4] == "PE\0\0"
    machine, sections, = data[pe + 4, 4].unpack("vv")
    abort "Not an x64 image: #{path}" unless machine == 0x8664
    optional_size = data[pe + 20, 2].unpack1("v")
    optional = pe + 24
    abort "Not a PE32+ image: #{path}" unless data[optional, 2].unpack1("v") == 0x20b
    import_rva = data[optional + 112 + 8, 4].unpack1("V")
    table = optional + optional_size
    ranges = (0...sections).map do |index|
        header = table + index * 40
        size, address, raw_size, raw = data[header + 8, 16].unpack("VVVV")
        [address, [size, raw_size].max, raw]
    end
    offset = lambda do |rva|
        address, size, raw = ranges.find { |start, length, _raw| rva >= start && rva < start + length }
        abort "Unmapped RVA in #{path}" unless address
        rva - address + raw
    end
    return [] if import_rva.zero?

    names = []
    cursor = offset.call(import_rva)
    loop do
        descriptor = data[cursor, 20].unpack("VVVVV")
        break if descriptor.all?(&:zero?)

        name_at = offset.call(descriptor[3])
        names << data[name_at, 256].unpack1("Z*").downcase
        cursor += 20
    end
    names
end

def pinned_esbuild
    lock = File.read(LOCK)
    match = lock.match(/"@esbuild\/win32-x64": \["@esbuild\/win32-x64@([0-9.]+)", "", \{[^}]*\}, "(sha512-[A-Za-z0-9+\/=]+)"\]/)
    abort "bun.lock does not pin @esbuild/win32-x64" unless match
    [match[1], match[2]]
end

receipt = { "bun_target" => BUN_TARGET, "intelligence_commit" => nil, "files" => {} }
head, status = Open3.capture2("git", "-C", intelligence, "rev-parse", "HEAD")
abort "Cannot read the Intelligence commit" unless status.success?
receipt["intelligence_commit"] = head.strip

# 1. Bun helpers, built as the Mac payload builds them (minified standalone executables), onto the
#    official Windows Bun release verified against its pinned SHA-256, never one bun downloads itself.
bun_cache = Dir.mktmpdir("bun-windows-x64-")
at_exit { FileUtils.rm_rf(bun_cache) }
windows_bun = NativeBuildPins.windows_bun(bun_cache)
pe_imports(windows_bun) # aborts unless it is an x64 PE32+ image
receipt["bun"] = NativeBuildPins::WINDOWS_BUN.slice(:version, :url, :sha256).transform_keys(&:to_s)
BUN_HELPERS.each do |relative, entry|
    source = File.join(intelligence, entry)
    abort "Missing entry #{source}" unless File.file?(source)
    destination = File.join(output, relative)
    ensure_parent(destination)
    log, status = Open3.capture2e(
        "bun", "build", "--compile", "--minify", "--target=#{BUN_TARGET}",
        "--compile-executable-path=#{windows_bun}", source,
        "--outfile", destination, chdir: intelligence
    )
    puts log
    abort "bun build failed for #{relative}" unless status.success? && File.file?(destination)
    pe_imports(destination) # aborts unless the output is an x64 PE32+ image
end

# 2. esbuild: the official package binary, verified against the lockfile's integrity.
version, integrity = pinned_esbuild
Dir.mktmpdir("esbuild-win32-x64-") do |scratch|
    log, status = Open3.capture2e("npm", "pack", "@esbuild/win32-x64@#{version}", "--pack-destination", scratch, chdir: scratch)
    puts log
    abort "npm pack failed" unless status.success?
    tarball = Dir.glob(File.join(scratch, "*.tgz")).fetch(0)
    actual = "sha512-#{Base64.strict_encode64(Digest::SHA512.file(tarball).digest)}"
    abort "esbuild tarball integrity #{actual} does not match bun.lock #{integrity}" unless actual == integrity
    destination = File.join(output, "openbot/bin/esbuild.exe")
    ensure_parent(destination)
    found = false
    Zlib::GzipReader.open(tarball) do |gzip|
        Gem::Package::TarReader.new(gzip) do |tar|
            tar.each do |member|
                next unless member.full_name == "package/esbuild.exe"

                File.binwrite(destination, member.read)
                found = true
            end
        end
    end
    abort "The package has no esbuild.exe" unless found
    receipt["esbuild"] = { "version" => version, "integrity" => integrity }
end

# 3. psql: the pinned PostgreSQL client and the DLLs it loads from the same bin directory.
#    DLLs that are not there are Windows system DLLs or the VC runtime the server also uses.
queue = ["psql.exe"]
closure = []
until queue.empty?
    name = queue.shift
    next if closure.include?(name)

    local = Dir.children(postgres_bin).find { |child| child.downcase == name.downcase }
    next unless local

    closure << local.downcase
    pe_imports(File.join(postgres_bin, local)).each { |dll| queue << dll }
end
closure.each do |name|
    local = Dir.children(postgres_bin).find { |child| child.downcase == name }
    destination = File.join(output, "intelligence/bin", local)
    ensure_parent(destination)
    FileUtils.cp(File.join(postgres_bin, local), destination)
end
receipt["psql_closure"] = closure.sort

# 4. qemu-egress: the guest's governed uplink, the same Go program the Mac bundle carries.
EGRESS_SOURCE = File.expand_path("../native-vnext/qemu-egress", __dir__)
egress = File.join(output, "computer-vm/bin/qemu-egress.exe")
ensure_parent(egress)
log, status = Open3.capture2e(
    { "GOOS" => "windows", "GOARCH" => "amd64", "CGO_ENABLED" => "0", "GOFLAGS" => "-mod=readonly" },
    "go", "build", "-trimpath", "-ldflags=-s -w -buildid=", "-o", egress, ".", chdir: EGRESS_SOURCE
)
puts log
abort "go build failed for qemu-egress.exe" unless status.success? && File.file?(egress)
pe_imports(egress) # aborts unless the output is an x64 PE32+ image
go_version, = Open3.capture2("go", "env", "GOVERSION")
receipt["qemu_egress"] = { "go" => go_version.strip }

Dir.glob(File.join(output, "**/*")).sort.each do |path|
    next if File.directory?(path)

    executable = path.downcase.end_with?(".exe")
    File.chmod(executable ? 0o755 : 0o644, path)
    receipt["files"][path.delete_prefix("#{output}/")] = {
        "sha256" => Digest::SHA256.file(path).hexdigest,
        "bytes" => File.size(path),
        "executable" => executable,
    }
end
puts JSON.pretty_generate(receipt)
