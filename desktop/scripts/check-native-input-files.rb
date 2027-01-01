# Checks every file of native-guest-inputs.tar before native-input-build.yml uploads it:
#
#   ruby check-native-input-files.rb TARGET TAR CACHE_DIR SERVER_CLONE
#
# From the environment: SERVER_REPOSITORY (its name, no owner) and SERVER_COMMIT.
#
# In our own files it refuses source maps and the addresses of source maps, TypeScript and Elixir
# sources, the source paths a bundler leaves as comments, and test files. Our own files are the ones
# under intelligence/ and openbot/, without the programs in OTHERS and without node_modules, but for
# our packages there that npm does not have. In every file it refuses the server repository's name
# and commit, internal host names, AWS account numbers, private keys and tokens. It also refuses an
# archive inside the input, an entry that is no plain file, and a name the tar holds twice, because
# their bytes would not be checked.
#
# A program Bun compiled holds all of Bun, and Bun has some of these texts itself. A text counts as
# Bun's own only when the official Bun of the same version and platform holds the same bytes with the
# same 64 bytes on each side. A few texts of public libraries pass too (LIBRARY_HOST, LIBRARY_KEYS and
# BROWSER_PROGRAM).
#
# The log is public: it gets each rule's name and how many files broke it, never a path or a text, and
# how often each exception for a public library was used.
require "digest"
require "find"
require "open3"
require "tmpdir"
require_relative "native_build_pins"
require_relative "native_windows_sources"

module NativeInputFiles
    PROFILE = "embedded-postgres/".freeze
    # The Bun each folder's programs are compiled with, per target.
    BUN_VERSIONS = { "intelligence" => "1.4.4", "openbot" => "1.4.5" }.freeze
    BUNS = {
        "aarch64-apple-darwin" => {
            "1.4.4" => ["https://github.com/oven-sh/bun/releases/download/bun-v1.4.4/bun-darwin-aarch64.zip",
                        "c240d7f0ccb90c263a849fcdb09b7ee62630d921348ed6aafda86b9d577bc510", "bun-darwin-aarch64/bun"],
            "1.4.5" => ["https://github.com/oven-sh/bun/releases/download/bun-v1.4.5/bun-darwin-aarch64.zip",
                        "b5d6bc2e13caf14e57c89661e89efd073ff16165b41bfe43882616410609cd10", "bun-darwin-aarch64/bun"],
        },
        "x86_64-pc-windows-msvc" => %w[1.4.4 1.4.5].to_h do |version|
            [version, WINDOWS_SOURCES.fetch("bun-#{version}-windows").values_at(:url, :digest, :member)]
        end,
    }.freeze
    # Programs of others beside ours, each pinned where it is taken in.
    OTHERS = %w[intelligence/bin/psql openbot/bin/rustfs openbot/bin/esbuild].freeze
    # Our packages that npm has, with the same files.
    PUBLIC_PACKAGES = %w[@copilotkit/shared @copilotkit/phoenix-channels].freeze
    CONTEXT = 64

    # Texts of public libraries that a rule would refuse; report() counts each use.
    # The cloud metadata host name @better-auth/core refuses requests to. It passes as a whole name
    # only, and only while the version the server's bun.lock pins has it in this file.
    LIBRARY = "@better-auth/core".freeze
    LIBRARY_FILE = "package/dist/utils/host.mjs".freeze
    LIBRARY_HOST = "instance-data.ec2.internal".freeze
    LIBRARY_HOST_ALONE = /(?<![A-Za-z0-9._-])#{Regexp.escape(LIBRARY_HOST)}(?![A-Za-z0-9._-])/n
    # GnuTLS's own test keys, in the file QEMU's Windows installer carries (native_windows_sources.rb
    # pins the installer): this path with these bytes.
    LIBRARY_KEYS = {
        "computer-vm/bin/libgnutls-30.dll" => "c23b58ed59f07452f40c27db4f29168586b56db63ec66ac3da105a541b2885c1",
    }.freeze

    # playwright-core's own texts in the Computer's program, the only file they pass in, and only while
    # the version agent-computer/bun.lock pins has them in these files: a source path that is one of
    # its paths, whole, and the expression it reads other pages' source map addresses with.
    BROWSER_PROGRAM = "openbot/bin/openbot-computer".freeze
    BROWSER_FILES = %w[package/lib/coreBundle.js package/lib/utilsBundle.js].freeze
    MAP_EXPRESSION = %q{/(?:\/\/[@#][\s]*sourceMappingURL=([^\s'"]+)[\s]*$)|} \
        '(?:\/\*[@#][\s]*sourceMappingURL=([^\s*\'"]+)[\s]*(?:\*\/)[\s]*$)/mg'.b.freeze

    SOURCE_NAME = /(?<!\.d)\.(?:[mc]?ts|tsx|exs?|eex|heex)\z/
    TEST_NAME = %r{\.(?:spec|test)\.[^/]+\z}
    # Bun's own form of a map has no address, but ends the bundle with a debugId.
    SOURCE_MAP = %r{sourceMappingURL=|//# debugId=}n
    # Bun names each file it puts into a program under /$bunfs/.
    SOURCE_IN_PROGRAM = %r{/\$bunfs/[\w./@-]+(?<!\.d)\.(?:[mc]?ts|tsx)\b}n
    SOURCE_PATH = %r{(?://|/\*)\s*(?:\.\./)*(?:apps|libs|packages|src)/[\w./@-]+\.(?:[mc]?[jt]sx?|md)\b}n
    ANYWHERE = {
        "an internal host name" => /[a-z0-9]\.(?:svc\.cluster\.local|(?:rds|elb)\.amazonaws\.com|(?:compute|ec2)\.internal)\b/n,
        "an AWS account number" => /arn:aws[\w-]*:[\w-]*:[\w-]*:\d{12}\b|\b\d{12}\.dkr\.ecr\./n,
        "a private key" => %r{-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----(?:\s|\\[nr])*[A-Za-z0-9+/=]{40}}n,
        "a token" => /\b(?:gh[pousr]_[A-Za-z0-9]{36}|github_pat_\w{60,}|xox[abprs]-[\w-]{20,}|A[KS]IA[0-9A-Z]{16}|sk-ant-[\w-]{30,}|sk-(?:proj-)?[A-Za-z0-9]{40,}|npm_[A-Za-z0-9]{36})\b/n,
    }.freeze
    # gzip, zip, zstd, xz, bzip2 and 7z by their first bytes, and tar by its mark at byte 257.
    ARCHIVE = /\A(?:\x1f\x8b|PK\x03\x04|\x28\xb5\x2f\xfd|\xfd7zXZ|BZh\d|7z\xbc\xaf|.{257}ustar)/mn

    module_function

    def ours?(name)
        return false unless name.start_with?("intelligence/", "openbot/")

        package = name[%r{.*/node_modules/((?:@[^/]+/)?[^/]+)/}, 1]
        return package.start_with?("@cpki/", "@copilotkit/") && !PUBLIC_PACKAGES.include?(package) if package

        !OTHERS.include?(name.delete_suffix(".exe"))
    end

    # Whether `bytes` hold `pattern` somewhere the unmodified Bun does not, and `library` does not know.
    def outside_bun?(bytes, pattern, bun, library = nil)
        from = 0
        while (match = pattern.match(bytes, from))
            start = [match.begin(0) - CONTEXT, 0].max
            return true unless bun.include?(bytes.byteslice(start, match.end(0) + CONTEXT - start)) || library&.call(match)

            from = match.end(0)
        end
        false
    end

    # Whether `bytes` break `rule` apart from the exceptions above, whose uses go into `allowed`.
    def breaks?(rule, pattern, name, bytes, library, keys, allowed)
        return true if pattern.match?(name.b)
        return false unless pattern.match?(bytes)

        if rule == "an internal host name" && LIBRARY_HOST_ALONE.match?(library.b)
            rest = bytes.gsub(LIBRARY_HOST_ALONE, "")
            uses = bytes.scan(LIBRARY_HOST_ALONE).size
            allowed["the metadata host name of #{LIBRARY}"] += uses if uses.positive?
            return pattern.match?(rest)
        end
        if rule == "a private key" && keys[name] == Digest::SHA256.hexdigest(bytes)
            allowed["the test keys of #{File.basename(name)}"] += bytes.scan(pattern).size
            return false
        end
        true
    end

    # Whether a hit in the Computer's program is playwright-core's own text (above).
    def browser_text?(bytes, match, browser)
        return browser.scan(SOURCE_PATH).include?(match[0]) unless match[0] == "sourceMappingURL="
        return false unless browser.include?(MAP_EXPRESSION)

        MAP_EXPRESSION.enum_for(:scan, match[0]).any? do
            start = match.begin(0) - Regexp.last_match.begin(0)
            start >= 0 && bytes.byteslice(start, MAP_EXPRESSION.bytesize) == MAP_EXPRESSION
        end
    end

    # The rules a file of ours breaks. `bun` is the unmodified Bun's bytes, `browser` BROWSER_FILES' text.
    def own_rules(name, bytes, bun, browser = "", allowed = Hash.new(0))
        library = lambda do |match|
            next false unless name == BROWSER_PROGRAM && browser_text?(bytes, match, browser.b)

            allowed["playwright-core's own #{match[0] == 'sourceMappingURL=' ? 'source map expression' : 'source paths'}"] += 1
        end
        rules = []
        rules << "a source map" if name.end_with?(".map") || outside_bun?(bytes, SOURCE_MAP, bun, library)
        rules << "a source file" if SOURCE_NAME.match?(name) || outside_bun?(bytes, SOURCE_IN_PROGRAM, bun)
        rules << "a source path" if !name.end_with?(".md") && outside_bun?(bytes, SOURCE_PATH, bun, library)
        rules << "a test file" if TEST_NAME.match?(name)
        rules
    end

    # Checks the tar. `buns` has the unmodified Bun's path for intelligence and openbot, `library` the
    # text of LIBRARY_FILE, `browser` that of BROWSER_FILES. Returns the number of files, the number of
    # ours in each folder, how many files broke each rule, and how often each exception was used.
    def check(tar, repository:, commit:, buns:, library: "", browser: "", keys: LIBRARY_KEYS)
        raise ArgumentError, "no server repository" if repository.to_s.empty?
        raise ArgumentError, "no server commit" unless /\A[0-9a-f]{40}\z/.match?(commit.to_s)

        anywhere = ANYWHERE.merge("the server repository's name" => /#{Regexp.escape(repository)}/ni,
            "the server commit" => /#{commit[0, 12]}/n)
        bun = buns.transform_values { |path| File.binread(path) }
        broken = Hash.new(0)
        allowed = Hash.new(0)
        ours = buns.keys.to_h { |folder| [folder, 0] }
        total = 0
        Dir.mktmpdir("native-input-files-") do |tree|
            names, status = Open3.capture2("tar", "-tf", tar)
            raise "the tar can't be read" unless status.success?
            _output, status = Open3.capture2e("tar", "-xf", tar, "-C", tree)
            raise "the tar can't be unpacked" unless status.success?

            Find.find(tree) do |path|
                kind = File.lstat(path)
                next if kind.directory?

                total += 1
                next broken["an entry that is no plain file"] += 1 unless kind.file?

                name = path.delete_prefix("#{tree}/").delete_prefix(PROFILE)
                bytes = File.binread(path)
                rules = anywhere.select { |rule, pattern| breaks?(rule, pattern, name, bytes, library, keys, allowed) }.keys
                rules << "an archive inside" if ARCHIVE.match?(bytes)
                if ours?(name)
                    folder = name[%r{\A[^/]+}]
                    ours[folder] += 1
                    rules += own_rules(name, bytes, bun.fetch(folder), browser, allowed)
                end
                rules.each { |rule| broken[rule] += 1 }
            end
            listed = names.lines.count { |line| !line.end_with?("/\n") }
            broken["a name the tar holds twice"] = listed - total if listed != total
        end
        ours.each_value { |count| broken["a folder with no file of ours"] += 1 if count.zero? }
        { files: total, ours: ours, broken: broken, allowed: allowed }
    end

    # What the log gets.
    def report(result)
        lines = ["Checked #{result[:files]} files, #{result[:ours].values.sum} of them ours"]
        lines += result[:allowed].sort.map { |text, count| "Allowed: #{text} (#{count})" }
        lines + result[:broken].sort.map { |rule, count| "::error::Refused: #{rule} (#{count})" }
    end

    # The text of `files` in the npm package `name`, at the version and sha512 that `lock` (a bun.lock)
    # pins at `commit` in the clone `server`.
    def fetch_library(server, commit, cache, lock, name, files)
        text, status = Open3.capture2("git", "-C", server, "show", "#{commit}:#{lock}")
        raise "the server's #{lock} can't be read" unless status.success?
        pins = text.scan(/^\s*"#{name}": \["#{name}@(\d+\.\d+\.\d+)".*"(sha512-[A-Za-z0-9+\/=]+)"\],?$/).uniq
        raise "the server's #{lock} pins no single #{name}" unless pins.size == 1

        version, integrity = pins.first
        base = "#{File.basename(name)}-#{version}.tgz"
        archive = File.join(cache, "#{name.tr('@/', '--')}-#{version}.tgz")
        NativeBuildPins.fetch_locked("https://registry.npmjs.org/#{name}/-/#{base}", integrity, archive)
        files.map do |file|
            part, status = Open3.capture2("tar", "-xzOf", archive, file, binmode: true)
            raise "#{name} #{version} has no #{file}" unless status.success?
            part
        end.join("\n")
    end

    def fetch_buns(target, cache)
        BUN_VERSIONS.transform_values do |version|
            url, sha256, member = BUNS.fetch(target).fetch(version)
            zip = NativeBuildPins.fetch_pinned(url, sha256, File.join(cache, "bun-#{version}-#{File.basename(url)}"))
            folder = File.join(cache, "bun-#{version}-#{target}")
            _output, status = Open3.capture2e("unzip", "-q", "-o", zip, member, "-d", folder)
            raise "Bun #{version} can't be unpacked" unless status.success?

            File.join(folder, member)
        end
    end
end

if $PROGRAM_NAME == __FILE__
    target, tar, cache, server = ARGV
    abort "Usage: ruby check-native-input-files.rb TARGET TAR CACHE_DIR SERVER_CLONE" unless server
    begin
        result = NativeInputFiles.check(tar, repository: ENV.fetch("SERVER_REPOSITORY"), commit: ENV.fetch("SERVER_COMMIT"),
            buns: NativeInputFiles.fetch_buns(target, cache),
            library: NativeInputFiles.fetch_library(server, ENV.fetch("SERVER_COMMIT"), cache, "bun.lock",
                NativeInputFiles::LIBRARY, [NativeInputFiles::LIBRARY_FILE]),
            browser: NativeInputFiles.fetch_library(server, ENV.fetch("SERVER_COMMIT"), cache, "agent-computer/bun.lock",
                "playwright-core", NativeInputFiles::BROWSER_FILES))
    rescue StandardError => error
        # Its message can hold a path.
        abort "::error::The input could not be checked (#{error.class})"
    end
    puts NativeInputFiles.report(result)
    exit(result[:broken].empty?)
end
