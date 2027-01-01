# What a native runtime input is built from in this repository, and the check that an input was
# built from the release commit's sources. check-windows-input-carrier.rb runs it on the commit the
# input's stage-spec.json names (source_sha): every path below must be the same tree at that commit as at the release commit,
# or the input is refused and must be built again from the release commit. The server commits an
# input needs are pinned in this file, so a changed pin is a changed source. The Intelligence commit
# is given to the build (native-input-build.yml); the approved input's bytes are pinned by
# desktop/native-runtime-inputs.json.
#
# The Mac input is checked differently: rebuild-native-mac-input.rb builds the helper itself
# (build_helper below) and records its commit and sha256 in computer-vm/provenance.json, and
# check-mac-input-carrier.rb checks the shipped bytes against that record and HELPER at that commit.
require "digest"
require "open3"
require "rbconfig"

module NativeInputSources
    # The backend commits the native server (openbot/bin/openbot) needs, each with what it brings.
    # archive-native-windows-sources.rb and rebuild-native-mac-input.rb require the backend commit
    # to contain each one; check-mac-input-carrier.rb requires the Mac input's provenance.json to
    # record each one.
    BACKEND = {
        "47b8d86552f606443f751f7ec67e8dc9ea15c8a7" => "the LangGraph engine under native, and a moved Bot keeps its engine",
        "b7ee2250b9f11efc1113649e0b04b295430e7439" => "the server settings native's server is started with",
        "55d4c965f7ded33bcbbb938dff37a76ffbb05617" => "the 1.3.3 server",
        "d6be394ff76a62f2a950aead8469f246f796e4ef" => "native's server as merged: the navigation-only switch it is started with, and the move from the earlier OpenBot with its import",
        "6d3111dcbd850650a678fbe8de5502647c419986" => "the move records each moved row's fingerprint",
    }.freeze
    # The sources whose repository is public. The input is a public artifact, so its records name
    # these commits only.
    PUBLIC_SOURCES = %w[openbot backend-openbot].freeze
    # manifest.json's intelligence_commit: git's null id, no commit. The Mac build refuses parts and
    # a checkout of different Intelligence commits; the Windows build has one archive for both.
    UNRECORDED = ("0" * 40).freeze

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
        script = File.join(REPO, HELPER.last)
        log, status = Open3.capture2e(RbConfig.ruby, script, intelligence, bun, destination)
        abort "build-native-operator-license.rb failed:\n#{log}" unless status.success? && File.file?(destination)
        File.chmod(0o644, destination)
        {
            "path" => HELPER_FILE,
            "origin" => "#{HELPER.first} at #{commit.strip} (#{File.basename(script)})",
            "commit" => commit.strip,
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

    # Refuses (abort) unless `commit` in the backend clone `repo` contains every BACKEND commit, by
    # git ancestry. Returns its record for provenance.json: the commits checked.
    def self.check_backend(repo, commit)
        full, status = Open3.capture2e("git", "-C", repo, "rev-parse", "--verify", "#{commit}^{commit}")
        abort "git rev-parse #{commit} in #{repo} failed: #{full.strip}" unless status.success?
        full = full.strip
        BACKEND.each do |required, why|
            abort "backend #{full[0, 12]} does not contain #{required[0, 12]} (#{why})" unless
                system("git", "-C", repo, "merge-base", "--is-ancestor", required, full, out: File::NULL, err: File::NULL)
        end
        { "contains" => BACKEND.keys }
    end

    # Refuses (abort) unless `commit` in the Intelligence clone `repo` contains `required`, by git
    # ancestry. Both are full commits.
    def self.check_intelligence(repo, commit, required)
        [commit, required].each { |sha| abort "#{sha.inspect} is not a 40-hex commit" unless /\A[0-9a-f]{40}\z/.match?(sha) }
        abort "intelligence #{commit[0, 12]} does not contain the required #{required[0, 12]}" unless
            system("git", "-C", repo, "merge-base", "--is-ancestor", required, commit, out: File::NULL, err: File::NULL)
    end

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
