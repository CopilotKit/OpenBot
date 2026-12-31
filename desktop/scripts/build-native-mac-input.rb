# Builds the whole Apple Silicon native input (the bundled resource tree build-native-runtime.rb takes
# for aarch64-apple-darwin), its stage-spec.json and native-guest-inputs.tar, on an Apple Silicon Mac:
#
#   ruby build-native-mac-input.rb --intelligence-part DIR --intelligence REPO --intelligence-contains SHA \
#       --backend-part DIR --backend-repo REPO --cache DIR --out DIR
#
# Each part DIR holds part.tar.zst and part.json: intelligence/ and openbot/. --intelligence is a
# checkout of the very commit the Intelligence part names (the licence helper is built with its
# verifier); --backend-repo is a clone with the server commit's history.
# database/ is built here from the pinned PostgreSQL and pgvector sources. computer-vm/, the licence
# helper and the manifest over the finished bytes are rebuild-native-mac-input.rb's, which this runs
# last; until then the files it replaces hold a line of text. It keeps one of them, base.qcow2:
# build-native-runtime.rb never ships it (the guest is its own part), but the inventory names it.
#
# Refused before anything is built: a part whose files are not the ones it lists, an Intelligence
# commit that is not the checkout's or lacks --intelligence-contains, and a server commit that lacks a
# NativeInputSources::BACKEND commit.
#
# Writes OUT/embedded-postgres/, OUT/stage-spec.json, OUT/native-guest-inputs.tar (both, as
# native-part-publish.yml unpacks the approved input) and OUT/receipt.json.
require "digest"
require "etc"
require "fileutils"
require "find"
require "json"
require "open3"
require "optparse"
require "rbconfig"
require "tmpdir"
require_relative "native_build_pins"
require_relative "native_input_sources"
require_relative "native_mac_macho"
require_relative "native_runtime_inventory"

TARGET = "aarch64-apple-darwin"
REPO = File.expand_path("../..", __dir__)
# PostgreSQL's release source and pgvector's tag archive (the one the Windows input builds too).
POSTGRESQL = {
    version: "18.7",
    url: "https://ftp.postgresql.org/pub/source/v18.7/postgresql-18.7.tar.bz2",
    sha256: "441dfae4280cae3e0425e5f876f80559fb0731c140f1aae22b3e5a54d0411bfd",
}.freeze
PGVECTOR = {
    version: "0.8.7",
    url: "https://github.com/pgvector/pgvector/archive/refs/tags/v0.8.7.tar.gz",
    sha256: "cac0b10c360f05b2d521200105ba3697e773d4cd3731f5a915a7e37ebe0bea85",
}.freeze
LIBPQ = "@loader_path/../lib/libpq.5.dylib"
# Replaced by rebuild-native-mac-input.rb, but for the guest, which never ships; true: a program.
PLACEHOLDERS = {
    "computer-vm/bin/qemu-system-aarch64" => true,
    "computer-vm/bin/qemu-img" => true,
    "computer-vm/bin/qemu-egress" => true,
    "computer-vm/share/edk2-aarch64-code.fd" => false,
    "computer-vm/share/edk2-arm-vars.fd" => false,
    GUEST => false,
}.freeze

def say(text)
    puts "[#{Time.now.strftime('%-I:%M:%S %p %Z')}] #{text}"
    $stdout.flush
end

def run(*command, env: {}, chdir: nil)
    output, status = Open3.capture2e(env, *command, **(chdir ? { chdir: chdir } : {}))
    abort "#{command.first(4).join(' ')} failed (#{status.exitstatus}):\n#{output.lines.last(40).join}" unless status.success?
    output
end

def files_under(root)
    Find.find(root).filter_map do |path|
        next if File.lstat(path).directory?

        abort "#{path} is not a regular file" unless File.lstat(path).file?
        path.delete_prefix("#{root}/")
    end.sort
end

# Checks the part `name` in `dir` against its list and unpacks it into `into`: the archive's size and
# sha256, then every file's sha256 and executable flag, with none missing and none extra. Returns the list.
def unpack_part(dir, name, into)
    part = JSON.parse(File.read(File.join(dir, "part.json")))
    { "format" => 1, "part" => name, "target" => TARGET }.each do |key, expected|
        abort "The #{name} part's #{key} is #{part[key].inspect}, not #{expected.inspect}" unless part[key] == expected
    end
    archive = File.join(dir, "part.tar.zst")
    abort "The #{name} part's archive is not the one its list names" unless
        Digest::SHA256.file(archive).hexdigest == part.dig("archive", "sha256")
    tar = File.join(into, "part.tar")
    tree = File.join(into, "tree")
    FileUtils.mkdir_p(tree)
    run("zstd", "-q", "-d", "--long=27", "-o", tar, archive)
    run("/usr/bin/tar", "-xpf", tar, "-C", tree)
    listed = part.fetch("files")
    different = files_under(tree) - listed.keys | listed.keys - files_under(tree)
    abort "The #{name} part's archive and list differ: #{different.first(5).join(', ')}" unless different.empty?
    listed.each do |relative, record|
        path = File.join(tree, relative)
        abort "The #{name} part's #{relative} is not the file its list names" unless
            Digest::SHA256.file(path).hexdigest == record.fetch("sha256") &&
            File.executable?(path) == record.fetch("executable")
    end
    say "#{name} part #{part.fetch('commit')}: #{listed.size} files match its list"
    part
end

def loaded_libraries(path)
    own = run("otool", "-D", path).lines.drop(1).map(&:strip)
    run("otool", "-L", path).lines.drop(1).map { |line| line.strip.split(" (").first } - own
end

# Builds database/ into `out`: PostgreSQL without ICU, readline and zlib, pg_trgm and
# pg_stat_statements, and pgvector. Everything loads only
# libSystem, and initdb and pg_ctl our own libpq from database/lib. psql has libpq linked in, because
# it also goes to intelligence/bin.
def build_database(cache, minimum, work, out)
    env = { "MACOSX_DEPLOYMENT_TARGET" => format_macos_version(minimum), "PATH" => "/usr/bin:/bin:/usr/sbin:/sbin" }
    jobs = "-j#{[Etc.nprocessors, 4].min}"
    unpack = lambda do |pin, name|
        archive = NativeBuildPins.fetch_pinned(pin.fetch(:url), pin.fetch(:sha256),
            File.join(cache, "downloads", "#{name}-#{File.basename(pin.fetch(:url))}"))
        run("/usr/bin/tar", "-xf", archive, "-C", work)
        File.join(work, "#{name}-#{pin.fetch(:version)}")
    end
    source = unpack.call(POSTGRESQL, "postgresql")
    vector = unpack.call(PGVECTOR, "pgvector")
    prefix = File.join(work, "prefix")
    run("./configure", "--prefix=#{prefix}", "--without-icu", "--without-readline", "--without-zlib", env: env, chdir: source)
    run("make", jobs, env: env, chdir: source)
    run("make", "install", env: env, chdir: source)
    %w[pg_trgm pg_stat_statements].each { |name| run("make", "-C", "contrib/#{name}", "install", env: env, chdir: source) }
    # PostgreSQL 18's libpq.a leaves the encoding names to libpgcommon_shlib, and that to libpgport_shlib.
    libpq = %w[interfaces/libpq/libpq.a common/libpgcommon_shlib.a port/libpgport_shlib.a].map { |file| File.join(source, "src", file) }
    FileUtils.rm_f(File.join(source, "src/bin/psql/psql"))
    run("make", "-C", "src/bin/psql", "libpq=#{libpq.join(' ')}", env: env, chdir: source)
    run("make", "PG_CONFIG=#{prefix}/bin/pg_config", "OPTFLAGS=", env: env, chdir: vector)

    %w[bin lib/postgresql share].each { |name| FileUtils.mkdir_p(File.join(out, name)) }
    programs = %w[postgres initdb pg_ctl].map { |name| File.join(prefix, "bin", name) } + [File.join(source, "src/bin/psql/psql")]
    FileUtils.cp(programs, File.join(out, "bin"))
    FileUtils.cp(File.realpath(File.join(prefix, "lib/libpq.5.dylib")), File.join(out, "lib/libpq.5.dylib"))
    # libpqwalreceiver is replication's, and loads the shared libpq.
    modules = Dir.glob(File.join(prefix, "lib/postgresql/*.dylib")).reject { |file| File.basename(file) == "libpqwalreceiver.dylib" }
    FileUtils.cp(modules + [File.join(vector, "vector.dylib")], File.join(out, "lib/postgresql"))
    FileUtils.cp_r(File.join(prefix, "share/postgresql"), File.join(out, "share/postgresql"))
    FileUtils.cp([File.join(vector, "vector.control"), *Dir.glob(File.join(vector, "sql/vector--*.sql"))],
        File.join(out, "share/postgresql/extension"))

    run("install_name_tool", "-id", LIBPQ, File.join(out, "lib/libpq.5.dylib"))
    Dir.glob(File.join(out, "{bin/*,lib/*.dylib,lib/postgresql/*.dylib}")).sort.each do |path|
        loaded_libraries(path).grep(%r{/libpq\.}).each { |built| run("install_name_tool", "-change", built, LIBPQ, path) }
        others = loaded_libraries(path) - ["/usr/lib/libSystem.B.dylib", LIBPQ]
        abort "#{File.basename(path)} loads #{others.join(', ')}" unless others.empty?
        run("codesign", "--force", "--sign", "-", "--timestamp=none", path)
        File.chmod(0o755, path)
    end
    abort "psql loads the shared libpq" if loaded_libraries(File.join(out, "bin/psql")).include?(LIBPQ)
    say "database: #{run(File.join(out, 'bin/postgres'), '--version').strip}, pgvector #{PGVECTOR.fetch(:version)}"
end

options = {}
OptionParser.new do |opts|
    opts.on("--intelligence-part DIR") { |value| options[:intelligence_part] = value }
    opts.on("--intelligence REPO") { |value| options[:intelligence] = value }
    opts.on("--intelligence-contains SHA") { |value| options[:intelligence_contains] = value }
    opts.on("--backend-part DIR") { |value| options[:backend_part] = value }
    opts.on("--backend-repo REPO") { |value| options[:backend_repo] = value }
    opts.on("--cache DIR") { |value| options[:cache] = value }
    opts.on("--out DIR") { |value| options[:out] = value }
end.parse!
%i[intelligence_part intelligence intelligence_contains backend_part backend_repo cache out].each do |key|
    abort "--#{key.to_s.tr('_', '-')} is required" unless options[key]
end
cache = File.expand_path(options[:cache])
out = File.expand_path(options[:out])
abort "The output must be an empty directory: #{out}" if File.exist?(out) && !(File.directory?(out) && Dir.empty?(out))

File.umask(0o022)
FileUtils.mkdir_p([cache, out])
Dir.mktmpdir(".mac-input-", out) do |work|
    parts = %w[intelligence backend].to_h do |name|
        [name, unpack_part(options[:"#{name}_part"], name, FileUtils.mkdir_p(File.join(work, name)).first)]
    end
    intelligence_commit = parts.fetch("intelligence").fetch("commit")
    backend_commit = parts.fetch("backend").fetch("commit")
    checkout = run("git", "-C", options[:intelligence], "rev-parse", "HEAD").strip
    abort "The Intelligence part is of #{intelligence_commit}, and --intelligence is at #{checkout}" unless intelligence_commit == checkout
    NativeInputSources.check_intelligence(options[:intelligence], intelligence_commit, options[:intelligence_contains])
    NativeInputSources.check_backend(options[:backend_repo], backend_commit)
    abort "Run this on an Apple Silicon Mac" unless RUBY_PLATFORM.include?("arm64-darwin")
    # The stage spec names the OpenBot commit this input was built at: exactly that commit's scripts.
    abort "This checkout has changes that are not committed" unless
        run("git", "-C", REPO, "status", "--porcelain", "--untracked-files=normal").empty?
    openbot_commit = run("git", "-C", REPO, "rev-parse", "HEAD").strip

    tree = File.join(work, PROFILE)
    FileUtils.mkdir_p(tree)
    { "intelligence" => "intelligence", "backend" => "openbot" }.each do |name, folder|
        unpacked = File.join(work, name, "tree")
        abort "The #{name} part holds more than #{folder}/" unless Dir.children(unpacked) == [folder]
        File.rename(File.join(unpacked, folder), File.join(tree, folder))
    end
    build = FileUtils.mkdir_p(File.join(work, "database-build")).first
    build_database(cache, native_mac_minimum, build, File.join(tree, "database"))
    psql = File.join(tree, "intelligence/bin/psql")
    abort "The Intelligence part has its own psql" if File.exist?(psql)
    FileUtils.cp(File.join(tree, "database/bin/psql"), psql)
    PLACEHOLDERS.each do |relative, program|
        path = File.join(tree, relative)
        FileUtils.mkdir_p(File.dirname(path))
        File.write(path, "Replaced by rebuild-native-mac-input.rb, or never shipped (the guest).\n")
        File.chmod(program ? 0o755 : 0o644, path)
    end

    records = files_under(tree).to_h do |relative|
        path = File.join(tree, relative)
        [relative, { "sha256" => Digest::SHA256.file(path).hexdigest, "executable" => File.executable?(path) }]
    end
    manifest = JSON.pretty_generate("version" => 1, "target" => TARGET, "provider" => PROFILE,
        "intelligence_commit" => NativeInputSources::UNRECORDED, "files" => records) + "\n"
    File.write(File.join(tree, MANIFEST), manifest)
    say "assembled #{records.size} files; building the Computer and the licence helper"

    rebuilt = File.join(work, "rebuilt")
    run(RbConfig.ruby, File.join(__dir__, "rebuild-native-mac-input.rb"), "--input", tree,
        "--manifest-sha256", Digest::SHA256.hexdigest(manifest), "--intelligence", options[:intelligence],
        "--backend-repo", options[:backend_repo], "--backend-commit", backend_commit, "--out", rebuilt, "--cache", cache)
    %W[#{PROFILE} receipt.json].each { |name| File.rename(File.join(rebuilt, name), File.join(out, name)) }

    manifest_sha256 = Digest::SHA256.file(File.join(out, PROFILE, MANIFEST)).hexdigest
    File.write(File.join(out, "stage-spec.json"), JSON.pretty_generate("source_sha" => openbot_commit, "target" => TARGET,
        "bundled_resources" => PROFILE, "bundled_manifest_sha256" => manifest_sha256) + "\n")
    tar = File.join(work, "native-guest-inputs.tar")
    run("/usr/bin/tar", "-c", "-f", tar, "--format", "pax", "--uid", "0", "--gid", "0", "--uname", "", "--gname", "",
        "--no-xattrs", "--no-acls", "--no-fflags", "--no-mac-metadata", "-C", out, "stage-spec.json", PROFILE,
        env: { "COPYFILE_DISABLE" => "1" })
    File.rename(tar, File.join(out, "native-guest-inputs.tar"))
    say "DONE #{out}: manifest #{manifest_sha256}"
    puts "stage_spec_sha256 #{Digest::SHA256.file(File.join(out, 'stage-spec.json')).hexdigest}"
end
