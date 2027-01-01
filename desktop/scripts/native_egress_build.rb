# qemu-egress, the guest's governed uplink, built from this repository's source for the Apple Silicon
# runtime. rebuild-native-mac-input.rb builds it into every input it writes, so a fix to the carrier
# can never merge while an older binary carried over from an earlier input still ships.
#
# The build is reproducible: no cgo, -trimpath, no build ID, the module's pinned dependencies only
# (-mod=readonly against go.sum). Built twice from the same commit with the same Go, the bytes match.
require "digest"
require "open3"

module NativeEgressBuild
    SOURCE = File.expand_path("../native-vnext/qemu-egress", __dir__)
    RELATIVE_SOURCE = "desktop/native-vnext/qemu-egress".freeze
    ENV_FOR = {
        "darwin-arm64" => { "GOOS" => "darwin", "GOARCH" => "arm64" },
    }.freeze

    module_function

    def git(*arguments)
        output, status = Open3.capture2("git", "-C", SOURCE, *arguments)
        abort "git #{arguments.first} failed in #{SOURCE}" unless status.success?
        output.strip
    end

    # The commit the carrier is built from. Refused when its source differs from that commit: the
    # provenance must name exactly what was built.
    def source_commit
        dirty = git("status", "--porcelain", "--untracked-files=all", "--", ".")
        abort "#{RELATIVE_SOURCE} has changes that are not committed:\n#{dirty}" unless dirty.empty?
        git("rev-parse", "HEAD")
    end

    # Builds qemu-egress for `platform` into `destination`. Returns its provenance.
    def build(destination, platform: "darwin-arm64")
        commit = source_commit
        env = ENV_FOR.fetch(platform).merge("CGO_ENABLED" => "0", "GOFLAGS" => "-mod=readonly")
        log, status = Open3.capture2e(env, "go", "build", "-trimpath", "-ldflags=-s -w -buildid=",
            "-o", destination, ".", chdir: SOURCE)
        abort "go build failed for qemu-egress:\n#{log}" unless status.success? && File.file?(destination)
        go_version, status = Open3.capture2("go", "env", "GOVERSION", chdir: SOURCE)
        abort "go env GOVERSION failed" unless status.success?
        File.chmod(0o755, destination)
        {
            "origin" => "#{RELATIVE_SOURCE} at #{commit} (go build)",
            "commit" => commit,
            "go" => go_version.strip,
            "sha256" => Digest::SHA256.file(destination).hexdigest,
        }
    end
end
