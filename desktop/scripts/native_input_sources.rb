# What a native runtime input is built from in this repository, and the check that an input was
# built from the release commit's sources. check-windows-input-carrier.rb runs it on the commit the
# input's stage-spec.json names (source_sha): every path below must be the same tree at that commit as at the release commit,
# or the input is refused and must be built again from the release commit. A dependency commit
# (Intelligence, the server) counts only as the pin recorded in one of these files, so a changed pin
# is a changed source.
#
# The Mac input is checked differently: rebuild-native-mac-input.rb builds the helper itself
# (build_helper below) and records its commit and sha256 in computer-vm/provenance.json, and
# check-mac-input-carrier.rb checks the shipped bytes against that record and HELPER at that commit.
require "digest"
require "open3"
require "rbconfig"

module NativeInputSources
    # The Intelligence commit the native input's Intelligence programs are built from.
    # archive-native-windows-sources.rb requires the Windows input's Intelligence commit to contain
    # it; check-mac-input-carrier.rb requires the Mac input's manifest.json to record it.
    INTELLIGENCE = "5512464ecaf383188e4f05dfe6fbb0d62bf0756f".freeze
    # The licence helper, intelligence/bin/operator-license.mjs: its source, and the build that
    # bundles it with the pinned Intelligence commit's licence verifier.
    HELPER = [
        "desktop/native-vnext/operator-license.ts",
        "desktop/scripts/build-native-operator-license.rb",
    ].freeze
    HELPER_FILE = "intelligence/bin/operator-license.mjs".freeze
    # The Mac input: the helper, checked at the commit computer-vm/provenance.json records for it
    # (rebuild-native-mac-input.rb builds it, as it builds the network carrier).
    MAC = HELPER
    REPO = File.expand_path("../..", __dir__)

    # Builds the helper from this checkout's committed source with build-native-operator-license.rb
    # (the Intelligence worktree must hold its pinned verifier) into `destination`. Returns its
    # provenance record. Refused when the helper's source has uncommitted changes: the record must
    # name exactly what was built.
    def self.build_helper(intelligence, bun, destination)
        dirty, status = Open3.capture2("git", "-C", REPO, "status", "--porcelain", "--untracked-files=all", "--", *HELPER)
        abort "git status failed in #{REPO}" unless status.success?
        abort "The licence helper's source has changes that are not committed:\n#{dirty}" unless dirty.empty?
        commit, status = Open3.capture2("git", "-C", REPO, "rev-parse", "HEAD")
        abort "git rev-parse failed in #{REPO}" unless status.success?
        intelligence_commit, status = Open3.capture2("git", "-C", intelligence, "rev-parse", "HEAD")
        abort "#{intelligence} is not an Intelligence git worktree" unless status.success?
        script = File.join(REPO, HELPER.last)
        log, status = Open3.capture2e(RbConfig.ruby, script, intelligence, bun, destination)
        abort "build-native-operator-license.rb failed:\n#{log}" unless status.success? && File.file?(destination)
        File.chmod(0o644, destination)
        {
            "path" => HELPER_FILE,
            "origin" => "#{HELPER.first} at #{commit.strip} (#{File.basename(script)})",
            "commit" => commit.strip,
            "intelligence_commit" => intelligence_commit.strip,
            "sha256" => Digest::SHA256.file(destination).hexdigest,
        }
    end
    # The Windows input: the helper, the network carrier (computer-vm/bin/qemu-egress.exe), the
    # input build itself, the pinned Intelligence, server and submodule commits it archives, and
    # the pgvector build record it checks.
    WINDOWS = (HELPER + [
        "desktop/native-vnext/qemu-egress",
        "desktop/scripts/build-native-windows-input.rb",
        "desktop/scripts/archive-native-windows-sources.rb",
        "desktop/scripts/native_windows_sources.rb",
        "desktop/scripts/native_input_sources.rb",
        "desktop/native-windows-pgvector-build.json",
    ]).freeze

    # Refuses (abort) unless every path in `paths` is the same at `source` as at `release`. A path
    # absent at both commits is the same. `label` names the input in the messages.
    def self.check(repo, source, release, paths, label)
        [source, release].each { |sha| abort "#{sha.inspect} is not a 40-hex commit" unless /\A[0-9a-f]{40}\z/.match?(sha) }
        [source, release].each do |commit|
            out, status = Open3.capture2e("git", "-C", repo, "rev-parse", "--verify", "--quiet", "#{commit}^{commit}")
            abort "The #{label}'s source commit #{commit} is not in this checkout: refused" unless
                status.success? && out.strip == commit
        end
        object = lambda do |commit, path|
            out, status = Open3.capture2e("git", "-C", repo, "rev-parse", "--verify", "--quiet", "#{commit}:#{path}")
            status.success? ? out.strip : nil
        end
        differing = paths.reject { |path| object.call(source, path) == object.call(release, path) }
        unless differing.empty?
            abort "The #{label} was built at #{source[0, 12]}, whose #{differing.join(', ')} " \
                  "#{differing.size == 1 ? 'is' : 'are'} not the release commit's: build the #{label} again from #{release[0, 12]}"
        end
        puts "The #{label} was built from the release commit's sources (#{paths.size} paths, at #{source[0, 12]})"
    end
end
