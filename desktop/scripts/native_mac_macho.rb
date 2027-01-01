require "json"
require "open3"

# Mach-O reading shared by build-native-runtime.rb and rebuild-native-mac-input.rb: the minimum
# macOS each binary declares, the native app's minimum, and the Bun program payload.

MACH_O_THIN_MAGIC = [0xcf, 0xfa, 0xed, 0xfe].freeze
MACH_O_FAT_MAGICS = [[0xca, 0xfe, 0xba, 0xbe], [0xca, 0xfe, 0xba, 0xbf]].freeze
LC_SEGMENT_64 = 0x19
LC_BUILD_VERSION = 0x32
LC_VERSION_MIN_MACOSX = 0x24
PLATFORM_MACOS = 1
# The overlay the native Mac build adds. Its minimum macOS is the one every runtime binary must load on.
NATIVE_MAC_OVERLAY = File.expand_path("../src-tauri/tauri.native-vnext-macos.conf.json", __dir__)

# "13.5" or "13.5.1" as [13, 5, 0], for comparison.
def parse_macos_version(text)
    parts = text.to_s.split(".")
    abort "Not a macOS version: #{text.inspect}" unless parts.size.between?(1, 3) && parts.all? { |part| /\A\d+\z/.match?(part) }
    (parts.map(&:to_i) + [0, 0])[0, 3]
end

def format_macos_version(version)
    version[2].zero? ? "#{version[0]}.#{version[1]}" : version.join(".")
end

def native_mac_minimum(overlay = NATIVE_MAC_OVERLAY)
    value = JSON.parse(File.read(overlay)).dig("bundle", "macOS", "minimumSystemVersion")
    abort "#{overlay} sets no bundle.macOS.minimumSystemVersion" unless value
    parse_macos_version(value)
end

# Packed xxxx.yy.zz, as LC_BUILD_VERSION and LC_VERSION_MIN_MACOSX store it.
def unpack_macos_version(packed)
    [packed >> 16, (packed >> 8) & 0xff, packed & 0xff]
end

# Each 64-bit slice's [offset, length]: one for a thin file, one per architecture for a universal one.
def mach_o_slices(path)
    head = File.binread(path, 8)
    return [] unless head && head.bytesize == 8

    magic = head[0, 4].bytes
    return [[0, File.size(path)]] if magic == MACH_O_THIN_MAGIC
    return [] unless MACH_O_FAT_MAGICS.include?(magic)

    count = head[4, 4].unpack1("N")
    return [] unless count.between?(1, 32)

    wide = magic == MACH_O_FAT_MAGICS[1]
    entry = wide ? 32 : 20
    table = File.binread(path, count * entry, 8)
    (0...count).filter_map do |index|
        record = table[index * entry, entry]
        offset, size = wide ? record[8, 16].unpack("Q>Q>") : record[8, 8].unpack("NN")
        slice_magic = File.binread(path, 4, offset)
        slice_magic && slice_magic.bytes == MACH_O_THIN_MAGIC ? [offset, size] : nil
    end
end

# The load commands of the 64-bit Mach-O at `offset`: [[cmd, bytes, offset within the file]].
def mach_o_load_commands(path, offset = 0)
    header = File.binread(path, 32, offset)
    count, size = header[16, 8].unpack("VV")
    commands = File.binread(path, size, offset + 32)
    position = 0
    (0...count).map do
        cmd, cmdsize = commands[position, 8].unpack("VV")
        abort "#{path}: a load command overruns its table" if cmdsize < 8 || position + cmdsize > size
        entry = [cmd, commands[position, cmdsize], offset + 32 + position]
        position += cmdsize
        entry
    end
end

# The highest minimum macOS any slice declares, or nil when none declares one.
def mach_o_minimum_os(path)
    found = mach_o_slices(path).filter_map do |offset, _length|
        mach_o_load_commands(path, offset).filter_map do |cmd, bytes, _at|
            if cmd == LC_BUILD_VERSION && bytes[8, 4].unpack1("V") == PLATFORM_MACOS
                unpack_macos_version(bytes[12, 4].unpack1("V"))
            elsif cmd == LC_VERSION_MIN_MACOSX
                unpack_macos_version(bytes[8, 4].unpack1("V"))
            end
        end.max
    end
    found.max
end

# Every Mach-O under `tree` that asks for a newer macOS than `minimum`: [[relative path, version]].
# A file that declares no minimum is reported too: the loader's default is not a promise.
def mac_floor_violations(tree, minimum)
    Dir.glob("**/*", File::FNM_DOTMATCH, base: tree).sort.filter_map do |relative|
        path = File.join(tree, relative)
        next unless File.lstat(path).file? && !mach_o_slices(path).empty?

        version = mach_o_minimum_os(path)
        [relative, version] if version.nil? || (version <=> minimum) == 1
    end
end

def check_mac_floor(tree, minimum, label)
    violations = mac_floor_violations(tree, minimum)
    return if violations.empty?

    lines = violations.map { |relative, version| "  #{relative}: #{version ? format_macos_version(version) : 'no minimum'}" }
    abort "#{label} has #{violations.size} Mach-O file(s) that need a newer macOS than the native " \
        "minimum #{format_macos_version(minimum)} (#{NATIVE_MAC_OVERLAY}):\n#{lines.join("\n")}"
end

# A binary's minimum macOS does not stop it from calling an API that is newer than that minimum:
# built against a newer SDK, the call becomes a weak import, which resolves to NULL on the older
# macOS and crashes when called (GLib's `pipe2`, macOS 27+, on macOS 13). So no shipped Mach-O may weak-import
# a symbol from a system library (/usr/lib, /System), except those proven present on the native
# minimum. Each entry names its proof.
SYSTEM_LIBRARY = %r{\A(?:/usr/lib/|/System/)}
SYSTEM_WEAK_IMPORTS_ALLOWED = {
    # Kerberos (database/lib/libkrb5) marks it weak itself. In <voucher/ipc_pthread_priority.h>
    # since macOS 10.10; dlsym finds it on macOS 13.7.8 (the macOS 13 proof host).
    "_voucher_mach_msg_set" => "macOS 10.10",
}.freeze

# The library a dyld_info "(from NAME)" means: its install name's file name up to the first dot.
def library_leaf(path)
    File.basename(path).split(".", 2).first
end

# Every weak import of `path` from a system library: [[symbol, library leaf]]. Needs Xcode's
# dyld_info; with no way to read the imports the check fails rather than pass unseen.
def system_weak_imports(path)
    system = mach_o_library_paths(path).filter_map do |name, library|
        library_leaf(library) if name != "LC_ID_DYLIB" && name != "LC_RPATH" && SYSTEM_LIBRARY.match?(library)
    end
    output, status = Open3.capture2e("xcrun", "dyld_info", "-imports", path)
    abort "Could not read the imports of #{path} with dyld_info: #{output.strip}" unless status.success?
    output.lines.filter_map do |line|
        match = /\A\s*0x\h+\s+(\S+)\s+\[weak-import\]\s+\(from ([^)]+)\)/.match(line)
        [match[1], match[2]] if match && system.include?(match[2])
    end.uniq
end

# Every Mach-O under `tree` with a system weak import that is not proven present on the minimum:
# [[relative path, ["symbol (from library)"]]]. `skip` matches paths the caller has its own proof for.
def weak_import_violations(tree, skip: nil)
    Dir.glob("**/*", File::FNM_DOTMATCH, base: tree).sort.filter_map do |relative|
        path = File.join(tree, relative)
        next if skip&.match?(relative)
        next unless File.lstat(path).file? && !mach_o_slices(path).empty?

        found = system_weak_imports(path).reject { |symbol, _| SYSTEM_WEAK_IMPORTS_ALLOWED.key?(symbol) }
        [relative, found.map { |symbol, library| "#{symbol} (from #{library})" }] unless found.empty?
    end
end

def check_mac_weak_imports(tree, minimum, label, skip: nil)
    violations = weak_import_violations(tree, skip: skip)
    return if violations.empty?

    lines = violations.map { |relative, symbols| "  #{relative}: #{symbols.join(', ')}" }
    abort "#{label} has #{violations.size} Mach-O file(s) that weak-import a system symbol not proven " \
        "present on the native minimum macOS #{format_macos_version(minimum)}; on an older macOS it is " \
        "NULL and the call crashes. Build them so they cannot use APIs above the minimum " \
        "(rebuild-native-mac-input.rb):\n#{lines.join("\n")}"
end

# Homebrew provenance. Nothing the native Mac app ships, or the runtime it downloads, may be built
# by Homebrew or copied from it: every binary is an upstream release or built from upstream source
# by our own script. Homebrew build tools are fine, as for the Regular app.
# A shipped Homebrew file shows itself by a library path under a Homebrew prefix (its install name,
# a library it loads, an rpath), or by the keg it was built for: a bottle keeps its formula's
# Cellar or opt path (QEMU's data directory, for one), and the input's provenance records name it.
# Search paths such as /opt/homebrew/bin, and the Rust or Go toolchain's own source paths in panic
# messages, name no keg of a shipped formula and pass.
DYLIB_PATH_COMMANDS = {
    0xc => "LC_LOAD_DYLIB",
    0xd => "LC_ID_DYLIB",
    0x20 => "LC_LAZY_LOAD_DYLIB",
    0x80000018 => "LC_LOAD_WEAK_DYLIB",
    0x8000001c => "LC_RPATH",
    0x8000001f => "LC_REEXPORT_DYLIB",
    0x80000023 => "LC_LOAD_UPWARD_DYLIB",
}.freeze
# Homebrew's prefixes: Apple silicon, Intel (macOS ships nothing under /usr/local) and Linux.
HOMEBREW_PATH = %r{\A(?:/opt/homebrew(?:/|\z)|/usr/local/|/home/linuxbrew/)}
# A keg path: <prefix>/Cellar/<formula>/ or <prefix>/opt/<formula>/.
HOMEBREW_KEG = %r{(?:/opt/homebrew|/usr/local|/home/linuxbrew/\.linuxbrew)/(?:Cellar|opt)/([A-Za-z0-9@._+-]+)/}n
# Toolchains whose own paths a build leaves in panic and debug strings; they ship nothing.
HOMEBREW_TOOLCHAINS = %w[rust rustup rustup-init go llvm].freeze
SCAN_CHUNK = 8 * 1024 * 1024
SCAN_OVERLAP = 256

# Every library path a Mach-O names, in all its slices: [[command name, path]].
def mach_o_library_paths(path)
    mach_o_slices(path).flat_map do |offset, _length|
        mach_o_load_commands(path, offset).filter_map do |cmd, bytes, _at|
            name = DYLIB_PATH_COMMANDS[cmd]
            next unless name

            start = bytes[8, 4].unpack1("V")
            next unless start.between?(12, bytes.bytesize - 1)

            [name, bytes[start..].split("\0", 2).first]
        end
    end.uniq
end

# The Homebrew formulas (other than toolchains) whose keg paths appear in the file's bytes.
def homebrew_kegs(path)
    found = []
    File.open(path, "rb") do |file|
        tail = "".b
        while (chunk = file.read(SCAN_CHUNK))
            window = tail + chunk
            window.scan(HOMEBREW_KEG) { |(formula)| found << formula }
            tail = window.byteslice([window.bytesize - SCAN_OVERLAP, 0].max, SCAN_OVERLAP)
        end
    end
    (found.uniq - HOMEBREW_TOOLCHAINS).map { |formula| formula.dup.force_encoding("UTF-8") }.sort
end

# The Computer's binaries carry their origin: computer-vm/provenance.json names, for each Mach-O
# under computer-vm/, the upstream release or source it came from (and its SHA-256 before the
# runtime build signs it). A file it does not name, or says came from Homebrew, is refused.
COMPUTER_DIR = "computer-vm"
COMPUTER_PROVENANCE = "computer-vm/provenance.json"

def computer_provenance_reasons(tree)
    reasons = Hash.new { |hash, key| hash[key] = [] }
    path = File.join(tree, COMPUTER_PROVENANCE)
    records = File.file?(path) ? JSON.parse(File.read(path)) : {}
    # An older input recorded each file's Homebrew keg as `source_files.*.installed_file`.
    (records["source_files"] || {}).each do |relative, record|
        installed = record["installed_file"].to_s
        reasons[File.join(COMPUTER_DIR, relative)] << "recorded as copied from #{installed}" if
            HOMEBREW_PATH.match?(installed) || installed.include?("/Cellar/")
    end
    files = records["files"] || {}
    Dir.glob("#{COMPUTER_DIR}/**/*", File::FNM_DOTMATCH, base: tree).sort.each do |relative|
        file = File.join(tree, relative)
        next unless File.lstat(file).file? && !mach_o_slices(file).empty?

        record = files[relative.delete_prefix("#{COMPUTER_DIR}/")]
        if !record
            reasons[relative] << "no origin in #{COMPUTER_PROVENANCE}" unless reasons.key?(relative)
        elsif HOMEBREW_PATH.match?(record["origin"].to_s) || record["origin"].to_s.include?("/Cellar/")
            reasons[relative] << "recorded origin is Homebrew: #{record['origin']}"
        end
    end
    reasons
end

# Every file under `tree` that shows Homebrew provenance: [[relative path, [reasons]]]. `skip`
# names files that never ship (the guest image, which the runtime drops).
def homebrew_provenance(tree, skip: [])
    origin = File.directory?(File.join(tree, COMPUTER_DIR)) ? computer_provenance_reasons(tree) : {}
    Dir.glob("**/*", File::FNM_DOTMATCH, base: tree).sort.filter_map do |relative|
        path = File.join(tree, relative)
        next if skip.include?(relative) || !File.lstat(path).file?

        reasons = mach_o_library_paths(path).filter_map do |name, library|
            "#{name} #{library}" if HOMEBREW_PATH.match?(library)
        end
        kegs = homebrew_kegs(path)
        reasons << "built in or copied from Homebrew's #{kegs.join(', ')} keg" unless kegs.empty?
        reasons += origin.fetch(relative, [])
        [relative, reasons] unless reasons.empty?
    end
end

def check_no_homebrew(tree, label, skip: [])
    findings = homebrew_provenance(tree, skip: skip)
    return if findings.empty?

    lines = findings.map { |relative, reasons| "  #{relative}: #{reasons.join('; ')}" }
    abort "#{label} has #{findings.size} file(s) from Homebrew. Every file must come from an upstream " \
        "release or an upstream source build (rebuild-native-mac-input.rb):\n#{lines.join("\n")}"
end

# The `__BUN,__bun` section of a thin Mach-O: [segment command offset, section offset, file offset, size].
def bun_section(path)
    return nil unless File.binread(path, 4)&.bytes == MACH_O_THIN_MAGIC

    mach_o_load_commands(path).each do |cmd, bytes, at|
        next unless cmd == LC_SEGMENT_64 && bytes[8, 16].delete("\0") == "__BUN"

        bytes[64, 4].unpack1("V").times do |index|
            section = bytes[72 + index * 80, 80]
            next unless section[0, 16].delete("\0") == "__bun"

            return [at, at + 72 + index * 80, section[48, 4].unpack1("V"), section[40, 8].unpack1("Q<")]
        end
    end
    nil
end

BUN_TRAILER = "\n---- Bun! ----\n".b

# The module graph a `bun build --compile` program carries, or nil for Bun itself.
def bun_payload(path)
    section = bun_section(path)
    return nil unless section

    _segment, _section, offset, size = section
    return nil if size < 8

    length = File.binread(path, 8, offset).unpack1("Q<")
    return nil if length.zero? || length + 8 > size

    payload = File.binread(path, length, offset + 8)
    payload.end_with?(BUN_TRAILER) ? payload : nil
end

BUN_BLOB_ALIGNMENT = 16 * 1024

def align_up(value, alignment)
    (value + alignment - 1) / alignment * alignment
end

# Writes `payload` into the __BUN section of `base` (an unsigned Bun with its placeholder section)
# and moves __LINKEDIT after it, the way `bun build --compile` does (Bun's src/exe_format/macho.rs,
# write_section). Returns the new file's bytes; the caller signs them.
def inject_bun_payload(base, payload)
    data = File.binread(base)
    segment_at, section_at, fileoff, = bun_section(base)
    abort "#{base} has no __BUN section" unless segment_at
    commands = mach_o_load_commands(base)
    abort "#{base} must be unsigned before a payload goes in" if commands.any? { |cmd, _bytes, _at| cmd == 0x1d }

    segment_filesize = data[segment_at + 48, 8].unpack1("Q<")
    abort "#{base}: __BUN does not start where its section does" unless data[segment_at + 40, 8].unpack1("Q<") == fileoff
    total = 8 + payload.bytesize
    aligned = align_up(total, BUN_BLOB_ALIGNMENT)
    growth = aligned - segment_filesize
    abort "#{base}: the payload is smaller than the placeholder" if growth.negative?

    blob = [payload.bytesize].pack("Q<") + payload
    blob += "\0".b * (aligned - total)
    data = data[0, fileoff] + blob + data[(fileoff + segment_filesize)..]

    # __BUN: its new size; read and write, as Bun leaves it.
    data[segment_at + 32, 8] = [[aligned, BUN_BLOB_ALIGNMENT].max].pack("Q<")
    data[segment_at + 48, 8] = [aligned].pack("Q<")
    data[segment_at + 56, 8] = [3, 3].pack("VV")
    data[section_at + 40, 8] = [total].pack("Q<")
    data[section_at + 52, 4] = [14].pack("V")
    data[section_at + 64, 4] = [0x10000000].pack("V")

    # Everything after __BUN moves by `growth`: __LINKEDIT and the offsets that point into it.
    shift = lambda do |at, width|
        format = width == 8 ? "Q<" : "V"
        value = data[at, width].unpack1(format)
        data[at, width] = [value + growth].pack(format) if value >= fileoff + segment_filesize
    end
    commands.each do |cmd, bytes, at|
        case cmd
        when LC_SEGMENT_64
            next unless bytes[8, 16].delete("\0") == "__LINKEDIT"

            data[at + 24, 8] = [bytes[24, 8].unpack1("Q<") + growth].pack("Q<")
            shift.call(at + 40, 8)
        when 0x2 # LC_SYMTAB
            [8, 16].each { |field| shift.call(at + field, 4) }
        when 0xb # LC_DYSYMTAB
            [32, 40, 48, 56, 64, 72].each { |field| shift.call(at + field, 4) }
        when 0x26, 0x29, 0x2b, 0x2e, 0x80000033, 0x80000034 # linkedit data commands
            shift.call(at + 8, 4)
        when 0x22, 0x80000022 # LC_DYLD_INFO(_ONLY)
            [8, 16, 24, 32, 40].each { |field| shift.call(at + field, 4) }
        end
    end
    data
end
