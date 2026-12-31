# Builds the whole Windows x64 native input (the bundled resource tree build-native-runtime.rb
# takes for x86_64-pc-windows-msvc) from pinned commits and pinned upstream releases, on Linux x64:
#
#   ruby build-native-windows-input.rb --sources DIR --cache DIR --out DIR
#
# --sources is archive-native-windows-sources.rb's output: git archives of the OpenBot commit (this
# script's own), the server's commit, the OpenBot commit its `openbot` submodule pins, and the
# Intelligence commit, with its sources.json. Each archive must carry the commit sources.json names
# (`git get-tar-commit-id`) and its SHA-256. Nothing else of this machine's ships.
#
#   database/      PostgreSQL 18.7, EDB's official Windows x64 binaries: bin/, lib/ (the server's
#                  modules, pg_trgm and pg_stat_statements with them) and share/.
#   computer-vm/   QEMU 10.2.0 for Windows (qemu.weilnetz.de): qemu-system-x86_64.exe and qemu-img.exe
#                  (their expired Authenticode signature removed, by pinned SHA-256: the signing job
#                  signs them) with the DLLs they load, the x86_64 UEFI firmware; qemu-egress.exe built from this
#                  repository (go build); the guest policy marker. No guest: the Windows input
#                  carries none (staging fetches it).
#   intelligence/  as the Intelligence part (scripts/native-bundle/build-intelligence-part.rb in
#                  Intelligence) and build-windows-native-helpers.rb build it, for bun-windows-x64:
#                  intelligence-api, buffer-guard, learning-queue-migrate and graphile-migrate,
#                  compiled on the official Bun 1.4.4 for Windows; worker-child-main.mjs, the Learning
#                  agent, check-applied-migrations.mjs; operator-license.mjs (this repository's helper
#                  with the commit's licence verifier); bun.exe; the commit's migrations and the
#                  migrate.sh made from its docker-entrypoint.sh; psql.exe and its DLLs from database/.
#   openbot/       as the backend part (as the server builds it)
#                  builds it, from the commits its Dockerfile builds: openbot.exe compiled on the
#                  official Bun 1.4.5 for Windows, the page compiler's worker, the artifacts bucket
#                  script, esbuild.exe (@esbuild/win32-x64 at server/package.json's version, by the
#                  lockfile's integrity), the web app, the artifacts kit and the copied data files;
#                  rustfs.exe from RustFS 1.0.7's Windows release. No openbot-computer: Windows runs
#                  the managed guest.
#
# Every download is pinned and checked against its publisher's sums (native_windows_sources.rb)
# before it is used. A program cross-compiled for Windows cannot run here, so where the Mac parts
# run a built program (its Bun version, `openbot release`, `cedar-check`), this runs the same source
# built for Linux on the same Bun, and checks each Windows program is an x64 PE carrying a Bun
# module graph (its .bun section).
#
# Writes OUT/embedded-postgres/ (with manifest.json and bundle-sources.json), OUT/stage-spec.json,
# OUT/native-guest-inputs.tar (both, as native-part-publish.yml unpacks the approved input) and
# OUT/receipt.json. CACHE keeps downloads between runs.
require "base64"
require "digest"
require "etc"
require "fileutils"
require "find"
require "json"
require "open3"
require "optparse"
require "tmpdir"
require_relative "native_input_sources"
require_relative "native_runtime_inventory"
require_relative "native_windows_sources"

TARGET = "x86_64-pc-windows-msvc"
BUN_TARGET = "bun-windows-x64"
PNPM = "pnpm@9.15.9"
MARKER = { "computer-vm/guest-policy-runtime" => "stock-qemu-egress-v1\n" }.freeze
# The licence verifier's keystore variables compiled out: the backend's Dockerfile spells it with
# ":", the Intelligence part with "=".
NO_TRUST_OVERRIDE = ["--define", 'process.env.BAKED_LICENSE_KEYS_JSON:""',
    "--define", 'process.env.BAKED_MASTER_PUBLIC_KEY:""'].freeze
INTELLIGENCE_NO_TRUST_OVERRIDE = ["--define", 'process.env.BAKED_LICENSE_KEYS_JSON=""',
    "--define", 'process.env.BAKED_MASTER_PUBLIC_KEY=""'].freeze
TRUST_OVERRIDES = %w[BAKED_LICENSE_KEYS_JSON BAKED_MASTER_PUBLIC_KEY].freeze
COMPILE = ["--compile", "--minify", "--target=#{BUN_TARGET}", "--no-compile-autoload-dotenv",
    "--no-compile-autoload-bunfig"].freeze
HELPER_ENTRY = "desktop/native-vnext/operator-license.ts"
# The server's entry points in its checkout: the server, and the programs it runs beside it.
SERVER_ENTRY = File.join("server", "src", "openbot.ts")
SERVER_PROGRAMS = {
    "openbot/bin/openbot-artifacts-compiler.mjs" => File.join("server", "src", "artifacts", "compile", "worker.ts"),
    "openbot/bin/artifacts-bucket.mjs" => File.join("server", "scripts", "artifacts-bucket.ts"),
}.freeze
# What the backend part copies unchanged (as the server's own rules say).
BACKEND_COPIED = {
    "openbot/shared/model-providers.json" => "openbot/engine/model-providers.json",
    "server/drizzle" => "openbot/server/drizzle",
    "openbot/examples/fintech" => "openbot/examples/fintech",
    "openbot/examples/personal" => "openbot/examples/personal",
    "openbot/README.md" => "openbot/openbot-docs/README.md",
    "openbot/docs" => "openbot/openbot-docs/docs",
}.freeze
# What the Intelligence part carries from app-db-migrations (Intelligence's
# scripts/native-bundle/intelligence_part_rules.rb), and how migrate.sh is made.
MIGRATIONS = "app-db-migrations"
MIGRATION_FILES = [
    %r{\Amigrations/committed/[0-9]+\.sql\z},
    %r{\Amigrations/current/[^/]+\.sql\z},
    %r{\Apreflight/[^/]+\.sql\z},
    /\Abootstrap-self-hosted\.sh\z/,
    /\Abootstrap-thread-capture\.sh\z/,
    /\Acheck-applied-migrations\.js\z/,
    /\Amigration-options\.mjs\z/,
    /\Aprovision-runtime-login\.(?:js|sql)\z/,
].freeze
MIGRATE_SH_REPLACEMENTS = [
    ["node /app/app-db-migrations/migration-options.mjs ", "bun --no-env-file ./migration-options.mjs ", 1],
    ["cd /app/app-db-migrations", "cd .", 1],
    ["node ./check-applied-migrations.js ", "bun --no-env-file ./check-applied-migrations.mjs ", 2],
    ["$(node -e ", "$(bun --no-env-file -e ", 1],
    ["npx --yes graphile-migrate ", "graphile-migrate ", 2],
    ["node ./provision-runtime-login.js", "bun --no-env-file ./provision-runtime-login.js", 1],
].freeze
IMAGE_ONLY = [/\bnode\s/, /\bnpx\b/, %r{/app/}].freeze
# The PostgreSQL modules the Intelligence migrations create (CREATE EXTENSION), beside the server's own.
EXTENSIONS = %w[pg_trgm pg_stat_statements vector].freeze
QEMU_PROGRAMS = %w[qemu-system-x86_64.exe qemu-img.exe].freeze
FIRMWARE = %w[edk2-x86_64-code.fd edk2-i386-vars.fd].freeze

def local_time = Time.now.strftime("%-I:%M:%S %p %Z")

def say(text)
    puts "[#{local_time}] #{text}"
    $stdout.flush
end

def run(*command, env: {}, chdir: nil, stdin: nil)
    options = {}
    options[:chdir] = chdir if chdir
    options[:stdin_data] = stdin if stdin
    output, status = Open3.capture2e(env, *command, **options)
    abort "#{command.first(4).join(' ')} failed (#{status.exitstatus}):\n#{output.lines.last(40).join}" unless status.success?
    output
end

# The DLL names a PE image imports, lowercased; aborts unless it is an x64 PE32+ image.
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
    return [] if import_rva.zero?

    offset = lambda do |rva|
        address, _size, raw = ranges.find { |start, length, _raw| rva >= start && rva < start + length }
        abort "Unmapped RVA in #{path}" unless address
        rva - address + raw
    end
    names = []
    cursor = offset.call(import_rva)
    loop do
        descriptor = data[cursor, 20].unpack("VVVVV")
        break if descriptor.all?(&:zero?)

        names << data[offset.call(descriptor[3]), 256].unpack1("Z*").downcase
        cursor += 20
    end
    names
end

# A PE image's section names.
def pe_sections(path)
    data = File.binread(path)
    pe = data[0x3c, 4].unpack1("V")
    sections = data[pe + 6, 2].unpack1("v")
    table = pe + 24 + data[pe + 20, 2].unpack1("v")
    (0...sections).map { |index| data[table + index * 40, 8].unpack1("Z8") }
end

# A Windows program bun compiled: an x64 PE carrying Bun's module graph (its .bun section, or
# the graph's trailer).
def check_bun_program(path)
    pe_imports(path)
    abort "#{File.basename(path)} carries no Bun module graph" unless
        pe_sections(path).include?(".bun") || File.binread(path).include?("\n---- Bun! ----\n")
end

def no_trust_override!(path)
    bytes = File.binread(path)
    found = TRUST_OVERRIDES.find { |name| bytes.include?(name) }
    abort "#{File.basename(path)} still reads the trust override #{found}" if found
end

# The files of DIR whose names PE images among NAMES load, transitively, by lowercase name.
def dll_closure(dir, names)
    children = Dir.children(dir).to_h { |child| [child.downcase, child] }
    queue = names.map(&:downcase)
    found = []
    until queue.empty?
        name = queue.shift
        next if found.include?(name) || !children.key?(name)

        found << name
        pe_imports(File.join(dir, children.fetch(name))).each { |dll| queue << dll }
    end
    found.map { |name| children.fetch(name) }
end

def unzip(archive, into, *members)
    FileUtils.mkdir_p(into)
    run("unzip", "-q", "-o", archive, *members, "-d", into)
end

def migrate_sh_from(entrypoint)
    lines = entrypoint.lines
    changed = 0
    MIGRATE_SH_REPLACEMENTS.each do |from, to, expected|
        hits = lines.each_index.select { |index| lines[index].include?(from) }
        abort "docker-entrypoint.sh has #{hits.size} lines with #{from.inspect}, expected #{expected}" unless hits.size == expected
        hits.each do |index|
            abort "line #{index + 1} holds #{from.inspect} more than once" unless lines[index].scan(from).size == 1
            lines[index] = lines[index].sub(from, to)
            changed += 1
        end
    end
    abort "#{changed} lines replaced, expected 8" unless changed == 8
    lines.each_with_index do |line, index|
        next if line.lstrip.start_with?("#")

        abort "migrate.sh line #{index + 1} still runs an image-only command: #{line.strip}" if IMAGE_ONLY.any? { |re| re.match?(line) }
    end
    lines.join
end

options = {}
OptionParser.new do |opts|
    opts.on("--sources DIR") { |value| options[:sources] = value }
    opts.on("--cache DIR") { |value| options[:cache] = value }
    opts.on("--out DIR") { |value| options[:out] = value }
    opts.on("--pgvector DIR") { |value| options[:pgvector] = value }
end.parse!
%i[sources cache out].each { |key| abort "--#{key} is required" unless options[key] }
abort "Run this on Linux x64" unless RUBY_PLATFORM.start_with?("x86_64-linux")
sources_dir = File.realpath(options[:sources])
cache = File.expand_path(options[:cache])
out = File.expand_path(options[:out])
abort "The output must be an empty directory: #{out}" if File.exist?(out) && !(File.directory?(out) && Dir.empty?(out))
FileUtils.mkdir_p(cache)
sources = JSON.parse(File.read(File.join(sources_dir, "sources.json")))
receipt = { "target" => TARGET, "built_by" => "desktop/scripts/build-native-windows-input.rb", "sources" => {},
            "upstream" => {}, "incomplete" => [] }

File.umask(0o022)
FileUtils.mkdir_p(out)
Dir.mktmpdir(".windows-input-", out) do |work|
    # 0. The commits, from their archives.
    src = {}
    %w[openbot backend backend-openbot intelligence].each do |name|
        entry = sources.fetch(name)
        archive = File.join(sources_dir, "#{name}.tar")
        abort "#{name}.tar is not the archive sources.json names" unless Digest::SHA256.file(archive).hexdigest == entry.fetch("sha256")
        # The commit id is in the archive's pax global header, its first 1024 bytes.
        id = run("git", "get-tar-commit-id", stdin: File.binread(archive, 1024)).strip
        abort "#{name}.tar is of #{id}, not #{entry.fetch('commit')}" unless id == entry.fetch("commit")
        into = name == "backend-openbot" ? File.join(src["backend"], "openbot") : File.join(work, "src", name)
        FileUtils.mkdir_p(into)
        run("tar", "-x", "-f", archive, "-C", into)
        src[name] = into
        receipt["sources"][name] = entry.slice("commit", "tree", "sha256")
        say "#{name} #{entry.fetch('commit')}"
    end
    abort "This script is not the one in the OpenBot archive" unless
        File.binread(__FILE__) == File.binread(File.join(src["openbot"], "desktop/scripts/build-native-windows-input.rb"))

    # 1. Build tools (nothing of them ships but bun.exe, which is the pinned release itself).
    tools = File.join(work, "tools")
    bun = {}
    %w[1.4.4 1.4.5].each do |version|
        %w[linux windows].each do |os|
            name = "bun-#{version}-#{os}"
            pin = WINDOWS_SOURCES.fetch(name)
            unzip(fetch_pinned(cache, name), File.join(tools, name), pin.fetch(:member))
            bun[name] = File.join(tools, name, pin.fetch(:member))
            File.chmod(0o755, bun[name])
            receipt["upstream"][name] = pin.slice(:url, :digest).transform_keys(&:to_s)
        end
        reported = run(bun.fetch("bun-#{version}-linux"), "--version").strip
        abort "The official Bun #{version} reports #{reported}" unless reported == version
        pe_imports(bun.fetch("bun-#{version}-windows"))
    end
    node_dir = File.join(tools, "node")
    FileUtils.mkdir_p(node_dir)
    run("tar", "-x", "-J", "-f", fetch_pinned(cache, "node"), "-C", node_dir, "--strip-components", "1")
    go_dir = File.join(tools, "go")
    FileUtils.mkdir_p(go_dir)
    run("tar", "-x", "-z", "-f", fetch_pinned(cache, "go"), "-C", go_dir, "--strip-components", "1")
    # By path: a child's PATH is not where Ruby looks a program up.
    go = File.join(go_dir, "bin/go")
    npm = File.join(node_dir, "bin/npm")
    corepack = File.join(node_dir, "bin/corepack")
    pnpm = File.join(tools, "bin/pnpm")
    %w[node go].each { |name| receipt["upstream"][name] = WINDOWS_SOURCES.fetch(name).slice(:url, :digest).transform_keys(&:to_s) }
    path = "#{File.join(node_dir, 'bin')}:#{File.join(go_dir, 'bin')}:/usr/bin:/bin"
    home = File.join(work, "home")
    FileUtils.mkdir_p(home)
    base_env = { "PATH" => path, "HOME" => home, "CI" => "true", "BUN_CONFIG_HTTP_RETRY_COUNT" => "10",
                 "COREPACK_HOME" => File.join(home, "corepack"), "COREPACK_ENABLE_DOWNLOAD_PROMPT" => "0" }

    tree = File.join(work, PROFILE)
    FileUtils.mkdir_p(tree)
    records = {}
    origin = {}
    put = lambda do |relative, from: nil, bytes: nil, executable:, source:|
        destination = File.join(tree, relative)
        abort "#{relative} is written twice" if records.key?(relative)
        FileUtils.mkdir_p(File.dirname(destination))
        from ? FileUtils.cp(from, destination) : File.binwrite(destination, bytes)
        File.chmod(executable ? 0o755 : 0o644, destination)
        records[relative] = { "sha256" => Digest::SHA256.file(destination).hexdigest, "executable" => executable }
        origin[relative] = source
    end
    put_tree = lambda do |from, to, source|
        Find.find(from) do |file|
            abort "symlink in #{from}: #{file}" if File.symlink?(file)
            next unless File.file?(file)

            relative = file.delete_prefix("#{from}/")
            put.call(File.join(to, relative), from: file, executable: false, source: "#{source}/#{relative}")
        end
    end

    # 2. database/: EDB's binaries, the server's parts only (no pgAdmin, StackBuilder, symbols,
    # headers, import libraries or docs).
    pg = File.join(work, "postgresql")
    unzip(fetch_pinned(cache, "postgresql"), pg)
    pgsql = File.join(pg, "pgsql")
    receipt["upstream"]["postgresql"] = WINDOWS_SOURCES.fetch("postgresql").slice(:url, :digest).transform_keys(&:to_s)
    pg_source = "EDB PostgreSQL 18.7-4 Windows x64 binaries"
    Dir.children(File.join(pgsql, "bin")).sort.each do |name|
        file = File.join(pgsql, "bin", name)
        next unless File.file?(file) && name.downcase.end_with?(".exe", ".dll")

        put.call("database/bin/#{name}", from: file, executable: name.downcase.end_with?(".exe"), source: "#{pg_source}: bin/#{name}")
    end
    Dir.children(File.join(pgsql, "lib")).sort.each do |name|
        file = File.join(pgsql, "lib", name)
        next unless File.file?(file) && name.downcase.end_with?(".dll")

        put.call("database/lib/#{name}", from: file, executable: false, source: "#{pg_source}: lib/#{name}")
    end
    put_tree.call(File.join(pgsql, "share"), "database/share", "#{pg_source}: share")
    %w[postgres.exe initdb.exe pg_ctl.exe psql.exe].each do |program|
        abort "The PostgreSQL binaries have no #{program}" unless records.key?("database/bin/#{program}")
    end
    abort "postgres.exe is not PostgreSQL 18.7" unless File.binread(File.join(pgsql, "bin/postgres.exe")).include?("18.7")
    # pgvector, which EDB's binaries lack: build-native-windows-pgvector.rb's output (--pgvector),
    # built on Windows against this same EDB archive, checked against the same pins here.
    if options[:pgvector] && !records.key?("database/lib/vector.dll")
        built = File.realpath(options[:pgvector])
        # The build's record must be the committed one (desktop/native-windows-pgvector-build.json).
        # Compared as JSON: the build writes it on Windows with CRLF, and the repository keeps LF.
        record = JSON.parse(File.read(File.join(built, "pgvector-build.json")))
        abort "--pgvector's pgvector-build.json is not desktop/native-windows-pgvector-build.json at this commit" unless
            record == JSON.parse(File.read(File.join(src["openbot"], "desktop/native-windows-pgvector-build.json")))
        %w[pgvector postgresql].each do |name|
            abort "--pgvector was built from another #{name} (#{record.dig(name, 'digest')})" unless
                record.dig(name, "digest") == WINDOWS_SOURCES.dig(name, :digest)
        end
        record.fetch("files").each do |relative, sha256|
            abort "--pgvector #{relative} is not the file its record names" unless
                Digest::SHA256.file(File.join(built, relative)).hexdigest == sha256
        end
        imports = pe_imports(File.join(built, "vector.dll"))
        loaded = imports - %w[postgres.exe kernel32.dll]
        missing = loaded.reject { |dll| dll.start_with?("api-ms-win-crt-") || records.key?("database/bin/#{dll}") ||
                                         Dir.children(File.join(pgsql, "bin")).map(&:downcase).include?(dll) }
        abort "vector.dll loads #{missing.join(', ')}, which the PostgreSQL binaries do not carry" unless missing.empty?
        vector_source = "pgvector #{record.dig('pgvector', 'version')} (#{record.dig('pgvector', 'url')}), " \
            "built by build-native-windows-pgvector.rb with #{record['compiler']}"
        put.call("database/lib/vector.dll", from: File.join(built, "vector.dll"), executable: false, source: vector_source)
        put.call("database/share/extension/vector.control", from: File.join(built, "vector.control"), executable: false,
            source: vector_source)
        record.fetch("files").each_key.select { |relative| relative.start_with?("sql/") }.sort.each do |relative|
            put.call("database/share/extension/#{File.basename(relative)}", from: File.join(built, relative), executable: false,
                source: vector_source)
        end
        receipt["upstream"]["pgvector"] = record.fetch("pgvector")
    end
    EXTENSIONS.each do |extension|
        present = records.key?("database/lib/#{extension}.dll") && records.key?("database/share/extension/#{extension}.control")
        next say("database: #{extension} present") if present

        # pgvector: EDB's binaries do not carry it, upstream publishes no Windows build, and its
        # Windows build is MSVC's (Makefile.win) against the server's own headers, on Windows.
        why = extension == "vector" ? "; pgvector publishes no Windows build and builds only with MSVC on Windows (Makefile.win)" : ""
        receipt["incomplete"] << "database/lib/#{extension}.dll: not in EDB's PostgreSQL 18.7 Windows binaries#{why}"
        say "INCOMPLETE database: #{extension} is not in the binaries"
    end
    # psql.exe and the DLLs it loads from the same folder, for Intelligence (build-windows-native-helpers.rb).
    psql_closure = dll_closure(File.join(pgsql, "bin"), ["psql.exe"])
    psql_closure.each do |name|
        put.call("intelligence/bin/#{name}", from: File.join(pgsql, "bin", name), executable: name.downcase.end_with?(".exe"),
            source: "#{pg_source}: bin/#{name} (psql.exe and what it loads)")
    end
    say "database: #{records.keys.count { |key| key.start_with?('database/') }} files; psql closure #{psql_closure.join(', ')}"

    # 3. computer-vm/: QEMU's Windows build, unpacked from its installer (NSIS) without running it.
    unpacked = File.join(work, "qemu")
    run("7z", "x", "-y", "-o#{unpacked}", fetch_pinned(cache, "qemu"))
    # Where the installer puts qemu-system-x86_64.exe is QEMU's folder (7z may nest it).
    found = Find.find(unpacked).select { |file| File.basename(file) == "qemu-system-x86_64.exe" && File.file?(file) }
    abort "The QEMU installer holds #{found.size} qemu-system-x86_64.exe" unless found.size == 1
    qemu = File.dirname(found.first)
    qemu_pin = WINDOWS_SOURCES.fetch("qemu")
    receipt["upstream"]["qemu"] = qemu_pin.slice(:url, :digest, :version).transform_keys(&:to_s)
    qemu_source = "QEMU #{qemu_pin.fetch(:version)} for Windows (#{File.basename(qemu_pin.fetch(:url))})"
    QEMU_PROGRAMS.each { |program| abort "The QEMU installer has no #{program}" unless File.file?(File.join(qemu, program)) }
    system_binary = File.binread(File.join(qemu, "qemu-system-x86_64.exe"))
    abort "qemu-system-x86_64.exe is not QEMU #{qemu_pin.fetch(:version)}" unless system_binary.include?(qemu_pin.fetch(:version))
    # What the Computer runs it with (native_computer_vm.rs): q35 under WHPX, user networking with guestfwd.
    { "WHPX" => "WinHvPlatform.dll", "user networking" => "guestfwd", "q35" => "pc-q35" }.each do |feature, text|
        abort "qemu-system-x86_64.exe has no #{feature} (#{text})" unless system_binary.include?(text)
    end
    qemu_closure = dll_closure(qemu, QEMU_PROGRAMS)
    abort "QEMU loads no libslirp: no user networking" unless qemu_closure.any? { |name| name.downcase.start_with?("libslirp") }
    qemu_closure.each do |name|
        if QEMU_SIGNATURE_STRIP.key?(name)
            # Signed with an expired certificate: the signature removed, the signing job signs it.
            put.call("computer-vm/bin/#{name}", bytes: strip_pinned_signature(name, File.binread(File.join(qemu, name))),
                executable: true, source: "#{qemu_source}: #{name}, its expired Authenticode signature removed")
        else
            put.call("computer-vm/bin/#{name}", from: File.join(qemu, name), executable: name.downcase.end_with?(".exe"),
                source: "#{qemu_source}: #{name}")
        end
    end
    QEMU_SIGNATURE_STRIP.each_key do |name|
        abort "QEMU's #{name} is not in its closure, so its signature was not removed" unless qemu_closure.include?(name)
    end
    FIRMWARE.each do |name|
        plain = File.join(qemu, "share", name)
        packed = "#{plain}.bz2"
        if File.file?(plain)
            put.call("computer-vm/share/#{name}", from: plain, executable: false, source: "#{qemu_source}: share/#{name}")
        elsif File.file?(packed)
            put.call("computer-vm/share/#{name}", bytes: run("bunzip2", "-c", packed), executable: false,
                source: "#{qemu_source}: share/#{name}.bz2, unpacked")
        else
            abort "The QEMU installer has no share/#{name}"
        end
    end
    Dir.children(qemu).sort.select { |name| /\A(?:COPYING|LICENSE|README)/i.match?(name) && File.file?(File.join(qemu, name)) }.each do |name|
        put.call("computer-vm/share/notices/qemu/#{name}", from: File.join(qemu, name), executable: false, source: "#{qemu_source}: #{name}")
    end
    egress = File.join(work, "qemu-egress.exe")
    gocache = File.join(cache, "go")
    run(go, "build", "-trimpath", "-buildvcs=false", "-ldflags=-s -w -buildid=", "-o", egress, ".",
        env: base_env.merge("GOOS" => "windows", "GOARCH" => "amd64", "CGO_ENABLED" => "0", "GOFLAGS" => "-mod=readonly",
                            "GOCACHE" => File.join(gocache, "build"), "GOMODCACHE" => File.join(gocache, "mod"),
                            "GOTOOLCHAIN" => "local"),
        chdir: File.join(src["openbot"], "desktop/native-vnext/qemu-egress"))
    pe_imports(egress)
    put.call("computer-vm/bin/qemu-egress.exe", from: egress, executable: true,
        source: "desktop/native-vnext/qemu-egress (go build -trimpath, #{run(go, 'env', 'GOVERSION', env: base_env).strip})")
    MARKER.each { |relative, text| put.call(relative, bytes: text, executable: false, source: "the value Desktop reads") }
    say "computer-vm: QEMU closure #{qemu_closure.size} files, firmware, qemu-egress.exe"

    # 4. intelligence/, on Bun 1.4.4 (the Intelligence part's Bun).
    intelligence = src["intelligence"]
    ienv = base_env.merge("PATH" => "#{File.dirname(bun.fetch('bun-1.4.4-linux'))}:#{path}")
    FileUtils.mkdir_p(File.join(tools, "bin"))
    run(corepack, "enable", "--install-directory", File.join(tools, "bin"), "pnpm", env: ienv)
    ienv = ienv.merge("PATH" => "#{File.join(tools, 'bin')}:#{ienv.fetch('PATH')}")
    abort "Intelligence asks for another pnpm" unless JSON.parse(File.read(File.join(intelligence, "package.json")))["packageManager"] == PNPM
    run(pnpm, "install", "--frozen-lockfile", env: ienv, chdir: intelligence)
    say "intelligence: dependencies installed"
    base_144 = bun.fetch("bun-1.4.4-windows")
    {
        "intelligence/bin/intelligence-api.exe" => ["apps/app-api/src/main.ts", true],
        "intelligence/bin/buffer-guard.exe" => ["apps/app-api/src/buffer-guard-main.ts", false],
        "intelligence/bin/learning-queue-migrate.exe" => ["apps/app-api/src/learning-queue-migrate-main.ts", false],
        "intelligence/bin/graphile-migrate.exe" => ["node_modules/graphile-migrate/dist/cli.js", false],
    }.each do |relative, (entry, api)|
        abort "#{entry} is missing" unless File.file?(File.join(intelligence, entry))
        flags = [*COMPILE, "--compile-executable-path=#{base_144}"]
        flags += ["--format=esm", "--tsconfig-override", "tsconfig.base.json", *INTELLIGENCE_NO_TRUST_OVERRIDE] if api
        built = File.join(work, File.basename(relative))
        run(bun.fetch("bun-1.4.4-linux"), "build", *flags, entry, "--outfile", built, env: ienv, chdir: intelligence)
        check_bun_program(built)
        no_trust_override!(built) if api
        put.call(relative, from: built, executable: true,
            source: "#{entry}: bun build #{flags.reject { |flag| flag.start_with?('--compile-executable-path') }.join(' ')} on Bun 1.4.4 for Windows")
    end
    abort "intelligence-api does not read POOL_IDLE_SECONDS" unless
        File.binread(File.join(tree, "intelligence/bin/intelligence-api.exe")).include?("POOL_IDLE_SECONDS")
    run(pnpm, "--filter", "@copilotkit/learning-engine", "build", env: ienv, chdir: intelligence)
    {
        "intelligence/bin/worker-child-main.mjs" => ["apps/app-api/src/worker-child-main.ts", ["--tsconfig-override", "tsconfig.base.json"]],
        "intelligence/learning-agent/server.mjs" => ["libs/learning-processing/packages/learning-engine/dist/server.mjs", []],
        "intelligence/#{MIGRATIONS}/check-applied-migrations.mjs" => ["#{MIGRATIONS}/check-applied-migrations.js", []],
    }.each do |relative, (entry, extra)|
        flags = ["--target=bun", "--minify", "--sourcemap=none", *extra]
        built = File.join(work, File.basename(relative))
        run(bun.fetch("bun-1.4.4-linux"), "build", *flags, entry, "--outfile", built, env: ienv, chdir: intelligence)
        put.call(relative, from: built, executable: false, source: "#{entry}: bun build #{flags.join(' ')}")
    end
    # operator-license.mjs: this repository's helper with the commit's licence verifier, production trust only.
    helper_dir = File.join(work, "helper")
    FileUtils.mkdir_p(helper_dir)
    FileUtils.cp(File.join(src["openbot"], HELPER_ENTRY), File.join(helper_dir, "operator-license.ts"))
    config = File.join(helper_dir, "tsconfig.json")
    File.write(config, JSON.generate({
        extends: File.join(intelligence, "tsconfig.base.json"),
        compilerOptions: { baseUrl: intelligence, paths: {
            "@copilotkit/license-verifier" => ["packages/license-verifier/src/index.ts"],
            "@cpki/license-catalog" => ["libs/license-catalog/src/index.ts"],
        } },
    }))
    helper = File.join(work, "operator-license.mjs")
    run(bun.fetch("bun-1.4.4-linux"), "build", File.join(helper_dir, "operator-license.ts"), "--target=bun", "--minify",
        "--tsconfig-override", config, *INTELLIGENCE_NO_TRUST_OVERRIDE, "--outfile", helper, env: ienv, chdir: intelligence)
    no_trust_override!(helper)
    probe, = Open3.capture2e({ "PATH" => "/usr/bin:/bin", "HOME" => home }, bun.fetch("bun-1.4.4-linux"), "--no-env-file",
        "--config=/dev/null", helper, stdin_data: "x.y.z", unsetenv_others: true)
    abort "The helper accepted a junk licence: #{probe}" if probe.include?('"valid":true') || probe.include?('"valid": true')
    put.call("intelligence/bin/operator-license.mjs", from: helper, executable: false,
        source: "CopilotKit/OpenBot@#{sources.dig('openbot', 'commit')}:#{HELPER_ENTRY} + packages/license-verifier + libs/license-catalog")
    put.call("intelligence/bin/bun.exe", from: base_144, executable: true,
        source: "#{WINDOWS_SOURCES.dig('bun-1.4.4-windows', :url)} (official release, unchanged)")
    # The migrations, as the commit has them (numbered with no gap), and migrate.sh.
    migrations = File.join(intelligence, MIGRATIONS)
    listed = Find.find(migrations).select { |file| File.file?(file) }.map { |file| file.delete_prefix("#{migrations}/") }
    chosen = listed.select { |relative| MIGRATION_FILES.any? { |rule| rule.match?(relative) } }.sort
    numbers = chosen.filter_map { |relative| %r{\Amigrations/committed/([0-9]+)\.sql\z}.match(relative)&.[](1) }.sort
    abort "The commit has no committed migrations" if numbers.empty?
    gap = (1..numbers.size).map { |n| n.to_s.rjust(numbers.first.size, "0") } - numbers
    abort "Committed migrations have a gap: #{gap.first}.sql" unless gap.empty?
    chosen.each do |relative|
        put.call("intelligence/#{MIGRATIONS}/#{relative}", from: File.join(migrations, relative), executable: false,
            source: "#{MIGRATIONS}/#{relative}")
    end
    put.call("intelligence/#{MIGRATIONS}/migrate.sh", bytes: migrate_sh_from(File.read(File.join(migrations, "docker-entrypoint.sh"))),
        executable: false, source: "#{MIGRATIONS}/docker-entrypoint.sh, eight lines replaced")
    say "intelligence: programs, scripts, #{numbers.size} committed migrations"

    # 5. openbot/, on Bun 1.4.5 (the backend part's and its Dockerfile's Bun).
    backend = src["backend"]
    pub = File.join(backend, "openbot")
    benv = base_env.merge("PATH" => "#{File.dirname(bun.fetch('bun-1.4.5-linux'))}:#{path}")
    bun145 = bun.fetch("bun-1.4.5-linux")
    run(bun145, "install", "--frozen-lockfile", env: benv, chdir: backend)
    run(bun145, "install", "--frozen-lockfile", env: benv, chdir: File.join(backend, "agent-computer"))
    run(bun145, "install", "--frozen-lockfile", env: benv, chdir: pub)
    run(npm, "ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund", env: benv, chdir: File.join(pub, "agent-langgraph-ts"))
    say "openbot: dependencies installed"
    stamped = %w[package.json openbot/package.json].to_h { |file| [file, File.binread(File.join(backend, file))] }
    server = File.join(work, "openbot.exe")
    linux_server = File.join(work, "openbot-linux")
    begin
        run(bun145, "scripts/openbot-release.ts", "stamp", "package.json", "openbot/package.json", env: benv, chdir: backend)
        flags = [*COMPILE, "--sourcemap=none", "--compile-executable-path=#{bun.fetch('bun-1.4.5-windows')}", *NO_TRUST_OVERRIDE]
        run(bun145, "build", *flags, SERVER_ENTRY, "--outfile", server, env: benv, chdir: backend)
        # The same source on the same Bun for this machine, to ask it what the Dockerfile asks.
        linux_flags = flags.map { |flag| flag == "--target=#{BUN_TARGET}" ? "--target=bun-linux-x64" : flag }
            .reject { |flag| flag.start_with?("--compile-executable-path") }
        run(bun145, "build", *linux_flags, SERVER_ENTRY, "--outfile", linux_server, env: benv, chdir: backend)
    ensure
        stamped.each { |file, bytes| File.binwrite(File.join(backend, file), bytes) }
    end
    release = run(linux_server, "release").strip
    run(bun145, "scripts/openbot-release.ts", "check", "package.json", release, env: benv, chdir: backend)
    check_bun_program(server)
    bytes = File.binread(server)
    abort "openbot.exe lacks the engine command" unless bytes.include?("LANGGRAPH_TS") || bytes.include?("engine-main")
    put.call("openbot/bin/openbot.exe", from: server, executable: true,
        source: "#{SERVER_ENTRY}: bun build #{flags.reject { |flag| flag.start_with?('--compile-executable-path') }.join(' ')} " \
            "on Bun 1.4.5 for Windows (release #{release} stamped)")
    run(linux_server, "cedar-check", chdir: work)
    FileUtils.rm_f(linux_server)
    SERVER_PROGRAMS.each do |relative, entry|
        built = File.join(work, File.basename(relative))
        run(bun145, "build", "--target=bun", "--minify", "--sourcemap=none", entry, "--outfile", built, env: benv, chdir: backend)
        put.call(relative, from: built, executable: false, source: "#{entry}: bun build --target=bun --minify --sourcemap=none")
    end
    # esbuild.exe: the official package at server/package.json's version, by bun.lock's integrity.
    wanted = JSON.parse(File.read(File.join(backend, "server/package.json"))).dig("dependencies", "esbuild")
    lock = File.read(File.join(backend, "bun.lock"))
    entry = /"@esbuild\/win32-x64@#{Regexp.escape(wanted)}", "", \{[^}]*\}, "(sha512-[A-Za-z0-9+\/=]+)"\]/
    integrity = lock.scan(entry).flatten.uniq
    abort "bun.lock pins no single @esbuild/win32-x64@#{wanted}" unless integrity.size == 1
    pack = File.join(work, "esbuild-pack")
    FileUtils.mkdir_p(pack)
    run(npm, "pack", "@esbuild/win32-x64@#{wanted}", "--pack-destination", pack, env: benv, chdir: pack)
    tarball = Dir.glob(File.join(pack, "*.tgz")).fetch(0)
    actual = "sha512-#{Base64.strict_encode64(Digest::SHA512.file(tarball).digest)}"
    abort "@esbuild/win32-x64@#{wanted} is #{actual}, bun.lock says #{integrity.first}" unless actual == integrity.first
    run("tar", "-x", "-z", "-f", tarball, "-C", pack, "package/esbuild.exe")
    pe_imports(File.join(pack, "package/esbuild.exe"))
    put.call("openbot/bin/esbuild.exe", from: File.join(pack, "package/esbuild.exe"), executable: true,
        source: "npm @esbuild/win32-x64@#{wanted} (bun.lock integrity #{integrity.first})")
    # The web app, the artifacts kit and the data files, from the submodule's commit.
    run(bun145, "run", "--cwd", "app", "build", env: benv, chdir: pub)
    run(bun145, "run", "artifacts:kit", env: benv, chdir: pub)
    kit = File.join(pub, "app/dist-artifacts-kit")
    Find.find(kit) { |file| File.delete(file) if File.file?(file) && file.match?(/\.(map|d\.ts|d\.mts|d\.cts)\z/) }
    put_tree.call(File.join(pub, "app/dist"), "openbot/app/dist", "openbot/app (bun run --cwd app build)")
    put_tree.call(kit, "openbot/artifacts-kit", "openbot/app/dist-artifacts-kit (bun run artifacts:kit, maps and types removed)")
    BACKEND_COPIED.each do |from, to|
        file = File.join(backend, from)
        if File.directory?(file)
            put_tree.call(file, to, from)
        else
            put.call(to, from: file, executable: false, source: from)
        end
    end
    rustfs = File.join(work, "rustfs")
    rustfs_pin = WINDOWS_SOURCES.fetch("rustfs")
    unzip(fetch_pinned(cache, "rustfs"), rustfs)
    found = Find.find(rustfs).select { |file| File.file?(file) && File.basename(file) == rustfs_pin.fetch(:member) }
    abort "The RustFS release holds #{found.size} #{rustfs_pin.fetch(:member)}" unless found.size == 1
    pe_imports(found.first)
    put.call("openbot/bin/rustfs.exe", from: found.first, executable: true,
        source: "RustFS 1.0.7 #{File.basename(rustfs_pin.fetch(:url))}: #{found.first.delete_prefix("#{rustfs}/")}")
    receipt["upstream"]["rustfs"] = rustfs_pin.slice(:url, :digest).transform_keys(&:to_s)
    say "openbot: openbot.exe (release #{release}), rustfs.exe, esbuild.exe #{wanted}, app and kit"

    # 6. What every file was built from, then the manifest over the bytes.
    bundle_sources = { "format" => 1, "target" => TARGET, "sources" => receipt["sources"].slice(*NativeInputSources::PUBLIC_SOURCES),
                       "upstream" => receipt["upstream"], "files" => origin.sort.to_h }
    put.call("bundle-sources.json", bytes: JSON.pretty_generate(bundle_sources) + "\n", executable: false, source: "this build")
    manifest = { "version" => 1, "target" => TARGET, "provider" => PROFILE,
                 "intelligence_commit" => NativeInputSources::UNRECORDED, "files" => records.sort.to_h }
    manifest_bytes = JSON.pretty_generate(manifest) + "\n"
    File.binwrite(File.join(tree, MANIFEST), manifest_bytes)
    File.chmod(0o644, File.join(tree, MANIFEST))
    verify_manifest(manifest_bytes)
    verify_inventory(tree, manifest.fetch("files"))
    manifest_sha256 = Digest::SHA256.hexdigest(manifest_bytes)

    receipt.merge!("manifest_sha256" => manifest_sha256, "file_count" => records.size, "release" => release)
    File.rename(tree, File.join(out, PROFILE))

    # 7. The approved input's shape: stage-spec.json beside the tree, both in native-guest-inputs.tar.
    # Only for a complete input: one missing a piece is never offered for approval.
    if receipt["incomplete"].empty?
        spec = { "source_sha" => sources.dig("openbot", "commit"), "target" => TARGET, "bundled_resources" => PROFILE,
                 "bundled_manifest_sha256" => manifest_sha256 }
        File.write(File.join(out, "stage-spec.json"), JSON.pretty_generate(spec) + "\n")
        run("tar", "-c", "-f", File.join(work, "native-guest-inputs.tar"), "--format", "pax", "--owner", "0", "--group", "0",
            "--numeric-owner", "--sort=name", "--mtime=@0", "-C", out, "stage-spec.json", PROFILE)
        File.rename(File.join(work, "native-guest-inputs.tar"), File.join(out, "native-guest-inputs.tar"))
        receipt.merge!("stage_spec_sha256" => Digest::SHA256.file(File.join(out, "stage-spec.json")).hexdigest,
                       "native_guest_inputs_sha256" => Digest::SHA256.file(File.join(out, "native-guest-inputs.tar")).hexdigest)
    end
    File.write(File.join(out, "receipt.json"), JSON.pretty_generate(receipt) + "\n")
    puts JSON.pretty_generate(receipt)
    say "DONE #{out}: #{records.size} files, manifest #{manifest_sha256}"
    unless receipt["incomplete"].empty?
        say "INCOMPLETE: #{receipt['incomplete'].size} piece(s); no stage-spec.json or native-guest-inputs.tar written"
    end
end
