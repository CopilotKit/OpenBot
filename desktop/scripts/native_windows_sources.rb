require "base64"
require "digest"
require "fileutils"
require "open3"

# The pinned upstream downloads build-native-windows-input.rb takes, each with the sum its
# publisher puts beside it. A download is used only when its own digest is the pin AND the
# publisher's sums file names that same digest for it.
#
#   kind:   the digest the publisher gives (sha256, or sha512 for QEMU's installer)
#   digest: the pin, lowercase hex
#   sums:   the publisher's sums file: "HEX  NAME" lines, or the bare HEX of this one file
#   member: the file used from inside the download, where it is an archive
WINDOWS_SOURCES = {
    # The official Bun releases (SHASUMS256.txt, signed by Bun as SHASUMS256.txt.asc). The
    # Windows build is the base each compiled program runs on (--compile-executable-path) and
    # intelligence/bin/bun.exe; the Linux build runs the builds. The Intelligence programs are
    # built on 1.4.4 (build-windows-native-helpers.rb, the Intelligence part), the backend's on
    # 1.4.5 (the backend part, as its Dockerfile).
    "bun-1.4.4-windows" => {
        url: "https://github.com/oven-sh/bun/releases/download/bun-v1.4.4/bun-windows-x64.zip",
        kind: :sha256,
        digest: "cd2c0fccc78f3ede1f50ca827a15f063eda13d4d150a3d0674f4f6e323d864a5",
        sums: "https://github.com/oven-sh/bun/releases/download/bun-v1.4.4/SHASUMS256.txt",
        member: "bun-windows-x64/bun.exe",
    },
    "bun-1.4.4-linux" => {
        url: "https://github.com/oven-sh/bun/releases/download/bun-v1.4.4/bun-linux-x64.zip",
        kind: :sha256,
        digest: "bf8ccbfb2b0b80159e0f9a6d15c55317add8077534dbc6130a3edb52fccb395c",
        sums: "https://github.com/oven-sh/bun/releases/download/bun-v1.4.4/SHASUMS256.txt",
        member: "bun-linux-x64/bun",
    },
    "bun-1.4.5-windows" => {
        url: "https://github.com/oven-sh/bun/releases/download/bun-v1.4.5/bun-windows-x64.zip",
        kind: :sha256,
        digest: "815ab45ec7f549abf87e6869584b506eab088e24225683957b7e150b47d6de30",
        sums: "https://github.com/oven-sh/bun/releases/download/bun-v1.4.5/SHASUMS256.txt",
        member: "bun-windows-x64/bun.exe",
    },
    "bun-1.4.5-linux" => {
        url: "https://github.com/oven-sh/bun/releases/download/bun-v1.4.5/bun-linux-x64.zip",
        kind: :sha256,
        digest: "94559b3b528995a49452f9f2404cec74f2efd7d06e0a000a8cd214b02c3666eb",
        sums: "https://github.com/oven-sh/bun/releases/download/bun-v1.4.5/SHASUMS256.txt",
        member: "bun-linux-x64/bun",
    },
    # Node (Intelligence's .nvmrc and engines) and pnpm run Intelligence's install; npm runs the
    # backend engine's. Build tools only: nothing of them ships.
    "node" => {
        url: "https://nodejs.org/dist/v24.22.1/node-v24.22.1-linux-x64.tar.xz",
        kind: :sha256,
        digest: "6c172a9ab6718f7b801fb5a7bd486af2ee5e32758086a04b84fcce2aa77095e6",
        sums: "https://nodejs.org/dist/v24.22.1/SHASUMS256.txt",
    },
    # Go at qemu-egress's go.mod version, for computer-vm/bin/qemu-egress.exe.
    "go" => {
        url: "https://dl.google.com/go/go1.26.11.linux-amd64.tar.gz",
        kind: :sha256,
        digest: "9849f4e04ee35303714e34fbc3ac8ab44ea3e448a95aa182f91e3b9b79c710ec",
        sums: "https://dl.google.com/go/go1.26.11.linux-amd64.tar.gz.sha256",
    },
    # PostgreSQL 18.7 (the Mac runtime's version), EDB's official Windows x64 binaries.
    "postgresql" => {
        url: "https://get.enterprisedb.com/postgresql/postgresql-18.7-4-windows-x64-binaries.zip",
        kind: :sha256,
        digest: "c9bf7cec5fc3943bd89a3212db22d23394b1b14fa021432395bd1cbd05e77347",
        sums: "https://get.enterprisedb.com/postgresql/postgresql-18.7-4-windows-x64-binaries.zip.sha256",
    },
    # QEMU 10.2.0 (the Mac runtime's version), Stefan Weil's Windows build of the release
    # (qemu.weilnetz.de, the build qemu.org links for Windows): WHPX and user networking.
    "qemu" => {
        url: "https://qemu.weilnetz.de/w64/2025/qemu-w64-setup-20251224.exe",
        kind: :sha512,
        digest: "f37d9ee8f498879b7ca92a9959d30ce7971f9894f584de574f2ac6f5ba925a7265e9d8556d0f56bc75e4e384fc7cac6baed78a89c2e42cdbef109724f01ec16c",
        sums: "https://qemu.weilnetz.de/w64/2025/qemu-w64-setup-20251224.sha512",
        version: "10.2.0",
    },
    # RustFS at the tag desktop/native-source-parts.json pins for the Mac (1.0.7): the release's
    # Windows asset. Upstream publishes SHA256SUMS and no signature.
    "rustfs" => {
        url: "https://github.com/rustfs/rustfs/releases/download/1.0.7/rustfs-windows-x86_64-v1.0.7.zip",
        kind: :sha256,
        digest: "d8f58a799836d964bd16440a042028d870130288b7c0c0924471983027d8dce8",
        sums: "https://github.com/rustfs/rustfs/releases/download/1.0.7/SHA256SUMS",
        member: "rustfs.exe",
    },
    # pgvector 0.8.7, the Mac runtime's (desktop/scripts/native_database_record.rb): its tag
    # archive, by the same pin. GitHub publishes no sums for a tag archive, so the pin is the check.
    "pgvector" => {
        url: "https://github.com/pgvector/pgvector/archive/refs/tags/v0.8.7.tar.gz",
        kind: :sha256,
        digest: "cac0b10c360f05b2d521200105ba3697e773d4cd3731f5a915a7e37ebe0bea85",
        sums: nil,
    },
}.freeze

# QEMU's two programs, by their SHA-256 in the pinned installer, whose Authenticode signature the
# build removes: Universität Mannheim's certificate (serial 0095EB7D257BB35708CB8F7809AF8B8BEE,
# valid to 9 Dec 2023) had expired when they were signed and timestamped (24 Dec 2025). With it
# removed they are unsigned, like QEMU's other files, and the signing job signs them with the
# Windows Desktop's own certificate; their program bytes are unchanged (build-native-runtime.rb's
# pe_program gives the same bytes for the file and for it stripped). No other file is stripped.
QEMU_SIGNATURE_STRIP = {
    "qemu-system-x86_64.exe" => "b1b09bd47b3cd1e69705cebec2d7575491f6122eaffcfdf20131f9c7656cd166",
    "qemu-img.exe" => "b10ced7cf0668148a6e6770cdec1e00e3d7c9760c4c110100ef7380118f9f782",
}.freeze

# BYTES (the file NAME) with its Authenticode signature removed: the Certificate Table, which must
# end the file, cut off, and its data directory entry and the checksum zeroed. Stops the build
# unless NAME is in PINS with exactly these bytes' SHA-256.
def strip_pinned_signature(name, bytes, pins = QEMU_SIGNATURE_STRIP)
    pin = pins[name]
    abort "#{name}: no pinned signature removal for it" unless pin
    actual = Digest::SHA256.hexdigest(bytes)
    abort "#{name}: SHA-256 #{actual} is not the pinned #{pin}; its signature is not removed" unless actual == pin
    abort "#{name} is not a PE file" unless bytes.bytesize >= 0x40 && bytes.byteslice(0, 2) == "MZ"
    header = bytes.unpack1("V", offset: 0x3c)
    abort "#{name} is not a PE file" unless bytes.byteslice(header, 4) == "PE\0\0".b
    optional = header + 24
    directories = case bytes.unpack1("v", offset: optional)
    when 0x10b then optional + 96
    when 0x20b then optional + 112
    else abort "#{name} has an unknown optional header"
    end
    entry = directories + 4 * 8
    offset, length = bytes.unpack("VV", offset: entry)
    abort "#{name} carries no Authenticode signature" if offset.zero? || length.zero?
    abort "#{name}: its Certificate Table is not at its end" unless offset + length == bytes.bytesize
    stripped = bytes.byteslice(0, offset).b
    stripped[entry, 8] = ("\0" * 8).b
    stripped[optional + 64, 4] = "\0\0\0\0".b
    stripped
end

def source_digest(path, kind)
    (kind == :sha512 ? Digest::SHA512 : Digest::SHA256).file(path).hexdigest
end

# The digest the publisher's sums text gives NAME, or nil.
def published_digest(text, name)
    tokens = text.split
    return tokens.first.downcase if tokens.size == 1 && /\A[0-9a-fA-F]{64,128}\z/.match?(tokens.first)

    line = text.lines.find { |entry| entry.split[1]&.delete_prefix("*") == name }
    line&.split&.first&.downcase
end

def curl(url, path)
    output, status = Open3.capture2e("curl", "--fail", "--silent", "--show-error", "--location", "--retry", "3",
        "--proto", "=https,file", "--output", path, url)
    abort "Could not download #{url}: #{output.strip}" unless status.success?
end

# The download NAME, at CACHE/downloads/NAME/<its file name> (Bun's releases share file names).
# Stops the build when its digest is not the pin, or the publisher's sums do not name the pin for
# it; a download that fails is removed, so it is never used later.
def fetch_pinned(cache, name, pin = WINDOWS_SOURCES.fetch(name))
    file = File.basename(pin.fetch(:url))
    path = File.join(cache, "downloads", name, file)
    FileUtils.mkdir_p(File.dirname(path))
    unless File.file?(path) && source_digest(path, pin.fetch(:kind)) == pin.fetch(:digest)
        FileUtils.rm_f(path)
        curl(pin.fetch(:url), "#{path}.part")
        File.rename("#{path}.part", path)
    end
    # A pin with no publisher's sums (sums: nil) is checked against the pin alone.
    published = pin.fetch(:digest)
    if pin.fetch(:sums)
        sums = "#{path}.published-sums"
        curl(pin.fetch(:sums), sums)
        published = published_digest(File.read(sums), file)
    end
    actual = source_digest(path, pin.fetch(:kind))
    unless actual == pin.fetch(:digest)
        FileUtils.rm_f(path)
        abort "#{name}: #{file} does not match its pinned #{pin.fetch(:kind)} (got #{actual})"
    end
    unless published == pin.fetch(:digest)
        FileUtils.rm_f(path)
        abort "#{name}: the publisher's sums give #{published.inspect} for #{file}, not the pin"
    end
    path
end
