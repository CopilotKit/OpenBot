# The Windows input build removes the Authenticode signature of QEMU's two programs only
# (native_windows_sources.rb, strip_pinned_signature): each named, with its exact SHA-256 in the
# pinned installer. Any other file, the same name with other bytes, a file with no signature, or a
# signature that does not end the file stops the build. A removal cuts off the Certificate Table and
# zeroes its directory entry and the checksum, so the program bytes are unchanged: what
# build-native-runtime.rb's same-program check compares after the signing job signs it.
#
#   ruby desktop/scripts/native-windows-qemu-signature.test.rb [--qemu DIR]
#
# With --qemu DIR (QEMU's folder, unpacked from the pinned qemu-w64-setup-20251224.exe), the two
# real programs are stripped as well.
require "digest"
require "fileutils"
require "open3"
require "rbconfig"
require "tmpdir"

LIB = File.expand_path("native_windows_sources.rb", __dir__)
require LIB
qemu = ARGV[ARGV.index("--qemu") + 1] if ARGV.include?("--qemu")
failures = 0

def check(name, ok, detail, failures)
    puts "#{ok ? 'PASS' : 'FAIL'} #{name}"
    puts "    #{detail.to_s.strip.lines.last(3).join('    ')}" unless ok
    ok ? failures : failures + 1
end

# A PE32+ image: headers, a section's bytes, then a Certificate Table of TABLE bytes at its end
# (none when TABLE is empty); the directory entry points at it unless POINT is false.
def pe_image(table, point: true, trailing: "")
    image = ("\0" * 0x400).b
    image[0, 2] = "MZ"
    image[0x3c, 4] = [0x40].pack("V")
    image[0x40, 4] = "PE\0\0".b
    image[0x44 + 16, 2] = [240].pack("v")
    optional = 0x58
    image[optional, 2] = [0x20b].pack("v")
    image[optional + 64, 4] = [0x1234].pack("V")
    image[optional + 108, 4] = [16].pack("V")
    image << "the program's own bytes\0\0\0\0".b << trailing.b
    if table.bytesize.positive? && point
        image[optional + 112 + 32, 8] = [image.bytesize, table.bytesize].pack("VV")
    end
    image << table.b
end

# build-native-runtime.rb's pe_program: the program without its signature.
def program(bytes)
    optional = bytes.unpack1("V", offset: 0x3c) + 24
    entry = optional + (bytes.unpack1("v", offset: optional) == 0x20b ? 112 : 96) + 32
    offset, length = bytes.unpack("VV", offset: entry)
    out = bytes.b.dup
    out = out.byteslice(0, offset) if length.positive? && offset.positive?
    out[optional + 64, 4] = "\0\0\0\0".b
    out[entry, 8] = ("\0" * 8).b
    out.byteslice(0, (out.rindex(/[^\0]/n) || -1) + 1)
end

def signed?(bytes)
    optional = bytes.unpack1("V", offset: 0x3c) + 24
    offset, length = bytes.unpack("VV", offset: optional + (bytes.unpack1("v", offset: optional) == 0x20b ? 112 : 96) + 32)
    offset.positive? && length.positive?
end

# strip_pinned_signature in its own Ruby, as the build runs it: [ok, output].
def strip(dir, name, bytes, pins)
    input = File.join(dir, "input-#{name}")
    File.binwrite(input, bytes)
    code = "pins = ARGV[2] == '-' ? QEMU_SIGNATURE_STRIP : Hash[*ARGV[2].split(',')]; " \
        "File.binwrite(ARGV[1] + '.out', strip_pinned_signature(File.basename(ARGV[0]), File.binread(ARGV[1]), pins))"
    out, status = Open3.capture2e(RbConfig.ruby, "-r", LIB, "-e", code, name, input,
        pins == :committed ? "-" : pins.flat_map { |k, v| [k, v] }.join(","))
    [status.success?, out, status.success? ? File.binread("#{input}.out") : nil]
end

failures = check("only QEMU's two programs are pinned for removal, each by a SHA-256",
    QEMU_SIGNATURE_STRIP.keys.sort == %w[qemu-img.exe qemu-system-x86_64.exe] &&
        QEMU_SIGNATURE_STRIP.values.all? { |sha| /\A[0-9a-f]{64}\z/.match?(sha) }, QEMU_SIGNATURE_STRIP.inspect, failures)

Dir.mktmpdir("qemu-signature-") do |dir|
    signed = pe_image("a stood-in Authenticode certificate table".b, trailing: "\0" * 6)
    pins = { "qemu-img.exe" => Digest::SHA256.hexdigest(signed) }

    ok, out, stripped = strip(dir, "qemu-img.exe", signed, pins)
    failures = check("a pinned program's signature is removed and its program bytes are unchanged",
        ok && !signed?(stripped) && program(stripped) == program(signed) && stripped.bytesize < signed.bytesize, out, failures)

    ok, out, = strip(dir, "libglib-2.0-0.dll", signed, pins.merge("other.exe" => pins["qemu-img.exe"]))
    failures = check("any other file is refused, even with the pinned bytes",
        !ok && out.include?("libglib-2.0-0.dll: no pinned signature removal"), out, failures)

    ok, out, = strip(dir, "qemu-img.exe", signed, :committed)
    failures = check("a pinned name with other bytes is refused",
        !ok && out.include?("is not the pinned #{QEMU_SIGNATURE_STRIP['qemu-img.exe']}"), out, failures)

    unsigned = pe_image("".b)
    ok, out, = strip(dir, "qemu-img.exe", unsigned, { "qemu-img.exe" => Digest::SHA256.hexdigest(unsigned) })
    failures = check("pinned bytes with no signature are refused", !ok && out.include?("carries no Authenticode signature"), out, failures)

    moved = pe_image("a table".b) + "after the table".b
    ok, out, = strip(dir, "qemu-img.exe", moved, { "qemu-img.exe" => Digest::SHA256.hexdigest(moved) })
    failures = check("a signature that does not end the file is refused",
        !ok && out.include?("is not at its end"), out, failures)

    if qemu
        QEMU_SIGNATURE_STRIP.each_key do |name|
            real = File.binread(File.join(qemu, name))
            ok, out, stripped = strip(dir, name, real, :committed)
            failures = check("QEMU's real #{name}: removed, the same program, no signature left",
                ok && signed?(real) && !signed?(stripped) && program(stripped) == program(real), out, failures)
        end
    else
        puts "SKIP QEMU's real programs (no --qemu DIR)"
    end
end

abort "#{failures} QEMU signature removal test(s) failed" unless failures.zero?
puts "QEMU signature removal tests passed"
