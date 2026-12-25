# What a native runtime input is built from in this repository, and the check that an input was
# built from the release commit's sources. check-mac-input-carrier.rb and
# check-windows-input-carrier.rb run it on the commit the input's stage-spec.json names
# (source_sha): every path below must be the same tree at that commit as at the release commit,
# or the input is refused and must be built again from the release commit. A dependency commit
# (Intelligence, the server) counts only as the pin recorded in one of these files, so a changed pin
# is a changed source.
require "open3"

module NativeInputSources
    # The licence helper, intelligence/bin/operator-license.mjs: its source, and the build that
    # bundles it with the pinned Intelligence commit's licence verifier.
    HELPER = [
        "desktop/native-vnext/operator-license.ts",
        "desktop/scripts/build-native-operator-license.rb",
    ].freeze
    # The Mac input: the helper. Its network carrier is checked against the commit its
    # computer-vm/provenance.json records (rebuild-native-mac-input.rb builds it).
    MAC = HELPER
    # The Windows input: the helper, the network carrier (computer-vm/bin/qemu-egress.exe), the
    # input build itself, the pinned Intelligence, server and submodule commits it archives, and
    # the pgvector build record it checks.
    WINDOWS = (HELPER + [
        "desktop/native-vnext/qemu-egress",
        "desktop/scripts/build-native-windows-input.rb",
        "desktop/scripts/archive-native-windows-sources.rb",
        "desktop/scripts/native_windows_sources.rb",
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
