require "digest"
require "find"
require "json"
require "tmpdir"

MANIFEST = "manifest.json"
GUEST = "computer-vm/base.qcow2"
POLICY = "computer-vm/guest-delivery.json"
PROFILE = "embedded-postgres"
SHA256 = /\A[0-9a-f]{64}\z/
# Each host target's thin profile. The Mac bundled tree carries the guest, which staging moves out.
# The Windows installer can never carry it (NSIS refuses a file that large), so its bundled tree
# may leave it out; when it is there, staging moves it out the same way.
# The Windows profile also names the helpers native Start runs (psql, Graphile Migrate, the buffer
# guard, the Learning queue migration and esbuild; build-windows-native-helpers.rb builds them).
# It needs no openbot-computer or qemu-egress: Windows runs the managed guest and holds its uplink
# in-process.
PROFILES = {
    "aarch64-apple-darwin" => {
        executables: %w[
            computer-vm/bin/qemu-system-aarch64
            computer-vm/bin/qemu-img
            database/bin/postgres
            intelligence/bin/intelligence-api
            openbot/bin/openbot
        ],
        data: %w[computer-vm/share/edk2-aarch64-code.fd computer-vm/share/edk2-arm-vars.fd],
        guest_required: true,
    },
    "x86_64-pc-windows-msvc" => {
        executables: %w[
            computer-vm/bin/qemu-system-x86_64.exe
            computer-vm/bin/qemu-img.exe
            database/bin/postgres.exe
            intelligence/bin/intelligence-api.exe
            openbot/bin/openbot.exe
            intelligence/bin/psql.exe
            intelligence/bin/graphile-migrate.exe
            intelligence/bin/buffer-guard.exe
            intelligence/bin/learning-queue-migrate.exe
            openbot/bin/esbuild.exe
        ],
        data: %w[computer-vm/share/edk2-x86_64-code.fd computer-vm/share/edk2-i386-vars.fd],
        guest_required: false,
    },
}.freeze

def read_pinned(path, pin, label)
    abort "Expected a regular #{label} file: #{path}" unless File.lstat(path).file?
    bytes = File.binread(path)
    abort "The #{label} does not match the approved SHA-256" unless Digest::SHA256.hexdigest(bytes) == pin
    bytes
end

def verify_manifest(bytes)
    manifest = JSON.parse(bytes)
    profile = manifest.is_a?(Hash) && PROFILES[manifest["target"]]
    abort "Expected an embedded PostgreSQL v1 resource manifest for a supported host target" unless
        profile &&
        manifest.keys.sort == %w[files intelligence_commit provider target version] &&
        manifest["version"].eql?(1) && manifest["provider"] == PROFILE &&
        /\A[0-9a-f]{40}\z/.match?(manifest["intelligence_commit"].to_s) &&
        manifest["files"].is_a?(Hash)

    files = manifest.fetch("files")
    abort "The bundled manifest already names a guest policy" if files.key?(POLICY)
    files.each do |path, record|
        abort "Invalid manifest resource record for #{path}" unless record.is_a?(Hash) &&
            record.keys.sort == %w[executable sha256] &&
            [true, false].include?(record["executable"]) &&
            SHA256.match?(record["sha256"].to_s)
    end
    profile.fetch(:executables).each do |path|
        abort "Missing required executable #{path}" unless files.dig(path, "executable") == true
    end
    data = profile.fetch(:data)
    data += [GUEST] if profile.fetch(:guest_required) || files.key?(GUEST)
    data.each do |path|
        abort "Missing required resource #{path}" unless files.dig(path, "executable") == false
    end
    manifest
end

def verify_inventory(directory, records)
    inventory = {}
    Find.find(directory) do |path|
        metadata = File.lstat(path)
        next if metadata.directory?

        relative = path.delete_prefix("#{directory}/")
        abort "Expected a regular resource: #{relative}" unless metadata.file?
        next if relative == MANIFEST

        record = records[relative]
        abort "Undeclared resource: #{relative}" unless record
        mode = metadata.mode & 0o777
        if record.fetch("executable") && (mode & 0o100).zero?
            abort "Resource is not executable by its owner: #{relative}"
        end
        unless Digest::SHA256.file(path).hexdigest == record.fetch("sha256")
            abort "Resource SHA-256 mismatch: #{relative}"
        end
        inventory[relative] = [metadata.size, mode]
    end

    missing = records.keys - inventory.keys
    abort "Missing resource: #{missing.first}" unless missing.empty?
    inventory
end

unless ARGV.length == 5 && SHA256.match?(ARGV[1]) && SHA256.match?(ARGV[3])
    abort "Usage: ruby stage-native-guest-pilot.rb BUNDLED_RESOURCES MANIFEST_SHA256 POLICY_FILE POLICY_SHA256 EMPTY_PRIVATE_OUTPUT"
end

source = File.realpath(ARGV.fetch(0))
manifest_pin = ARGV.fetch(1)
policy_path = ARGV.fetch(2)
policy_pin = ARGV.fetch(3)
output = File.realpath(ARGV.fetch(4))
output_metadata = File.stat(output)
unless output_metadata.directory? && output_metadata.uid == Process.euid &&
    (output_metadata.mode & 0o077).zero? && Dir.empty?(output)
    abort "Staging output must be an empty owner-only directory"
end
if output == source || output.start_with?("#{source}/")
    abort "Staging output must be outside the bundled resource tree"
end

bundled_manifest_bytes = read_pinned(File.join(source, MANIFEST), manifest_pin, "bundled manifest")
manifest = verify_manifest(bundled_manifest_bytes)
bundled_records = manifest.fetch("files")
policy_bytes = read_pinned(policy_path, policy_pin, "guest policy")
bundled_guest = bundled_records.key?(GUEST)
thin_records = bundled_records.reject { |path, _record| path == GUEST }
thin_records[POLICY] = { "sha256" => policy_pin, "executable" => false }
thin_manifest_bytes = JSON.pretty_generate(manifest.merge("files" => thin_records.sort.to_h)) + "\n"

File.umask(0o077)
Dir.mktmpdir(".stage-native-guest-", output) do |temporary|
    pair = File.join(temporary, "paired")
    Dir.mkdir(pair)
    %w[bundled thin guest-assets].each { |name| Dir.mkdir(File.join(pair, name)) }
    bundled = File.join(pair, "bundled", PROFILE)
    thin = File.join(pair, "thin", PROFILE)
    system("/bin/cp", "-cRp", source, bundled, exception: true)
    read_pinned(File.join(bundled, MANIFEST), manifest_pin, "staged bundled manifest")
    bundled_inventory = verify_inventory(bundled, bundled_records)

    system("/bin/cp", "-cRp", bundled, thin, exception: true)
    guest_pin = nil
    guest_bytes = nil
    if bundled_guest
        guest = File.join(pair, "guest-assets", "base.qcow2")
        File.rename(File.join(thin, GUEST), guest)
        File.chmod(0o400, guest)
        guest_pin = bundled_records.fetch(GUEST).fetch("sha256")
        guest_bytes = bundled_inventory.fetch(GUEST).first
        unless File.size(guest) == guest_bytes && Digest::SHA256.file(guest).hexdigest == guest_pin
            abort "The separate guest does not match the bundled resource"
        end
    end
    File.binwrite(File.join(thin, POLICY), policy_bytes)
    File.chmod(0o644, File.join(thin, POLICY))
    File.binwrite(File.join(thin, MANIFEST), thin_manifest_bytes)
    thin_inventory = verify_inventory(thin, thin_records)
    unless thin_inventory.reject { |path, _entry| path == POLICY } ==
        bundled_inventory.reject { |path, _entry| path == GUEST }
        abort "Retained resource sizes or modes changed"
    end

    receipt = {
        "target" => manifest.fetch("target"),
        "provider" => PROFILE,
        "bundled_manifest_sha256" => manifest_pin,
        "thin_manifest_sha256" => Digest::SHA256.hexdigest(thin_manifest_bytes),
        "policy_sha256" => policy_pin,
        "guest_sha256" => guest_pin,
        "guest_bytes" => guest_bytes,
        "bundled_resource_count" => bundled_inventory.size,
        "thin_resource_count" => thin_inventory.size,
        "bundled_logical_bytes" => bundled_inventory.values.sum(&:first) + bundled_manifest_bytes.bytesize,
        "thin_logical_bytes" => thin_inventory.values.sum(&:first) + thin_manifest_bytes.bytesize,
        "removed" => bundled_guest ? [GUEST] : [],
        "added" => [POLICY],
    }
    receipt_bytes = JSON.pretty_generate(receipt) + "\n"
    File.binwrite(File.join(pair, "receipt.json"), receipt_bytes)
    File.rename(pair, File.join(output, "paired"))
    puts receipt_bytes
end
