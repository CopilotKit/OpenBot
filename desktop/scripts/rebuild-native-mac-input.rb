# Rebuilds the parts of the Apple Silicon native input that its build Mac took from Homebrew or made
# too new, so every binary in the runtime comes from an upstream release or an upstream source build,
# and loads on the native app's minimum macOS (the native overlay's
# bundle.macOS.minimumSystemVersion).
#
#   ruby rebuild-native-mac-input.rb --input DIR --manifest-sha256 PIN --intelligence DIR \
#       --backend-repo DIR --backend-commit SHA --out DIR --cache DIR
#
# --backend-commit is the backend commit the input's server (openbot/bin/openbot) was built from.
# Before it writes anything, the script refuses it unless it contains every
# NativeInputSources::BACKEND commit (git ancestry in --backend-repo); computer-vm/provenance.json
# records it as "backend" (the commits it was found to contain).
#
# The input is the bundled resource tree build-native-runtime.rb takes. Homebrew may build nothing
# that ships (its bottles are built for the newest macOS only, and the rule is upstream only), so:
#   1. Bun: the official Bun release (built for macOS 13.0) replaces intelligence/bin/bun, and each
#      `bun build --compile` program keeps its module graph but gets the official Bun under it.
#      The graph is moved byte for byte, so the program is the one that was approved; the Bun
#      versions must match, which step 1 checks.
#   2. The Computer (computer-vm/): QEMU and the libraries it loads are built from pinned upstream
#      sources for the native minimum, with only what the Computer uses (HVF, user networking,
#      virtio, qcow2): pixman, libslirp and libintl link in statically, and GLib, PCRE2, zstd and
#      libfdt (dtc always builds it shared) sit beside QEMU with install names that point there. The firmware comes from the same QEMU
#      release. Its notices, provenance.json and SHA256SUMS are written anew; qemu-egress is built
#      from this repository's committed source (native_egress_build.rb, its commit recorded), never
#      carried over from the input; the policy markers (guest-policy-runtime, recorder-runtime) are
#      written from native_runtime_shipping.rb. Only base.qcow2 is kept (see COMPUTER_KEPT).
#   3. The licence helper (intelligence/bin/operator-license.mjs) is built from this repository's
#      committed source with build-native-operator-license.rb, the Intelligence worktree given by
#      --intelligence and the official Bun, never carried over from the input. Its commit and
#      sha256 go into computer-vm/provenance.json (operator_license), which
#      check-mac-input-carrier.rb holds the shipped bytes to.
#   4. The new tree must pass the floor and Homebrew checks build-native-runtime.rb makes; then its
#      manifest is written over the new bytes. Executable flags and every other file are kept.
# Build tools may come from anywhere, Homebrew included (pkg-config); meson and ninja come from a
# private venv, installed from hash-pinned wheels. Nothing they are or link ships.
# Writes OUT/embedded-postgres/ and OUT/receipt.json. CACHE keeps downloads and builds between runs.
require "digest"
require "fileutils"
require "json"
require "open3"
require "optparse"
require "tmpdir"
require_relative "native_runtime_inventory"
require_relative "native_mac_macho"
require_relative "native_egress_build"
require_relative "native_input_sources"
require_relative "native_runtime_shipping"
require_relative "native_build_pins"

MAC_TARGET = "aarch64-apple-darwin"
BUN_VERSION = "1.4.4"
BUN_RELEASE = {
    url: "https://github.com/oven-sh/bun/releases/download/bun-v#{BUN_VERSION}/bun-darwin-aarch64.zip",
    sha256: "c240d7f0ccb90c263a849fcdb09b7ee62630d921348ed6aafda86b9d577bc510",
}.freeze
# In build order. Each pin is the upstream release's own (QEMU's is signed by its release key,
# dtc's and pixman's match their published sums).
SOURCES = {
    "pcre2" => {
        version: "10.49",
        url: "https://github.com/PCRE2Project/pcre2/releases/download/pcre2-10.49/pcre2-10.49.tar.bz2",
        sha256: "53c156e1ba416a20da8e65395daa132da0d80e76910424caca3fcdae7831d384",
    },
    "zstd" => {
        version: "1.6.0",
        url: "https://github.com/meta/zstd/archive/refs/tags/v1.6.0.tar.gz",
        sha256: "289bb207935e5b4f241239f9832e665fa6b9636c3f87f479e125371e13842b8e",
    },
    "gettext" => {
        version: "1.0",
        url: "https://ftp.gnu.org/gnu/gettext/gettext-1.0.tar.xz",
        sha256: "71132a3fb71e68245b8f2ac4e9e97137d3e5c02f415636eb508ae607bc01add7",
    },
    "glib" => {
        version: "2.90.3",
        url: "https://download.gnome.org/sources/glib/2.90/glib-2.90.3.tar.xz",
        sha256: "03210c169b2e5f122fd7e12070c7423f4fbf9139cecdeb9c6a11ef4d46773574",
    },
    "dtc" => {
        version: "1.7.2",
        url: "https://www.kernel.org/pub/software/utils/dtc/dtc-1.7.2.tar.xz",
        sha256: "92d8ca769805ae1f176204230438fe52808f4e1c7944053c9eec0e649b237539",
    },
    "pixman" => {
        version: "0.46.4",
        url: "https://cairographics.org/releases/pixman-0.46.4.tar.gz",
        sha256: "d09c44ebc3bd5bee7021c79f922fe8fb2fb57f7320f55e97ff9914d2346a591c",
    },
    # Debian's original source archive of the v4.9.1 tag (commit 9c744e1e52aa), stored by its SHA-1
    # on snapshot.debian.org so the file can't change; the SHA-256 is the one in Debian's signed
    # libslirp_4.9.1-1.dsc. GitLab generates its tag archives on request, so their bytes can change.
    "libslirp" => {
        version: "4.9.1",
        url: "https://snapshot.debian.org/file/f4d94ea1ac0581748d1ac17d67dcc16158c59b1b/libslirp_4.9.1.orig.tar.bz2",
        sha256: "3caff6e2de445f4995629d4929c55419f661b2b1d14f12481e155a71c1e8f811",
    },
    "qemu" => {
        version: "10.2.0",
        url: "https://download.qemu.org/qemu-10.2.0.tar.xz",
        sha256: "9e30ad1b8b9f7b4463001582d1ab297f39cfccea5d08540c0ca6d6672785883a",
    },
}.freeze
# The smallest QEMU the Computer runs on (native_computer_vm.rs): aarch64 `virt` under HVF, user
# networking (slirp) and a unix-socket stream netdev, virtio block, net, serial and SCSI, pflash
# firmware, QMP, qcow2 with zstd; qemu-img for its overlays. No display, audio, VNC, TLS, SSH,
# curl, USB or image codecs.
# The default device set stays: `virt` and the virtio devices are in it, and trimming it breaks
# QEMU's own link (ACPI needs CXL).
QEMU_CONFIGURE = %w[
    --target-list=aarch64-softmmu --without-default-features
    --enable-system --enable-tools --enable-hvf --enable-tcg --enable-slirp --enable-zstd
    --enable-fdt=system --enable-pixman --audio-drv-list= --disable-docs --disable-guest-agent
    --disable-install-blobs
].freeze
# What the Computer reads from computer-vm/share, all from QEMU's pc-bios.
FIRMWARE = {
    "edk2-aarch64-code.fd" => "edk2-aarch64-code.fd.bz2",
    "edk2-arm-vars.fd" => "edk2-arm-vars.fd.bz2",
    "edk2-licenses.txt" => "edk2-licenses.txt",
    "efi-virtio.rom" => "efi-virtio.rom",
    "pxe-virtio.rom" => "pxe-virtio.rom",
}.freeze
COMPUTER = "computer-vm"
QEMU_PROGRAMS = %w[qemu-system-aarch64 qemu-img].freeze
# Kept as it is: the guest image. It never ships in the runtime (build-native-runtime.rb takes it
# out); the guest that ships is built from this repository by guest-image.yml on main, approved by a
# reviewer named in its environment, and published only when its receipt matches
# desktop/native-vnext/guest-image/pinned.json (native-part-publish.yml). The guest policy (the network protection inside the guest)
# is built into that image from desktop/native-vnext/qemu-guest. Nothing else is kept: qemu-egress is
# built here (native_egress_build.rb), and the markers are written from native_runtime_shipping.rb.
COMPUTER_KEPT = %w[base.qcow2].freeze
MARKERS = {
    NativeRuntimeShipping::GUEST_POLICY => NativeRuntimeShipping::GUEST_POLICY_VERSION,
    NativeRuntimeShipping::RECORDER => NativeRuntimeShipping::RECORDER_PROFILE,
}.freeze
LICENSE_FILE = /\A(?:COPYING|LICEN[CS]E|COPYRIGHT|README\.license)/i
# meson, ninja, packaging and tomli, each pinned to its wheel's SHA-256 (native_build_pins.rb).
BUILD_TOOLS = NativeBuildPins.build_tool_requirements
SDK_FFI = "usr/include/ffi"
# Built against the newest SDK for an older minimum, a call to an API above the minimum compiles
# to a weak import that is NULL on the older macOS. These make such a call, outside an
# availability check, a compile error in every source build (configure probes that include the
# SDK header then find the API absent). build-native-runtime.rb's weak-import check backs this up.
AVAILABILITY_FLAGS = %w[-Werror=unguarded-availability-new -Werror=unguarded-availability].freeze
# GLib functions newer than the native minimum that GLib's probes would find anyway (see glib).
GLIB_ABSENT_FUNCTIONS = %w[pipe2].freeze

def usage
    "Usage: ruby rebuild-native-mac-input.rb --input DIR --manifest-sha256 PIN --intelligence DIR " \
        "--backend-repo DIR --backend-commit SHA --out DIR --cache DIR"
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

def meson_build(source, prefix, env, log, *options)
    run("meson", "setup", "build", "--prefix=#{prefix}", "--libdir=lib", "--buildtype=release",
        "--wrap-mode=nofallback", *options, env: env, chdir: source, log: log)
    run("meson", "compile", "-C", "build", env: env, chdir: source, log: log)
    run("meson", "install", "-C", "build", env: env, chdir: source, log: log)
end

# Builds QEMU and its libraries for `minimum` into CACHE/prefix-MINIMUM, once per set of pins.
# Returns [prefix, CACHE/build-MINIMUM] (the unpacked sources, for their notices).
def build_computer(cache, minimum)
    target = format_macos_version(minimum)
    prefix = File.join(cache, "prefix-#{target}")
    work = File.join(cache, "build-#{target}")
    stamp = File.join(prefix, ".built")
    pins = JSON.generate([SOURCES, QEMU_CONFIGURE, AVAILABILITY_FLAGS, GLIB_ABSENT_FUNCTIONS])
    return [prefix, work] if File.file?(stamp) && File.read(stamp) == pins

    logs = File.join(cache, "logs-#{target}")
    FileUtils.mkdir_p(logs)
    tools = File.join(cache, "build-tools")
    tools_stamp = File.join(tools, ".installed")
    unless File.file?(tools_stamp) && File.read(tools_stamp) == BUILD_TOOLS
        NativeBuildPins.fresh_build_tools(tools, log: File.join(logs, "tools.log"))
        File.write(tools_stamp, BUILD_TOOLS)
    end
    sdk = run("xcrun", "--show-sdk-path").strip
    # The SDK has libffi but no pkg-config file for it; GLib finds it through this one.
    pkgconfig = File.join(cache, "pkgconfig-#{target}")
    FileUtils.mkdir_p(pkgconfig)
    File.write(File.join(pkgconfig, "libffi.pc"),
        "Name: libffi\nDescription: libffi from the macOS SDK\nVersion: 3.4.0\n" \
        "Libs: -lffi\nCflags: -I#{File.join(sdk, SDK_FFI)}\n")
    flags = "-mmacosx-version-min=#{target} #{AVAILABILITY_FLAGS.join(' ')}"
    env = {
        "MACOSX_DEPLOYMENT_TARGET" => target,
        "CFLAGS" => "-O2 #{flags}",
        "CXXFLAGS" => "-O2 #{flags}",
        "OBJCFLAGS" => "-O2 #{flags}",
        "LDFLAGS" => "-mmacosx-version-min=#{target}",
        # The system toolchain first; pkg-config may come from Homebrew, as a build tool only.
        "PATH" => "#{File.join(tools, 'bin')}:/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin",
        # Only these libraries, never the build Mac's own Homebrew ones.
        "PKG_CONFIG_LIBDIR" => "#{File.join(prefix, 'lib/pkgconfig')}:#{pkgconfig}",
        "PKG_CONFIG_PATH" => "",
        "CPATH" => "",
        "LIBRARY_PATH" => "",
    }
    jobs = run("sysctl", "-n", "hw.ncpu").strip
    # Each component once per source pin (QEMU: and per configure line), in order.
    step = lambda do |name, &build|
        done = File.join(prefix, ".built-#{name}")
        pin = "#{SOURCES.fetch(name).fetch(:sha256)} #{AVAILABILITY_FLAGS.join(' ')}"
        pin += " #{QEMU_CONFIGURE.join(' ')}" if name == "qemu"
        pin += " absent: #{GLIB_ABSENT_FUNCTIONS.join(' ')}" if name == "glib"
        next if File.file?(done) && File.read(done) == pin

        source = unpack(fetch(cache, name, SOURCES.fetch(name)), File.join(work, name))
        build.call(source, File.join(logs, "#{name}.log"))
        File.write(done, pin)
    end

    step.call("pcre2") do |source, log|
        run("./configure", "--prefix=#{prefix}", "--disable-static", "--enable-jit", env: env, chdir: source, log: log)
        run("make", "-j#{jobs}", env: env, chdir: source, log: log)
        run("make", "install", env: env, chdir: source, log: log)
    end
    step.call("zstd") do |source, log|
        # PREFIX at build time too: zstd's install name comes from it.
        run("make", "-j#{jobs}", "-C", "lib", "lib-release", "PREFIX=#{prefix}", env: env, chdir: source, log: log)
        run("make", "-C", "lib", "install", "PREFIX=#{prefix}", env: env, chdir: source, log: log)
    end
    step.call("gettext") do |source, log|
        # Only libintl, static: GLib links it in, so no libintl ships on its own.
        runtime = File.join(source, "gettext-runtime")
        run("./configure", "--prefix=#{prefix}", "--disable-shared", "--enable-static", "--with-included-gettext",
            "--disable-java", "--disable-csharp", "--disable-libasprintf", "--without-libiconv-prefix",
            "--without-libintl-prefix", env: env, chdir: runtime, log: log)
        run("make", "-j#{jobs}", "-C", "intl", env: env, chdir: runtime, log: log)
        run("make", "-C", "intl", "install", env: env, chdir: runtime, log: log)
    end
    step.call("glib") do |source, log|
        # GLib probes each function with its own prototype, not the SDK header, so the probe
        # finds an API newer than the minimum (pipe2: macOS 27 and later in the SDK) and the
        # library then weak-imports it: NULL on any older macOS, a crash at QEMU's start. Those
        # probes are taken out; GLib falls back to what the minimum has (pipe and fcntl).
        build_file = File.join(source, "meson.build")
        text = File.read(build_file)
        GLIB_ABSENT_FUNCTIONS.each do |function|
            entry = "  '#{function}',\n"
            abort "GLib's meson.build no longer probes #{function} once; check its fallback" unless text.scan(entry).size == 1
            text = text.sub(entry, "")
        end
        File.write(build_file, text)
        # No translations, and libintl (static) found in the prefix only.
        intl = env.merge("CPATH" => File.join(prefix, "include"), "LIBRARY_PATH" => File.join(prefix, "lib"))
        meson_build(source, prefix, intl, log, "-Ddefault_library=shared", "-Dnls=disabled", "-Dtests=false",
            "-Dintrospection=disabled", "-Ddtrace=disabled", "-Dsystemtap=disabled", "-Dman-pages=disabled",
            "-Ddocumentation=false")
    end
    step.call("dtc") do |source, log|
        meson_build(source, prefix, env, log, "-Ddefault_library=static", "-Dtools=false", "-Dpython=disabled",
            "-Dtests=false", "-Dvalgrind=disabled", "-Dyaml=disabled")
    end
    step.call("pixman") do |source, log|
        meson_build(source, prefix, env, log, "-Ddefault_library=static", "-Dtests=disabled", "-Ddemos=disabled",
            "-Dgtk=disabled", "-Dlibpng=disabled", "-Dopenmp=disabled")
    end
    step.call("libslirp") do |source, log|
        meson_build(source, prefix, env, log, "-Ddefault_library=static")
    end
    step.call("qemu") do |source, log|
        # QEMU looks for libfdt with the compiler's own search paths.
        local = env.merge("CPATH" => File.join(prefix, "include"), "LIBRARY_PATH" => File.join(prefix, "lib"))
        run("./configure", "--prefix=#{prefix}", *QEMU_CONFIGURE, env: local, chdir: source, log: log)
        run("make", "-j#{jobs}", env: local, chdir: source, log: log)
        run("make", "install", env: local, chdir: source, log: log)
    end

    File.write(stamp, pins)
    [prefix, work]
end

# The prefix's own libraries a binary loads (absolute install names under the prefix).
def prefix_dependencies(path, prefix)
    run("otool", "-L", path).lines.drop(1).filter_map do |line|
        dependency = line.strip.split(" (").first
        next if dependency == File.join(prefix, "lib", File.basename(path)) && path.end_with?(".dylib")
        next if dependency.start_with?("/usr/lib/", "/System/", "@loader_path/")
        abort "#{File.basename(path)} links #{dependency}, which the runtime does not carry" unless
            dependency.start_with?("#{prefix}/lib/")

        dependency
    end
end

# A built binary, made to load its libraries from computer-vm/lib, like the input's: a program by
# @loader_path/../lib, a library by @loader_path. No rpath survives.
def place_binary(built, destination, prefix, library)
    FileUtils.cp(File.realpath(built), destination)
    File.chmod(0o755, destination)
    name = File.basename(destination)
    run("install_name_tool", "-id", "@loader_path/#{name}", destination) if library
    prefix_dependencies(destination, prefix).each do |dependency|
        reach = library ? "@loader_path" : "@loader_path/../lib"
        run("install_name_tool", "-change", dependency, "#{reach}/#{File.basename(dependency)}", destination)
    end
    mach_o_library_paths(destination).each do |command, path|
        run("install_name_tool", "-delete_rpath", path, destination) if command == "LC_RPATH"
    end
    run("codesign", "--force", "--sign", "-", "--timestamp=none", destination)
end

# The libraries the QEMU programs load, transitively, by their name in the prefix.
def library_closure(prefix)
    pending = QEMU_PROGRAMS.map { |program| File.join(prefix, "bin", program) }
    seen = {}
    until pending.empty?
        prefix_dependencies(pending.shift, prefix).each do |dependency|
            name = File.basename(dependency)
            next if seen.key?(name)

            seen[name] = File.join(prefix, "lib", name)
            abort "The build has no #{dependency}" unless File.file?(seen[name])
            pending << seen[name]
        end
    end
    seen
end

# Rebuilds TREE/computer-vm from the build in `prefix`; `helper` is the licence helper's build
# record and `backend` the server's backend record, both kept in provenance.json. Returns the
# relative paths it wrote.
def rebuild_computer(tree, prefix, sources_dir, helper, backend)
    computer = File.join(tree, COMPUTER)
    kept = COMPUTER_KEPT.to_h { |relative| [relative, File.join(computer, relative)] }.select { |_, path| File.file?(path) }
    abort "The input has no #{COMPUTER}/bin/qemu-egress to replace" unless File.file?(File.join(computer, "bin/qemu-egress"))
    staged = File.join(tree, ".#{COMPUTER}-kept")
    FileUtils.mkdir_p(staged)
    kept.each_key { |relative| FileUtils.mkdir_p(File.dirname(File.join(staged, relative))) }
    kept.each { |relative, path| File.rename(path, File.join(staged, relative)) }
    FileUtils.rm_rf(computer)
    File.rename(staged, computer)
    %w[bin lib share notices].each { |directory| FileUtils.mkdir_p(File.join(computer, directory)) }
    # The markers, from this commit's native_runtime_shipping.rb, never the input's.
    MARKERS.each do |relative, bytes|
        File.binwrite(File.join(tree, relative), bytes)
        File.chmod(0o644, File.join(tree, relative))
    end

    QEMU_PROGRAMS.each do |program|
        place_binary(File.join(prefix, "bin", program), File.join(computer, "bin", program), prefix, false)
    end
    # The carrier, from this commit's source, never the input's old binary.
    egress = NativeEgressBuild.build(File.join(computer, "bin/qemu-egress"))
    library_closure(prefix).each do |name, built|
        place_binary(built, File.join(computer, "lib", name), prefix, true)
    end

    # The firmware, from the same QEMU release.
    pc_bios = File.join(sources_dir, "qemu", "pc-bios")
    FIRMWARE.each do |name, source|
        destination = File.join(computer, "share", name)
        if source.end_with?(".bz2")
            File.binwrite(destination, run("bunzip2", "-c", File.join(pc_bios, source)))
        else
            FileUtils.cp(File.join(pc_bios, source), destination)
        end
        File.chmod(0o644, destination)
    end

    # Each component's licence files, from its own source.
    SOURCES.each_key do |name|
        notices = File.join(computer, "notices", name)
        FileUtils.mkdir_p(notices)
        found = Dir.children(File.join(sources_dir, name)).sort.select do |file|
            LICENSE_FILE.match?(file) && File.file?(File.join(sources_dir, name, file))
        end
        abort "#{name} has no licence file" if found.empty?
        found.each do |file|
            FileUtils.cp(File.join(sources_dir, name, file), File.join(notices, file))
            File.chmod(0o644, File.join(notices, file))
        end
    end

    files = Dir.glob("{bin,lib}/*", base: computer).sort.to_h do |relative|
        origin = if relative == "bin/qemu-egress"
            egress.fetch("origin")
        elsif relative.start_with?("bin/")
            SOURCES.fetch("qemu").fetch(:url)
        else
            library_origin(relative)
        end
        [relative, { "origin" => origin, "sha256" => Digest::SHA256.file(File.join(computer, relative)).hexdigest }]
    end
    provenance = {
        "qemu" => SOURCES.fetch("qemu").fetch(:version),
        "target" => MAC_TARGET,
        "built_by" => "desktop/scripts/rebuild-native-mac-input.rb",
        "qemu_configure" => QEMU_CONFIGURE,
        "sources" => SOURCES.transform_values { |source| source.slice(:version, :url, :sha256).transform_keys(&:to_s) },
        "qemu_egress" => egress,
        "operator_license" => helper,
        "backend" => backend,
        "markers" => MARKERS.to_h do |relative, bytes|
            [relative, { "origin" => "desktop/scripts/native_runtime_shipping.rb at #{egress.fetch('commit')}",
                         "sha256" => Digest::SHA256.hexdigest(bytes) }]
        end,
        "files" => files,
        "firmware" => FIRMWARE.keys.to_h do |name|
            [name, { "origin" => SOURCES.fetch("qemu").fetch(:url),
                     "sha256" => Digest::SHA256.file(File.join(computer, "share", name)).hexdigest }]
        end,
    }
    File.write(File.join(computer, "provenance.json"), JSON.pretty_generate(provenance) + "\n")
    sums = Dir.glob("**/*", base: computer).sort.select do |relative|
        File.file?(File.join(computer, relative)) && !%w[SHA256SUMS base.qcow2].include?(relative)
    end
    File.write(File.join(computer, "SHA256SUMS"),
        sums.map { |relative| "#{Digest::SHA256.file(File.join(computer, relative)).hexdigest}  #{relative}\n" }.join)
    %w[provenance.json SHA256SUMS].each { |name| File.chmod(0o644, File.join(computer, name)) }
    Dir.glob("#{COMPUTER}/**/*", base: tree).sort.select { |relative| File.file?(File.join(tree, relative)) } -
        kept.keys.map { |relative| File.join(COMPUTER, relative) }
end

# The source a library in computer-vm/lib was built from.
def library_origin(relative)
    name = case File.basename(relative)
    when /\Alibpcre2/ then "pcre2"
    when /\Alibzstd/ then "zstd"
    when /\Alibfdt/ then "dtc"
    when /\Alib(?:glib|gobject|gio|gmodule|gthread)-2\.0/ then "glib"
    else abort "#{relative}: no pinned source builds it"
    end
    SOURCES.fetch(name).fetch(:url)
end

options = {}
parser = OptionParser.new do |opts|
    opts.banner = usage
    opts.on("--input DIR") { |value| options[:input] = value }
    opts.on("--manifest-sha256 PIN") { |value| options[:pin] = value }
    opts.on("--intelligence DIR") { |value| options[:intelligence] = value }
    opts.on("--backend-repo DIR") { |value| options[:backend_repo] = value }
    opts.on("--backend-commit SHA") { |value| options[:backend_commit] = value }
    opts.on("--out DIR") { |value| options[:out] = value }
    opts.on("--cache DIR") { |value| options[:cache] = value }
end
begin
    parser.parse!(ARGV)
rescue OptionParser::ParseError => error
    abort "#{error.message}\n#{usage}"
end
missing = %i[input pin intelligence backend_repo backend_commit out cache].reject { |key| options[key] }
abort "Missing #{missing.map { |key| "--#{key == :pin ? 'manifest-sha256' : key.to_s.tr('_', '-')}" }.join(', ')}\n#{usage}" unless missing.empty?
abort "Unexpected arguments: #{ARGV.join(' ')}\n#{usage}" unless ARGV.empty?
abort "--manifest-sha256 must be a lowercase SHA-256" unless SHA256.match?(options[:pin])
abort "Run this on an Apple Silicon Mac" unless RUBY_PLATFORM.include?("arm64-darwin")
backend = NativeInputSources.check_backend(options[:backend_repo], options[:backend_commit])
puts "The backend commit contains every required commit (#{backend.fetch('contains').size})"

source = File.realpath(options[:input])
output = File.expand_path(options[:out])
abort "The output must be an empty directory: #{output}" if File.exist?(output) && !(File.directory?(output) && Dir.empty?(output))
abort "The output must be outside the input tree" if output == source || output.start_with?("#{source}/")
cache = File.expand_path(options[:cache])
FileUtils.mkdir_p(cache)
intelligence = File.realpath(options[:intelligence])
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

# The one npm package the licence verifier imports; --intelligence can be a checkout with none installed.
NativeBuildPins.locked_npm_package(intelligence, "zod", File.join(cache, "downloads"))

prefix, sources_dir = build_computer(cache, minimum)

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

    # 3. The licence helper, from this commit's source, never the input's old bundle.
    helper_path = File.join(tree, NativeInputSources::HELPER_FILE)
    abort "The input has no #{NativeInputSources::HELPER_FILE} to replace" unless File.file?(helper_path)
    helper = NativeInputSources.build_helper(intelligence, official, helper_path)

    # 2. The Computer (its provenance.json records the helper's build).
    written = rebuild_computer(tree, prefix, sources_dir, helper, backend)

    # 4. The floor, weak-import and Homebrew checks, then the manifest over the new bytes.
    check_mac_floor(tree, minimum, "The rebuilt input")
    check_mac_weak_imports(tree, minimum, "The rebuilt input")
    check_no_homebrew(tree, "The rebuilt input", skip: [MANIFEST, GUEST])
    files = Dir.glob("**/*", File::FNM_DOTMATCH, base: tree).sort.select do |relative|
        relative != MANIFEST && File.lstat(File.join(tree, relative)).file?
    end
    new_records = files.to_h do |relative|
        path = File.join(tree, relative)
        executable = records.key?(relative) && !written.include?(relative) ? records.fetch(relative).fetch("executable") : !mach_o_slices(path).empty?
        [relative, { "sha256" => Digest::SHA256.file(path).hexdigest, "executable" => executable }]
    end
    manifest_bytes = JSON.pretty_generate(manifest.merge("files" => new_records)) + "\n"
    File.binwrite(File.join(tree, MANIFEST), manifest_bytes)
    File.chmod(0o644, File.join(tree, MANIFEST))
    verify_inventory(tree, new_records)

    removed = records.keys - new_records.keys
    changed += (new_records.keys - records.keys) + new_records.keys.select do |relative|
        records.key?(relative) && records.fetch(relative).fetch("sha256") != new_records.fetch(relative).fetch("sha256")
    end
    receipt = {
        "target" => MAC_TARGET,
        "minimum_macos" => format_macos_version(minimum),
        "input_manifest_sha256" => options[:pin],
        "manifest_sha256" => Digest::SHA256.hexdigest(manifest_bytes),
        "bun" => { "version" => BUN_VERSION, "sha256" => BUN_RELEASE.fetch(:sha256) },
        "sources" => SOURCES.transform_values { |source_pin| source_pin.fetch(:sha256) },
        "qemu_configure" => QEMU_CONFIGURE,
        "changed" => changed.uniq.sort,
        "removed" => removed.sort,
    }
    receipt_bytes = JSON.pretty_generate(receipt) + "\n"
    File.binwrite(File.join(work, "receipt.json"), receipt_bytes)
    File.rename(tree, File.join(output, PROFILE))
    File.rename(File.join(work, "receipt.json"), File.join(output, "receipt.json"))
    puts receipt_bytes
end
