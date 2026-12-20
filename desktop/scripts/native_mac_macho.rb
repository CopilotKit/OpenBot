require "json"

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
