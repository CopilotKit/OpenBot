# Rebuilds the parts of the Apple Silicon native input that its build Mac made too new, so every
# binary in the runtime loads on the native app's minimum macOS (the native overlay's
# bundle.macOS.minimumSystemVersion).
#
#   ruby rebuild-native-mac-input.rb --input DIR --manifest-sha256 PIN --out DIR --cache DIR
#
# The input is the bundled resource tree build-native-runtime.rb takes. A Mac's Homebrew builds
# for that Mac's own macOS, and Homebrew now publishes bottles only for the newest macOS, so:
#   1. Bun: the official Bun release (built for macOS 13.0) replaces intelligence/bin/bun, and each
#      `bun build --compile` program keeps its module graph but gets the official Bun under it.
#      The graph is moved byte for byte, so the program is the one that was approved; the Bun
#      versions must match, which step 1 checks.
#   2. GLib, PCRE2, zstd and libunistring: built from pinned sources for the native minimum, with
#      their install names pointing beside them, as the input's other libraries do.
#   3. The new tree must pass the same floor check build-native-runtime.rb makes; then its
#      manifest is written over the new bytes. Executable flags and every other file are kept.
# Writes OUT/embedded-postgres/ and OUT/receipt.json. CACHE keeps downloads and builds between runs.
require "digest"
require "fileutils"
require "json"
require "open3"
require "optparse"
require "tmpdir"
require_relative "native_runtime_inventory"
require_relative "native_mac_macho"

MAC_TARGET = "aarch64-apple-darwin"
BUN_VERSION = "1.4.4"
BUN_RELEASE = {
    url: "https://github.com/oven-sh/bun/releases/download/bun-v#{BUN_VERSION}/bun-darwin-aarch64.zip",
    sha256: "c240d7f0ccb90c263a849fcdb09b7ee62630d921348ed6aafda86b9d577bc510",
}.freeze
SOURCES = {
    "pcre2" => {
        url: "https://github.com/PCRE2Project/pcre2/releases/download/pcre2-10.49/pcre2-10.49.tar.bz2",
        sha256: "53c156e1ba416a20da8e65395daa132da0d80e76910424caca3fcdae7831d384",
    },
    "zstd" => {
        url: "https://github.com/meta/zstd/archive/refs/tags/v1.6.0.tar.gz",
        sha256: "289bb207935e5b4f241239f9832e665fa6b9636c3f87f479e125371e13842b8e",
    },
    "libunistring" => {
        url: "https://ftp.gnu.org/gnu/libunistring/libunistring-1.5.tar.gz",
        sha256: "5b0ecd46cbf225375f20ab4056197e66a7ac590e2684c069af407ae3383c9d81",
    },
    "glib" => {
        url: "https://download.gnome.org/sources/glib/2.90/glib-2.90.3.tar.xz",
        sha256: "03210c169b2e5f122fd7e12070c7423f4fbf9139cecdeb9c6a11ef4d46773574",
    },
}.freeze
# The libraries step 2 replaces, all beside QEMU.
LIBRARY_DIR = "computer-vm/lib"
LIBRARIES = %w[
    libglib-2.0.0.dylib libgobject-2.0.0.dylib libgio-2.0.0.dylib libgmodule-2.0.0.dylib
    libpcre2-8.0.dylib libzstd.1.dylib libunistring.5.dylib
].freeze
BUILD_TOOLS = %w[meson==1.10.1 ninja==1.13.0 packaging==25.0].freeze
GETTEXT = "/opt/homebrew/opt/gettext"
SDK_FFI = "usr/include/ffi"

def usage
    "Usage: ruby rebuild-native-mac-input.rb --input DIR --manifest-sha256 PIN --out DIR --cache DIR"
end

def run(*command, env: {}, chdir: nil, log: nil)
    options = chdir ? { chdir: chdir } : {}
    output, status = Open3.capture2e(env, *command, **options)
    File.binwrite(log, output, mode: "ab") if log
    abort "#{command.first(3).join(' ')} failed (#{status.exitstatus}): #{output.lines.last(30).join}" unless status.success?
    output
end

def fetch(cache, name, source)
    path = File.join(cache, "downloads", File.basename(source.fetch(:url)))
    unless File.file?(path) && Digest::SHA256.file(path).hexdigest == source.fetch(:sha256)
        FileUtils.mkdir_p(File.dirname(path))
        run("curl", "-fsSL", "--retry", "3", "-o", "#{path}.part", source.fetch(:url))
        File.rename("#{path}.part", path)
    end
    abort "#{name} does not match its pinned SHA-256" unless Digest::SHA256.file(path).hexdigest == source.fetch(:sha256)
    path
end

def unpack(archive, into)
    FileUtils.rm_rf(into)
    FileUtils.mkdir_p(into)
    run("tar", "-xf", archive, "-C", into, "--strip-components", "1")
    into
end

# Bun's version as a program reports it. A compiled program acts as Bun itself with BUN_BE_BUN=1.
def bun_version(path)
    run(path, "--version", env: { "BUN_BE_BUN" => "1" }).strip
end

def official_bun(cache)
    zip = fetch(cache, "bun", BUN_RELEASE)
    directory = File.join(cache, "bun-#{BUN_VERSION}")
    FileUtils.rm_rf(directory)
    run("ditto", "-x", "-k", zip, directory)
    bun = File.join(directory, "bun-darwin-aarch64", "bun")
    abort "The official Bun reports #{bun_version(bun)}, not #{BUN_VERSION}" unless bun_version(bun) == BUN_VERSION
    unsigned = File.join(directory, "bun-unsigned")
    FileUtils.cp(bun, unsigned)
    run("codesign", "--remove-signature", unsigned)
    [bun, unsigned]
end

# Builds the four libraries for `minimum` into CACHE/prefix-MINIMUM, once.
def build_libraries(cache, minimum)
    target = format_macos_version(minimum)
    prefix = File.join(cache, "prefix-#{target}")
    stamp = File.join(prefix, ".built")
    return prefix if File.file?(stamp) && File.read(stamp) == JSON.generate(SOURCES)

    abort "Building GLib needs gettext's libintl at #{GETTEXT} (brew install gettext)" unless
        File.file?(File.join(GETTEXT, "lib/libintl.8.dylib"))
    logs = File.join(cache, "logs-#{target}")
    FileUtils.mkdir_p(logs)
    work = File.join(cache, "build-#{target}")
    tools = File.join(cache, "build-tools")
    unless File.executable?(File.join(tools, "bin/meson"))
        run("/usr/bin/python3", "-m", "venv", tools)
        run(File.join(tools, "bin/pip"), "install", "--quiet", *BUILD_TOOLS, log: File.join(logs, "tools.log"))
    end
    sdk = run("xcrun", "--show-sdk-path").strip
    # The SDK has libffi but no pkg-config file for it; GLib finds it through this one.
    pkgconfig = File.join(cache, "pkgconfig-#{target}")
    FileUtils.mkdir_p(pkgconfig)
    File.write(File.join(pkgconfig, "libffi.pc"),
        "Name: libffi\nDescription: libffi from the macOS SDK\nVersion: 3.4.0\n" \
        "Libs: -lffi\nCflags: -I#{File.join(sdk, SDK_FFI)}\n")
    flags = "-mmacosx-version-min=#{target}"
    env = {
        "MACOSX_DEPLOYMENT_TARGET" => target,
        "CFLAGS" => "-O2 #{flags}",
        "CXXFLAGS" => "-O2 #{flags}",
        "LDFLAGS" => flags,
        "PATH" => "#{File.join(tools, 'bin')}:/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin",
        # Only these libraries, never the build Mac's own Homebrew ones.
        "PKG_CONFIG_LIBDIR" => "#{File.join(prefix, 'lib/pkgconfig')}:#{pkgconfig}",
        "PKG_CONFIG_PATH" => "",
    }
    jobs = run("sysctl", "-n", "hw.ncpu").strip
    # Each library once per source pin; GLib last, over PCRE2.
    step = lambda do |name, &build|
        done = File.join(prefix, ".built-#{name}")
        next if File.file?(done) && File.read(done) == SOURCES.fetch(name).fetch(:sha256)

        source = unpack(fetch(cache, name, SOURCES.fetch(name)), File.join(work, name))
        build.call(source, File.join(logs, "#{name}.log"))
        File.write(done, SOURCES.fetch(name).fetch(:sha256))
    end

    step.call("pcre2") do |source, log|
        run("./configure", "--prefix=#{prefix}", "--disable-static", "--enable-jit", env: env, chdir: source, log: log)
        run("make", "-j#{jobs}", env: env, chdir: source, log: log)
        run("make", "install", env: env, chdir: source, log: log)
    end
    step.call("zstd") do |source, log|
        run("make", "-j#{jobs}", "-C", "lib", "lib-release", env: env, chdir: source, log: log)
        run("make", "-C", "lib", "install", "PREFIX=#{prefix}", env: env, chdir: source, log: log)
    end
    step.call("libunistring") do |source, log|
        run("./configure", "--prefix=#{prefix}", "--disable-static", env: env, chdir: source, log: log)
        run("make", "-j#{jobs}", env: env, chdir: source, log: log)
        run("make", "install", env: env, chdir: source, log: log)
    end
    step.call("glib") do |source, log|
        # GLib's meson looks for libintl with the compiler's own search paths.
        intl = env.merge("CPATH" => File.join(GETTEXT, "include"), "LIBRARY_PATH" => File.join(GETTEXT, "lib"))
        run("meson", "setup", "build", "--prefix=#{prefix}", "--libdir=lib", "--buildtype=release",
            "--wrap-mode=nofallback", "-Ddefault_library=shared", "-Dtests=false", "-Dintrospection=disabled",
            "-Ddtrace=disabled", "-Dsystemtap=disabled", "-Dman-pages=disabled", "-Ddocumentation=false",
            env: intl, chdir: source, log: log)
        run("meson", "compile", "-C", "build", env: intl, chdir: source, log: log)
        run("meson", "install", "-C", "build", env: intl, chdir: source, log: log)
    end

    File.write(stamp, JSON.generate(SOURCES))
    prefix
end

# A built library, made to load from beside its caller like the rest of the input's libraries.
def place_library(built, destination, prefix)
    FileUtils.cp(File.realpath(built), destination)
    File.chmod(0o755, destination)
    name = File.basename(destination)
    run("install_name_tool", "-id", "@loader_path/#{name}", destination)
    run("otool", "-L", destination).lines.drop(2).each do |line|
        dependency = line.strip.split(" (").first
        next if dependency.start_with?("/usr/lib/", "/System/", "@loader_path/")

        if dependency.start_with?("#{prefix}/lib/", "#{GETTEXT}/lib/")
            run("install_name_tool", "-change", dependency, "@loader_path/#{File.basename(dependency)}", destination)
        else
            abort "#{name} links #{dependency}, which the runtime does not carry"
        end
    end
    run("codesign", "--force", "--sign", "-", "--timestamp=none", destination)
end

options = {}
parser = OptionParser.new do |opts|
    opts.banner = usage
    opts.on("--input DIR") { |value| options[:input] = value }
    opts.on("--manifest-sha256 PIN") { |value| options[:pin] = value }
    opts.on("--out DIR") { |value| options[:out] = value }
    opts.on("--cache DIR") { |value| options[:cache] = value }
end
begin
    parser.parse!(ARGV)
rescue OptionParser::ParseError => error
    abort "#{error.message}\n#{usage}"
end
missing = %i[input pin out cache].reject { |key| options[key] }
abort "Missing #{missing.map { |key| "--#{key == :pin ? 'manifest-sha256' : key}" }.join(', ')}\n#{usage}" unless missing.empty?
abort "Unexpected arguments: #{ARGV.join(' ')}\n#{usage}" unless ARGV.empty?
abort "--manifest-sha256 must be a lowercase SHA-256" unless SHA256.match?(options[:pin])
abort "Run this on an Apple Silicon Mac" unless RUBY_PLATFORM.include?("arm64-darwin")

source = File.realpath(options[:input])
output = File.expand_path(options[:out])
abort "The output must be an empty directory: #{output}" if File.exist?(output) && !(File.directory?(output) && Dir.empty?(output))
abort "The output must be outside the input tree" if output == source || output.start_with?("#{source}/")
cache = File.expand_path(options[:cache])
FileUtils.mkdir_p(cache)
minimum = native_mac_minimum

input_manifest_bytes = read_pinned(File.join(source, MANIFEST), options[:pin], "bundled manifest")
manifest = verify_manifest(input_manifest_bytes)
abort "The bundled manifest is for #{manifest.fetch('target')}, not #{MAC_TARGET}" unless manifest.fetch("target") == MAC_TARGET
records = manifest.fetch("files")
verify_inventory(source, records)

# 1. Bun.
official, unsigned_base = official_bun(cache)
# Only the Bun programs the build Mac made too new; one built on the official Bun already loads.
bun_programs = records.keys.sort.select do |relative|
    path = File.join(source, relative)
    records.fetch(relative).fetch("executable") && bun_section(path) &&
        (mach_o_minimum_os(path) <=> minimum) == 1
end
bun_programs.each do |relative|
    version = bun_version(File.join(source, relative))
    abort "#{relative} carries Bun #{version}; its module graph moves only onto the same version, #{BUN_VERSION}" unless
        version == BUN_VERSION
end

prefix = build_libraries(cache, minimum)

File.umask(0o022)
FileUtils.mkdir_p(output)
Dir.mktmpdir(".rebuild-native-mac-input-", output) do |work|
    tree = File.join(work, PROFILE)
    run("/bin/cp", "-cRp", source, tree)
    changed = []
    bun_programs.each do |relative|
        path = File.join(tree, relative)
        mode = File.stat(path).mode & 0o777
        payload = bun_payload(path)
        if payload
            File.binwrite(path, inject_bun_payload(unsigned_base, payload))
            run("codesign", "--force", "--sign", "-", "--timestamp=none", path)
            moved = bun_payload(path)
            abort "#{relative}: the module graph did not survive the move" unless moved == payload
        else
            FileUtils.cp(official, path)
        end
        File.chmod(mode, path)
        abort "#{relative} no longer reports Bun #{BUN_VERSION}" unless bun_version(path) == BUN_VERSION
        changed << relative
    end

    # 2. The libraries.
    LIBRARIES.each do |name|
        relative = File.join(LIBRARY_DIR, name)
        abort "The input carries no #{relative}" unless records.key?(relative)
        destination = File.join(tree, relative)
        mode = File.stat(destination).mode & 0o777
        place_library(File.join(prefix, "lib", name), destination, prefix)
        File.chmod(mode, destination)
        changed << relative
    end

    # 3. The floor, then the manifest over the new bytes.
    check_mac_floor(tree, minimum, "The rebuilt input")
    new_records = records.keys.sort.to_h do |relative|
        [relative, {
            "sha256" => Digest::SHA256.file(File.join(tree, relative)).hexdigest,
            "executable" => records.fetch(relative).fetch("executable"),
        }]
    end
    manifest_bytes = JSON.pretty_generate(manifest.merge("files" => new_records)) + "\n"
    File.binwrite(File.join(tree, MANIFEST), manifest_bytes)
    File.chmod(0o644, File.join(tree, MANIFEST))
    verify_inventory(tree, new_records)

    receipt = {
        "target" => MAC_TARGET,
        "minimum_macos" => format_macos_version(minimum),
        "input_manifest_sha256" => options[:pin],
        "manifest_sha256" => Digest::SHA256.hexdigest(manifest_bytes),
        "bun" => { "version" => BUN_VERSION, "sha256" => BUN_RELEASE.fetch(:sha256) },
        "sources" => SOURCES.transform_values { |source_pin| source_pin.fetch(:sha256) },
        "changed" => changed.sort,
    }
    receipt_bytes = JSON.pretty_generate(receipt) + "\n"
    File.binwrite(File.join(work, "receipt.json"), receipt_bytes)
    File.rename(tree, File.join(output, PROFILE))
    File.rename(File.join(work, "receipt.json"), File.join(output, "receipt.json"))
    puts receipt_bytes
end
