require "digest"
require "find"
require "json"

# The native resource tree's manifest and inventory checks, shared by stage-native-guest-pilot.rb
# and build-native-runtime.rb.

MANIFEST = "manifest.json"
GUEST = "computer-vm/base.qcow2"
POLICY = "computer-vm/guest-delivery.json"
PROFILE = "embedded-postgres"
SHA256 = /\A[0-9a-f]{64}\z/
# Each host target's thin profile. The Mac bundled tree carries the guest, which staging moves out.
# The Windows installer can never carry it (NSIS refuses a file that large), so its bundled tree
# may leave it out; when it is there, staging moves it out the same way.
# The Windows profile also names the helpers native Start runs (psql, Graphile Migrate, the buffer
# guard, the Learning queue migration, esbuild and the guest's qemu-egress uplink;
# build-windows-native-helpers.rb builds them). It needs no openbot-computer: Windows runs the
# managed guest.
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
            computer-vm/bin/qemu-egress.exe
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

MANIFEST_KEYS = %w[files intelligence_commit provider target version].freeze
# A built runtime's manifest also names the web app and the artifacts kit: the commit they were built
# from and each tree's digest (native_app_build.rb). An input's may name them or not;
# build-native-runtime.rb writes them anew.
APP_KEYS = %w[app_commit app_dist_tree_sha256 artifacts_kit_tree_sha256].freeze

def verify_manifest(bytes)
    manifest = JSON.parse(bytes)
    profile = manifest.is_a?(Hash) && PROFILES[manifest["target"]]
    keys = manifest.is_a?(Hash) ? manifest.keys.sort : []
    abort "Expected an embedded PostgreSQL v1 resource manifest for a supported host target" unless
        profile &&
        (keys == MANIFEST_KEYS || keys == (MANIFEST_KEYS + APP_KEYS).sort) &&
        manifest["version"].eql?(1) && manifest["provider"] == PROFILE &&
        /\A[0-9a-f]{40}\z/.match?(manifest["intelligence_commit"].to_s) &&
        manifest["files"].is_a?(Hash)
    if keys.include?("app_commit")
        abort "The manifest's app_commit must be a full 40-digit commit" unless
            /\A[0-9a-f]{40}\z/.match?(manifest["app_commit"].to_s)
        APP_KEYS.drop(1).each do |field|
            abort "The manifest's #{field} must be a SHA-256" unless SHA256.match?(manifest[field].to_s)
        end
    end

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
