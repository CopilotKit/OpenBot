# Builds pgvector for the Windows x64 native input's PostgreSQL, from source, on Windows x64:
#
#   ruby build-native-windows-pgvector.rb --cache DIR --out DIR
#
# EDB's PostgreSQL 18.7 Windows binaries carry no pgvector, and pgvector publishes no Windows
# build. So this builds the Mac runtime's pgvector (0.8.7, its tag archive by the same pin; see
# build-native-database.rb) the way pgvector documents for Windows: `nmake /F Makefile.win` in a
# Visual Studio x64 build environment, against the headers and import libraries of the very EDB
# archive build-native-windows-input.rb ships (its include/ and lib/), so the module matches the
# server it loads into. Both downloads are checked by native_windows_sources.rb before use.
#
# Needs: Ruby, the Visual Studio 2022 Build Tools with the C++ x64 tools (vswhere finds them),
# and the tar.exe and curl.exe Windows ships. Nothing of the build tools ships: vector.dll loads
# postgres.exe and the C runtime the EDB server itself loads (checked below).
#
# Two builds with one compiler are meant to write the same vector.dll, wherever they run: /Brepro keeps
# the build time out, and the build runs on a drive letter of its own (BUILD_DRIVE), because the
# compiler writes a header's full path into the file. native-input-build.yml builds twice and compares.
#
# Writes OUT/vector.dll, OUT/vector.control, OUT/sql/vector--*.sql and OUT/pgvector-build.json
# (the pins, the compiler, the Build Tools bootstrapper's signer, and each file's SHA-256). The
# record of the build that ships is committed as desktop/native-windows-pgvector-build.json;
# build-native-windows-input.rb takes OUT with --pgvector and refuses it unless its record is that
# file (as JSON) and every file matches it.
require "digest"
require "fileutils"
require "json"
require "open3"
require "optparse"
require "tmpdir"
require_relative "native_windows_sources"

VERSION = "0.8.7"
BUILD_DRIVE = "B:"
VSWHERE = File.join(ENV.fetch("ProgramFiles(x86)", "C:/Program Files (x86)"), "Microsoft Visual Studio/Installer/vswhere.exe")
# Windows' own tar, by its full path: under Git's bash, `tar` is Git's GNU tar, which takes the D: of
# a path for a remote host and can't read a zip.
TAR = File.join(ENV.fetch("SystemRoot", "C:/Windows"), "System32/tar.exe")
# What vector.dll may load: the server, and the C runtime and Windows the EDB server loads too.
ALLOWED_IMPORTS = /\A(?:postgres\.exe|kernel32\.dll|vcruntime140(?:_1)?\.dll|api-ms-win-crt-[a-z0-9-]+\.dll)\z/

def local_time = Time.now.strftime("%-I:%M:%S %p %Z")

def say(text)
    puts "[#{local_time}] #{text}"
    $stdout.flush
end

def run(*command, env: {}, chdir: nil)
    options = {}
    options[:chdir] = chdir if chdir
    output, status = Open3.capture2e(env, *command, **options)
    abort "#{command.first(4).join(' ')} failed (#{status.exitstatus}):\n#{output.lines.last(40).join}" unless status.success?
    output
end

# The DLL names a PE image imports, lowercased (an x64 PE32+ image only).
def pe_imports(path)
    data = File.binread(path)
    pe = data[0x3c, 4].unpack1("V")
    abort "Not a PE image: #{path}" unless data[0, 2] == "MZ" && data[pe, 4] == "PE\0\0"
    abort "Not an x64 image: #{path}" unless data[pe + 4, 2].unpack1("v") == 0x8664
    sections = data[pe + 6, 2].unpack1("v")
    optional = pe + 24
    abort "Not a PE32+ image: #{path}" unless data[optional, 2].unpack1("v") == 0x20b
    import_rva = data[optional + 120, 4].unpack1("V")
    table = optional + data[pe + 20, 2].unpack1("v")
    ranges = (0...sections).map do |index|
        size, address, raw_size, raw = data[table + index * 40 + 8, 16].unpack("VVVV")
        [address, [size, raw_size].max, raw]
    end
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

options = {}
OptionParser.new do |opts|
    opts.on("--cache DIR") { |value| options[:cache] = value }
    opts.on("--out DIR") { |value| options[:out] = value }
    opts.on("--vs-bootstrapper FILE") { |value| options[:bootstrapper] = value }
end.parse!
%i[cache out].each { |key| abort "--#{key} is required" unless options[key] }
abort "Run this on Windows x64" unless RUBY_PLATFORM.match?(/x64-mingw|x64-mswin|x64-ucrt/)
cache = File.expand_path(options[:cache])
out = File.expand_path(options[:out])
abort "The output must be an empty directory: #{out}" if File.exist?(out) && !(File.directory?(out) && Dir.empty?(out))
abort "No vswhere.exe: install the Visual Studio 2022 Build Tools" unless File.file?(VSWHERE)
vs = run(VSWHERE, "-latest", "-products", "*", "-requires", "Microsoft.VisualStudio.Component.VC.Tools.x86.x64",
    "-property", "installationPath").strip
vcvars = File.join(vs, "VC/Auxiliary/Build/vcvars64.bat")
abort "No C++ x64 build tools (#{vcvars})" unless File.file?(vcvars)
# The Build Tools bootstrapper the tools were installed with (--vs-bootstrapper): its Authenticode
# status and signer, as Windows reports them, for the record.
bootstrapper = nil
if options[:bootstrapper]
    file = File.expand_path(options[:bootstrapper]).tr("/", "\\")
    query = "$s = Get-AuthenticodeSignature -LiteralPath '#{file.gsub("'", "''")}'; " \
        "\"$($s.Status)|$($s.SignerCertificate.Subject)\""
    status, signer = run("powershell.exe", "-NoProfile", "-NonInteractive", "-Command", query).strip.split("|", 2)
    abort "The Build Tools bootstrapper's signature is #{status}" unless status == "Valid"
    bootstrapper = { "file" => File.basename(file), "sha256" => Digest::SHA256.file(file).hexdigest,
                     "signature" => status, "signer" => signer }
end

pg_zip = fetch_pinned(cache, "postgresql")
vector_tgz = fetch_pinned(cache, "pgvector")
say "sources match their pins"

FileUtils.mkdir_p(out)
abort "#{BUILD_DRIVE} is in use" if File.exist?("#{BUILD_DRIVE}/")
Dir.mktmpdir(".pgvector-", out) do |folder|
    run("subst", BUILD_DRIVE, folder.tr("/", "\\"))
    work = "#{BUILD_DRIVE}/"
    %w[pg vector].each { |name| FileUtils.mkdir_p(File.join(work, name)) }
    run(TAR, "-x", "-f", pg_zip, "-C", File.join(work, "pg"))
    run(TAR, "-x", "-z", "-f", vector_tgz, "-C", File.join(work, "vector"))
    pgroot = File.join(work, "pg/pgsql")
    %w[include/server/postgres.h lib/postgres.lib bin/postgres.exe].each do |file|
        abort "The EDB archive has no #{file}" unless File.file?(File.join(pgroot, file))
    end
    source = File.join(work, "vector/pgvector-#{VERSION}")
    # The Visual Studio x64 environment, as vcvars64.bat sets it, then nmake in it.
    # A batch file, so cmd's quoting rules never meet Ruby's.
    environment_cmd = File.join(work, "environment.cmd")
    File.write(environment_cmd, "@call \"#{vcvars.tr('/', '\\')}\" >nul\r\n@set\r\n")
    environment = run("cmd.exe", "/d", "/c", environment_cmd.tr("/", "\\")).lines.filter_map do |line|
        key, value = line.chomp.split("=", 2)
        [key, value] if key && value && !key.empty?
    end.to_h
    # cl with no arguments prints its version banner (and a usage line); its status is not the point.
    banner, = Open3.capture2e(environment, "cmd.exe", "/d", "/c", "cl")
    compiler = banner.lines.first.to_s.strip
    # /Brepro, through the variables cl and link read their options from: no build time in the files.
    run("nmake", "/nologo", "/F", "Makefile.win",
        env: environment.merge("PGROOT" => pgroot.tr("/", "\\"), "CL" => "/Brepro", "LINK" => "/Brepro"), chdir: source)
    dll = File.join(source, "vector.dll")
    abort "nmake made no vector.dll" unless File.file?(dll)
    imports = pe_imports(dll)
    unexpected = imports.reject { |name| ALLOWED_IMPORTS.match?(name) }
    abort "vector.dll loads #{unexpected.join(', ')}" unless unexpected.empty?
    say "vector.dll imports #{imports.join(', ')}"

    staged = File.join(work, "out")
    FileUtils.mkdir_p(File.join(staged, "sql"))
    FileUtils.cp(dll, staged)
    FileUtils.cp(File.join(source, "vector.control"), staged)
    scripts = Dir.glob(File.join(source, "sql/vector--*.sql")).sort
    abort "pgvector #{VERSION} has no install script" unless scripts.any? { |file| File.basename(file) == "vector--#{VERSION}.sql" }
    scripts.each { |file| FileUtils.cp(file, File.join(staged, "sql")) }
    files = Dir.glob(File.join(staged, "**/*")).select { |file| File.file?(file) }.sort.to_h do |file|
        [file.delete_prefix("#{staged}/"), Digest::SHA256.file(file).hexdigest]
    end
    record = {
        "format" => 1,
        "pgvector" => { "version" => VERSION }.merge(WINDOWS_SOURCES.fetch("pgvector").slice(:url, :digest).transform_keys(&:to_s)),
        "postgresql" => WINDOWS_SOURCES.fetch("postgresql").slice(:url, :digest).transform_keys(&:to_s),
        "built_by" => "desktop/scripts/build-native-windows-pgvector.rb",
        "compiler" => compiler,
        "build_tools" => { "installation" => vs, "bootstrapper" => bootstrapper },
        "imports" => imports,
        "files" => files,
    }
    File.write(File.join(staged, "pgvector-build.json"), JSON.pretty_generate(record) + "\n")
    # From the folder's own path: a rename does not cross drive letters.
    Dir.children(staged).each { |name| File.rename(File.join(folder, "out", name), File.join(out, name)) }
    puts JSON.pretty_generate(record)
    say "DONE #{out}"
ensure
    system("subst", BUILD_DRIVE, "/D")
end
