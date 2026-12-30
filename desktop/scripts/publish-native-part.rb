# Turns one native part, a backend runtime archive or an Agent Computer guest image, into the signed,
# content-addressed layout that Desktop's native parts download (desktop/src-tauri/src/native_parts.rs)
# reads. One format for every part: desktop/scripts/native_parts_format.rb.
#
#   native/<part>/<host_target>/objects/<sha256>.<ext>          immutable asset, named by its digest
#   native/<part>/<host_target>/<channel>/descriptors/<n>.json  immutable signed descriptor, sequence n
#   native/<part>/<host_target>/<channel>/descriptor.json       the channel's current signed descriptor
#
# Two ways to write it:
#
#   --output EMPTY_DIRECTORY  the layout plus receipt.json in a new directory, to upload as is
#                             (.github/workflows/native-part-publish.yml). The upload order is the
#                             object, then descriptors/<n>.json, check both are served with the expected
#                             bytes, and only then descriptor.json.
#   --root FEED_DIRECTORY     straight into a feed directory that a local HTTPS server serves (the proof
#                             feed, spec §9.4), in that same order. The channel's current descriptor.json
#                             there is the published one: the new one must move the channel forward. An
#                             object or numbered descriptor already there must hold the same bytes.
#
# The descriptor is the signed envelope Desktop verifies: {"payload": base64(JSON), "signature":
# base64(Ed25519 over those exact payload bytes)}. The payload's required `part` field means a guest
# descriptor never reads as a runtime one, so one key signs every part.
#
# runtime: --receipt is build-native-runtime.rb's receipt.json. The archive is the runtime.tar.zst beside
#   it (or --archive). Its length and SHA-256 must match the receipt, and the SHA-256 of the
#   archive's own manifest.json must be the receipt's manifest_sha256. A test build (the receipt's
#   test_build) is refused, and so is an archive without what every shipping runtime carries
#   (native_runtime_shipping.rb), before any key is read. The descriptor's `provides` are
#   the receipt's: firmware is the SHA-256 of the runtime's EDK2 code image, boot_policy is the text of
#   computer-vm/guest-policy-runtime. The web app at openbot/app/dist and the artifacts kit at
#   openbot/artifacts-kit must be the release's: the manifest's app_commit is --release-commit, or no
#   file the app is built from (app/, its workspace packages, bun.lock) differs between the two in
#   --app-repo (this checkout by default), and its
#   app_dist_tree_sha256 and artifacts_kit_tree_sha256 match the archive's files there.
# guest: --image is a sealed, standalone QCOW2, checked with --qemu-img. Its firmware and boot_policy
#   come from --runtime-receipt (the runtime it boots with) or from --firmware and --boot-policy.
#   Desktop accepts a guest only when both equal what the selected runtime provides.
#
# The signing key is an Ed25519 private key in PEM, read from a file (--signing-key, or --key) or an
# environment variable (--signing-key-env), never from the command line. --expect-public-key pins the
# key Desktop trusts, so a wrong secret fails here instead of in every installed app.
#
# --republish DESCRIPTOR signs an object that is already published again, with no new bytes: for a new
# key, origin or channel (spec §7.3). DESCRIPTOR is the descriptor that names it now, checked against
# --republish-public-key (the key that signed it); --object is the object's bytes, which must be the
# length and SHA-256 that descriptor names. The new descriptor keeps every fact of the old one
# (compatibility, manifest, provides, guest target) and takes the channel, sequence, floor, origin and
# key given here. The source checks (receipt, archive manifest, qemu-img) were made when the object was
# first published, and the old signature vouches for them.
# An object published below its channel's live floor is a part Desktop must no longer run, and is
# never signed again: on its own channel the live floor is the published descriptor's; to another
# channel, --source-channel-descriptor is the source channel's live descriptor, and is required
# (in --root mode without it, the one in the feed).
#
# --check-upload DESCRIPTOR runs right before a channel's descriptor.json is uploaded, and signs
# nothing: it refuses unless DESCRIPTOR, signed by --expect-public-key, still moves the channel forward
# from the live descriptor (--published-descriptor), or is already exactly what the channel serves.
#
# Every descriptor read or written goes through verified_descriptor: strict JSON, as Desktop's serde
# reads it, and the same field, type, range, part, sequence and floor checks. It does not make
# Desktop's checks against its compiled policy (origins, capabilities, minimum sequences).
#
# The signature check is not the same as Desktop's. Desktop uses strict Ed25519 (ed25519_dalek
# verify_strict); this script uses OpenSSL's Ed25519 verify, which is not strict. A non-canonical or
# small-order signature made with the real key can pass here and be refused by every Desktop. The normal
# signer, OpenSSL's sign, always makes signatures Desktop accepts.

require "base64"
require "digest"
require "fileutils"
require "json"
require "open3"
require "openssl"
require "optparse"
require "strscan"
require "tmpdir"
require_relative "native_app_build"
require_relative "native_parts_format"
require_relative "native_runtime_shipping"

GUEST_TARGETS = {
    "aarch64-apple-darwin" => "aarch64-unknown-linux-gnu",
    "x86_64-pc-windows-msvc" => "x86_64-unknown-linux-gnu",
}.freeze
MAX_SEQUENCE = NativePartsFormat::MAX_SEQUENCE
MAX_U32 = (1 << 32) - 1
MAX_U64 = (1 << 64) - 1
DECIMAL = /\A(?:0|[1-9][0-9]*)\z/
OCTET = /\A(?:0|[1-9][0-9]{0,2})\z/
HOST_LABEL = /\A[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\z/
DOCUMENT_LIMIT = 64 * 1024
SHA256 = /\A[0-9a-f]{64}\z/
# Compatibility and provides names: short, lowercase. A 64-digit SHA-256 fits.
NAME = /\A[a-z0-9][a-z0-9.-]{0,63}\z/
ED25519_SPKI_PREFIX = ["302a300506032b6570032100"].pack("H*")
RUNTIME_MANIFEST = "manifest.json".freeze

options = {}
parser = OptionParser.new do |opts|
    opts.banner = <<~USAGE.chomp
        Usage:
          ruby publish-native-part.rb --part runtime --receipt RECEIPT.json [--archive runtime.tar.zst]
              --launcher N --database-layout NAME --release-commit SHA [--app-repo DIR] COMMON
          ruby publish-native-part.rb --part guest --image GUEST.qcow2 --host-target TARGET --qemu-img PATH
              --launcher N --data-layout NAME (--runtime-receipt RECEIPT.json | --firmware ID --boot-policy ID)
              [--seal-receipt JSON] COMMON
          ruby publish-native-part.rb --part PART --republish DESCRIPTOR --republish-public-key BASE64
              --object PATH [--source-channel-descriptor JSON] COMMON
          COMMON: --channel NAME --sequence N --minimum-eligible-sequence N --origin https://HOST[:PORT]
              (--signing-key PEM | --key PEM | --signing-key-env VAR) [--expect-public-key BASE64]
              (--root FEED_DIRECTORY [--receipt-out PATH]
               | --output EMPTY_DIRECTORY (--published-descriptor JSON | --first-on-channel))
          ruby publish-native-part.rb --check-upload DESCRIPTOR --part PART --host-target TARGET --channel NAME
              --expect-public-key BASE64 [--published-descriptor JSON [--republish-public-key BASE64]]
    USAGE
    opts.on("--part PART") { |value| options[:part] = value }
    opts.on("--receipt PATH") { |value| options[:receipt] = value }
    opts.on("--archive PATH") { |value| options[:archive] = value }
    opts.on("--database-layout NAME") { |value| options[:database_layout] = value }
    opts.on("--image PATH") { |value| options[:image] = value }
    opts.on("--qemu-img PATH") { |value| options[:qemu_img] = value }
    opts.on("--runtime-receipt PATH") { |value| options[:runtime_receipt] = value }
    opts.on("--firmware ID") { |value| options[:firmware] = value }
    opts.on("--boot-policy ID") { |value| options[:boot_policy] = value }
    opts.on("--data-layout NAME") { |value| options[:data_layout] = value }
    opts.on("--seal-receipt PATH") { |value| options[:seal_receipt] = value }
    opts.on("--host-target TARGET") { |value| options[:host_target] = value }
    opts.on("--channel NAME") { |value| options[:channel] = value }
    opts.on("--sequence N") { |value| options[:sequence] = value }
    opts.on("--minimum-eligible-sequence N") { |value| options[:minimum] = value }
    opts.on("--origin URL") { |value| options[:origin] = value }
    opts.on("--launcher N") { |value| options[:launcher] = value }
    opts.on("--signing-key PATH", "--key PATH") { |value| options[:signing_key] = value }
    opts.on("--signing-key-env VAR") { |value| options[:signing_key_env] = value }
    opts.on("--expect-public-key BASE64") { |value| options[:expect_public_key] = value }
    opts.on("--published-descriptor PATH") { |value| options[:published_descriptor] = value }
    opts.on("--first-on-channel") { options[:first_on_channel] = true }
    opts.on("--root PATH") { |value| options[:root] = value }
    opts.on("--receipt-out PATH") { |value| options[:receipt_out] = value }
    opts.on("--output PATH") { |value| options[:output] = value }
    opts.on("--check-upload DESCRIPTOR") { |value| options[:check_upload] = value }
    opts.on("--republish DESCRIPTOR") { |value| options[:republish] = value }
    opts.on("--republish-public-key BASE64") { |value| options[:republish_public_key] = value }
    opts.on("--object PATH") { |value| options[:object] = value }
    opts.on("--release-commit SHA") { |value| options[:release_commit] = value }
    opts.on("--app-repo DIR") { |value| options[:app_repo] = value }
    opts.on("--source-channel-descriptor PATH") { |value| options[:source_channel_descriptor] = value }
end
begin
    parser.parse!(ARGV)
rescue OptionParser::ParseError => error
    abort "#{error.message}\n#{parser.banner}"
end
abort "Unexpected arguments: #{ARGV.join(' ')}\n#{parser.banner}" unless ARGV.empty?

def flag(key)
    "--#{key.to_s.tr('_', '-')}"
end

def require_options(options, keys, what)
    missing = keys.reject { |key| options[key] }
    abort "#{what} needs #{missing.map { |key| flag(key) }.join(', ')}" unless missing.empty?
end

def refuse_options(options, keys, what)
    given = keys.select { |key| options[key] }
    abort "#{what} does not take #{given.map { |key| flag(key) }.join(', ')}" unless given.empty?
end

part = options[:part]
unless NativePartsFormat::PARTS.include?(part)
    abort "--part must be one of #{NativePartsFormat::PARTS.join(', ')}\n#{parser.banner}"
end

# Strict JSON, read the way Desktop's serde_json reads it: RFC 8259 only, UTF-8, a repeated key in an
# object refused, at most 128 levels deep. Ruby's JSON.parse keeps the last of a repeated key and skips
# /* */ comments (json 2.9), so the same bytes could read as sequence 2 here while every Desktop refuses
# them. This small reader is the one place a descriptor is parsed.
class StrictJSON
    Error = Class.new(StandardError)
    SPACE = /[ \t\n\r]*/
    NUMBER = /-?(?:0|[1-9][0-9]*)(\.[0-9]+)?([eE][+-]?[0-9]+)?/
    ESCAPES = { '"' => '"', "\\" => "\\", "/" => "/", "b" => "\b", "f" => "\f", "n" => "\n", "r" => "\r",
                "t" => "\t" }.freeze
    DEPTH = 128

    def self.parse(bytes)
        text = bytes.dup.force_encoding(Encoding::UTF_8)
        raise Error, "it is not UTF-8 text" unless text.valid_encoding?
        new(text).document
    end

    def initialize(text)
        @scanner = StringScanner.new(text)
        @depth = 0
    end

    def document
        result = value
        @scanner.skip(SPACE)
        refuse("it is not JSON: unexpected text") unless @scanner.eos?
        result
    end

    private

    def refuse(message)
        raise Error, "#{message} at byte #{@scanner.pos}"
    end

    def value
        @scanner.skip(SPACE)
        if @scanner.skip(/\{/) then nested { object }
        elsif @scanner.skip(/\[/) then nested { array }
        elsif @scanner.skip(/"/) then string
        elsif @scanner.skip(/true/) then true
        elsif @scanner.skip(/false/) then false
        elsif @scanner.skip(/null/) then nil
        elsif (number = @scanner.scan(NUMBER))
            @scanner[1] || @scanner[2] ? Float(number) : Integer(number, 10)
        else
            refuse("it is not JSON: unexpected text")
        end
    end

    def nested
        @depth += 1
        refuse("it is nested too deeply") if @depth > DEPTH
        result = yield
        @depth -= 1
        result
    end

    def object
        result = {}
        @scanner.skip(SPACE)
        return result if @scanner.skip(/\}/)
        loop do
            @scanner.skip(SPACE)
            refuse("it is not JSON: expected a key") unless @scanner.skip(/"/)
            key = string
            refuse("duplicate key #{key.inspect}") if result.key?(key)
            @scanner.skip(SPACE)
            refuse("it is not JSON: expected :") unless @scanner.skip(/:/)
            result[key] = value
            @scanner.skip(SPACE)
            next if @scanner.skip(/,/)
            return result if @scanner.skip(/\}/)
            refuse("it is not JSON: expected , or }")
        end
    end

    def array
        result = []
        @scanner.skip(SPACE)
        return result if @scanner.skip(/\]/)
        loop do
            result << value
            @scanner.skip(SPACE)
            next if @scanner.skip(/,/)
            return result if @scanner.skip(/\]/)
            refuse("it is not JSON: expected , or ]")
        end
    end

    # After the opening quote. Raw control characters and lone surrogates are refused, as serde does.
    def string
        result = +""
        loop do
            if (plain = @scanner.scan(/[^"\\\x00-\x1f]+/)) then result << plain
            elsif @scanner.skip(/"/) then return result
            elsif @scanner.skip(/\\u([0-9a-fA-F]{4})/)
                unit = @scanner[1].hex
                if (0xD800..0xDBFF).cover?(unit) && @scanner.skip(/\\u([dD][c-fC-F][0-9a-fA-F]{2})/)
                    unit = 0x10000 + ((unit - 0xD800) << 10) + (@scanner[1].hex - 0xDC00)
                elsif (0xD800..0xDFFF).cover?(unit)
                    refuse("it is not JSON: a lone surrogate")
                end
                result << unit.chr(Encoding::UTF_8)
            elsif @scanner.skip(%r{\\(["\\/bfnrt])}) then result << ESCAPES.fetch(@scanner[1])
            else
                refuse("it is not JSON: a bad string")
            end
        end
    end
end

DescriptorError = Class.new(StandardError)

# An object with exactly these fields, as serde's deny_unknown_fields structs read it.
def fields(value, names, what)
    raise DescriptorError, "#{what} must be a JSON object" unless value.is_a?(Hash)
    unknown = value.keys - names
    raise DescriptorError, "#{what} has an unknown field #{unknown.first.inspect}" unless unknown.empty?
    missing = names - value.keys
    raise DescriptorError, "#{what} has no #{missing.first.inspect}" unless missing.empty?
    value
end

def within?(value, range)
    value.is_a?(Integer) && range.cover?(value)
end

def name?(value)
    value.is_a?(String) && NAME.match?(value)
end

def public_verifier(public_key)
    raw = begin
        Base64.strict_decode64(public_key.to_s.strip)
    rescue ArgumentError
        ""
    end
    abort "The parts public key must be 32 bytes of base64" unless raw.bytesize == 32
    OpenSSL::PKey.read(ED25519_SPKI_PREFIX + raw)
end

# Whether this envelope's signature verifies under this key. Only picks which key to read a baseline
# with; verified_descriptor makes every check.
def signed_by?(bytes, public_key)
    envelope = JSON.parse(bytes)
    return false unless envelope.is_a?(Hash) && envelope.values_at("payload", "signature").all?(String)
    signature = Base64.strict_decode64(envelope.fetch("signature"))
    signature.bytesize == 64 &&
        public_verifier(public_key).verify(nil, signature, Base64.strict_decode64(envelope.fetch("payload")))
rescue JSON::ParserError, ArgumentError, OpenSSL::PKey::PKeyError
    false
end

# A signed descriptor envelope's payload, read with Desktop's rules for this part, host target and
# channel: at most 64 KiB; an object of exactly a base64 payload and a base64 64-byte Ed25519 signature
# over it by the given key; a payload object of exactly the part's fields (native_parts_format.rb),
# with the types and ranges Desktop reads them into. The asset URI must name the part's object path
# for this digest; which origin it is on is the compiled policy's check, not this script's.
def verified_descriptor(bytes, public_key, what, part, host_target, channel)
    verifier = public_verifier(public_key)
    raise DescriptorError, "it is larger than Desktop reads" if bytes.bytesize > DOCUMENT_LIMIT
    envelope = fields(StrictJSON.parse(bytes), NativePartsFormat::ENVELOPE_FIELDS, "the envelope")
    raise DescriptorError, "the envelope's payload and signature must be text" unless envelope.values.all?(String)
    payload_bytes = Base64.strict_decode64(envelope.fetch("payload"))
    signature = Base64.strict_decode64(envelope.fetch("signature"))
    unless signature.bytesize == 64 && verifier.verify(nil, signature, payload_bytes)
        abort "The #{what} is not signed by the parts key Desktop trusts"
    end
    payload = StrictJSON.parse(payload_bytes)
    raise DescriptorError, "the payload must be a JSON object" unless payload.is_a?(Hash)
    unless payload["kind"] == NativePartsFormat::DESCRIPTOR_KIND && payload["part"] == part &&
        payload["host_target"] == host_target && payload["channel"] == channel
        abort "The #{what} is for #{payload['part'].inspect} #{payload['host_target'].inspect} " \
            "#{payload['channel'].inspect} (#{payload['kind'].inspect}), not #{part} #{host_target} #{channel}"
    end
    fields(payload, NativePartsFormat.descriptor_fields(part), "the payload")
    compatibility = fields(payload.fetch("compatibility"), NativePartsFormat::COMPATIBILITY_FIELDS.fetch(part),
        "the compatibility")
    asset = fields(payload.fetch("asset"), NativePartsFormat::ASSET_FIELDS, "the asset")
    sequence = payload["sequence"]
    names = compatibility.reject { |key, _| key == "minimum_launcher" }.values
    checks = {
        "its version is not #{NativePartsFormat::DESCRIPTOR_VERSION}" =>
            within?(payload["version"], NativePartsFormat::DESCRIPTOR_VERSION..NativePartsFormat::DESCRIPTOR_VERSION),
        "its sequence is not from 1 to #{MAX_SEQUENCE}" => within?(sequence, 1..MAX_SEQUENCE),
        "its minimum eligible sequence is not from 1 to its sequence" =>
            within?(sequence, 1..MAX_SEQUENCE) && within?(payload["minimum_eligible_sequence"], 1..sequence),
        "its minimum launcher is not from 1 to #{MAX_U32}" => within?(compatibility["minimum_launcher"], 1..MAX_U32),
        "its compatibility names are not short lowercase names" => names.all? { |value| name?(value) },
        "its asset size is not from 1 to #{MAX_U64}" => within?(asset["byte_length"], 1..MAX_U64),
        "its asset sha256 is not 64 lowercase hex digits" => asset["sha256"].is_a?(String) && SHA256.match?(asset["sha256"]),
        "its asset format is not #{NativePartsFormat::ASSET_FORMATS.fetch(part)}" =>
            asset["format"] == NativePartsFormat::ASSET_FORMATS.fetch(part),
        "its asset uri does not name the part's object for its digest" =>
            asset["uri"].is_a?(String) && asset["sha256"].is_a?(String) &&
            asset["uri"].end_with?("/" + NativePartsFormat.object_path(part, host_target, asset["sha256"])) &&
            canonical_origin?(asset["uri"].delete_suffix("/" + NativePartsFormat.object_path(part, host_target, asset["sha256"]))),
    }
    if part == "runtime"
        provides = fields(payload.fetch("provides"), NativePartsFormat::PROVIDES_FIELDS, "the provides")
        checks["its manifest_sha256 is not 64 lowercase hex digits"] =
            payload["manifest_sha256"].is_a?(String) && SHA256.match?(payload["manifest_sha256"])
        checks["its provides are not short lowercase names"] = provides.values.all? { |value| name?(value) }
    else
        checks["its guest target is not #{GUEST_TARGETS[host_target]}"] = payload["guest_target"] == GUEST_TARGETS[host_target]
    end
    checks.each { |reason, ok| raise DescriptorError, reason unless ok }
    payload
rescue DescriptorError, StrictJSON::Error, ArgumentError, OpenSSL::PKey::PKeyError => error
    abort "The #{what} is not one Desktop accepts: #{error.message}"
end

# The channel only moves forward. Desktop keeps a floor per installation only, so a new install would
# take a lower sequence or a lower security floor without complaint. Compare with the descriptor the
# channel serves now, once Desktop would accept it.
def check_moves_forward(bytes, public_key, part, host_target, channel, sequence, minimum)
    published = verified_descriptor(bytes, public_key, "published descriptor", part, host_target, channel)
    was_sequence = published.fetch("sequence")
    was_minimum = published.fetch("minimum_eligible_sequence")
    abort "The sequence #{sequence} is not higher than the published #{was_sequence}" unless sequence > was_sequence
    abort "The security floor #{minimum} is lower than the published #{was_minimum}" unless minimum >= was_minimum
end

# Desktop accepts an origin only when the url crate serialises it back to the same text. Accept only
# text already in that form: https, a lowercase ASCII host name or a dotted-quad IPv4 address, and an
# optional port from 1 to 65535 other than 443. No user, path, query, fragment, percent-encoding, IPv6,
# short or hexadecimal IPv4 (127.1, 0x7f.1), or punycode, which this script cannot check the way the url
# crate does.
def canonical_origin?(origin)
    match = %r{\Ahttps://([a-z0-9.-]+)(?::([1-9][0-9]{0,4}))?\z}.match(origin) or return false
    host, port = match.captures
    return false if port && (port.to_i > 65_535 || port == "443")
    labels = host.split(".", -1)
    return false if host.length > 253 || labels.any?(&:empty?)
    # The url crate reads a host whose last label is a number as IPv4, and rewrites short forms.
    if labels.last.match?(/\A(?:[0-9]+|0x[0-9a-f]*)\z/)
        return labels.length == 4 && labels.all? { |octet| OCTET.match?(octet) && octet.to_i <= 255 }
    end
    labels.all? { |label| HOST_LABEL.match?(label) && !label.start_with?("xn--") }
end

def check_channel(channel)
    unless NativePartsFormat::CHANNEL_PATTERN.match?(channel.to_s) && channel.length <= 64
        abort "The channel must be lowercase letters, digits and dashes, at most 64, not #{channel.inspect}"
    end
end

def check_host_target(host_target)
    return if NativePartsFormat::HOST_TARGETS.include?(host_target)
    abort "Unsupported host target #{host_target.inspect}; expected #{NativePartsFormat::HOST_TARGETS.join(' or ')}"
end

if options[:check_upload]
    require_options(options, %i[host_target channel expect_public_key], "--check-upload")
    check_host_target(options[:host_target])
    check_channel(options[:channel])
    upload = File.binread(options.fetch(:check_upload))
    public_key = options.fetch(:expect_public_key)
    payload = verified_descriptor(upload, public_key, "descriptor to upload", part, options[:host_target],
        options[:channel])
    published = options[:published_descriptor]
    if published && File.binread(published) == upload
        puts "The channel already serves #{part} sequence #{payload['sequence']}"
    elsif published
        # A key rotation: the channel still serves a descriptor the old key signed.
        live = File.binread(published)
        baseline_key = public_key
        if options[:republish_public_key] && !signed_by?(live, public_key)
            baseline_key = options.fetch(:republish_public_key)
        end
        check_moves_forward(live, baseline_key, part, options[:host_target], options[:channel],
            payload["sequence"], payload["minimum_eligible_sequence"])
        puts "#{part} sequence #{payload['sequence']} moves the channel forward"
    else
        puts "#{part} sequence #{payload['sequence']} is the channel's first"
    end
    exit 0
end

# Numbers are plain decimal only. Ruby's Integer() reads 010 as 8, 0x2 as 2 and 1_1 as 11, and the
# script would sign the changed value. The ranges are the Rust types Desktop reads them into.
def decimal(flag, text, range)
    unless DECIMAL.match?(text) && range.cover?(text.to_i)
        abort "#{flag} must be a plain decimal number from #{range.first} to #{range.last}, not #{text.inspect}"
    end
    text.to_i
end

def run(*command)
    output, error, status = Open3.capture3(*command)
    abort "#{File.basename(command.first)} failed (#{status.exitstatus}): #{error.strip}" unless status.success?
    output
rescue SystemCallError => error
    abort "#{File.basename(command.first)} failed: #{error.message}"
end

# What the runtime archive at `source` lacks of what every shipping runtime carries, read from the
# archive itself: its manifest.json and the marker files, in one pass. A member the archive does not
# hold, or holds as anything but a regular file, counts as missing.
def runtime_shipping_problems(source, host_target)
    abort "The runtime source must be a regular file: #{source}" unless File.file?(source) && !File.symlink?(source)
    markers = [NativeRuntimeShipping::RECORDER, NativeRuntimeShipping::GUEST_POLICY]
    Dir.mktmpdir("publish-native-part-") do |directory|
        # tar fails when a named member is missing; what it did extract is read below.
        Open3.pipeline(["zstd", "-q", "-d", "-c", source],
            ["tar", "-x", "-f", "-", "-C", directory, RUNTIME_MANIFEST, *markers], err: File::NULL)
        member = lambda do |relative|
            path = File.join(directory, relative)
            File.lstat(path).file? ? File.binread(path) : nil
        rescue Errno::ENOENT, Errno::ENOTDIR
            nil
        end
        manifest_bytes = member.call(RUNTIME_MANIFEST) or abort "The archive's #{RUNTIME_MANIFEST} cannot be read"
        files = begin
            JSON.parse(manifest_bytes).fetch("files")
        rescue JSON::ParserError, KeyError, TypeError => error
            abort "The archive's #{RUNTIME_MANIFEST} cannot be read: #{error.message}"
        end
        abort "The archive's #{RUNTIME_MANIFEST} has no files object" unless files.is_a?(Hash)
        NativeRuntimeShipping.problems(host_target, files, member)
    end
end

def read_json_file(path, what)
    JSON.parse(File.binread(path))
rescue Errno::ENOENT, JSON::ParserError => error
    abort "The #{what} cannot be read: #{error.message}"
end

republishing = !options[:republish].nil?
if republishing
    require_options(options, %i[channel sequence minimum origin republish_public_key object], "--republish")
    refuse_options(options, %i[receipt archive database_layout image qemu_img runtime_receipt firmware boot_policy
        data_layout seal_receipt launcher release_commit app_repo], "--republish")
elsif part == "runtime"
    require_options(options, %i[channel sequence minimum origin launcher], "Publishing")
    require_options(options, %i[receipt database_layout release_commit], "--part runtime")
    refuse_options(options, %i[image qemu_img runtime_receipt firmware boot_policy data_layout seal_receipt],
        "--part runtime")
else
    require_options(options, %i[channel sequence minimum origin launcher], "Publishing")
    require_options(options, %i[image host_target qemu_img data_layout], "--part guest")
    refuse_options(options, %i[receipt archive database_layout release_commit app_repo], "--part guest")
    unless options[:runtime_receipt].nil? ^ (options[:firmware].nil? && options[:boot_policy].nil?)
        abort "Give either --runtime-receipt or both --firmware and --boot-policy"
    end
end
unless options[:signing_key].nil? ^ options[:signing_key_env].nil?
    abort "Give exactly one of --signing-key (--key) or --signing-key-env"
end
if options[:root]
    refuse_options(options, %i[output published_descriptor first_on_channel], "--root")
elsif options[:output]
    refuse_options(options, %i[receipt_out], "--output")
    unless options[:published_descriptor].nil? ^ options[:first_on_channel].nil?
        abort "--output needs exactly one of --published-descriptor or --first-on-channel"
    end
else
    abort "Give exactly one of --root or --output\n#{parser.banner}"
end

channel = options.fetch(:channel)
check_channel(channel)
sequence = decimal("--sequence", options.fetch(:sequence), 1..MAX_SEQUENCE)
minimum = decimal("--minimum-eligible-sequence", options.fetch(:minimum), 1..MAX_SEQUENCE)
abort "The minimum eligible sequence must be between 1 and the sequence" unless minimum <= sequence
launcher = decimal("--launcher", options.fetch(:launcher), 1..MAX_U32) unless republishing
origin = options.fetch(:origin)
unless canonical_origin?(origin)
    abort "The origin must be an exact HTTPS origin, lowercase, with no path and a port from 1 to " \
        "65535 if any, such as https://downloads.copilotkit.ai, not #{origin.inspect}"
end

# The part's source file, and the facts its descriptor carries beyond the asset.
if republishing
    # Read the old descriptor's own host target and channel first, then verify it with them, so it is
    # read with exactly the rules it was published under.
    resign_bytes = File.binread(options.fetch(:republish))
    claimed = begin
        JSON.parse(Base64.strict_decode64(JSON.parse(resign_bytes).fetch("payload")))
    rescue JSON::ParserError, ArgumentError, KeyError, TypeError, NoMethodError => error
        abort "The descriptor to republish cannot be read: #{error.message}"
    end
    abort "The descriptor to republish has no payload object" unless claimed.is_a?(Hash)
    host_target = claimed["host_target"]
    check_host_target(host_target)
    if options[:host_target] && options[:host_target] != host_target
        abort "The descriptor to republish is for #{host_target}, not --host-target #{options[:host_target]}"
    end
    resign_channel = claimed["channel"]
    check_channel(resign_channel)
    resigned = verified_descriptor(resign_bytes, options.fetch(:republish_public_key), "descriptor to republish",
        part, host_target, resign_channel)
    if part == "runtime"
        manifest_sha256 = resigned.fetch("manifest_sha256")
        provides = resigned.fetch("provides")
    end
    source = File.expand_path(options.fetch(:object))
elsif part == "runtime"
    receipt = read_json_file(options.fetch(:receipt), "runtime receipt")
    host_target = receipt["target"]
    check_host_target(host_target)
    if options[:host_target] && options[:host_target] != host_target
        abort "The runtime receipt is for #{host_target}, not --host-target #{options[:host_target]}"
    end
    abort "The runtime receipt's format is not tar.zst" unless receipt["format"] == "tar.zst"
    unless NativePartsFormat::PROVIDERS.include?(receipt["provider"])
        abort "The runtime receipt names an unknown provider #{receipt['provider'].inspect}"
    end
    source = File.expand_path(options[:archive] || File.join(File.dirname(options.fetch(:receipt)), "runtime.tar.zst"))
    if receipt.key?(NativeRuntimeShipping::TEST_BUILD_FIELD)
        abort "The runtime receipt is from a test build (#{NativeRuntimeShipping::TEST_BUILD_FLAG}), which is never published"
    end
    missing_markers = runtime_shipping_problems(source, host_target)
    unless missing_markers.empty?
        abort "This runtime cannot ship: #{missing_markers.join('; ')}"
    end
    manifest_sha256 = receipt["manifest_sha256"]
    abort "The runtime receipt has no manifest_sha256" unless manifest_sha256.is_a?(String) && SHA256.match?(manifest_sha256)
    provides = receipt["provides"]
    unless provides.is_a?(Hash) && provides.keys.sort == NativePartsFormat::PROVIDES_FIELDS.sort &&
        provides.values.all? { |value| name?(value) }
        abort "The runtime receipt's provides must be exactly firmware and boot_policy, as short lowercase " \
            "names, not #{provides.inspect}"
    end
    database_layout = options.fetch(:database_layout)
    abort "--database-layout must be a short lowercase name" unless name?(database_layout)
else
    host_target = options.fetch(:host_target)
    check_host_target(host_target)
    if options[:runtime_receipt]
        runtime_receipt = read_json_file(options.fetch(:runtime_receipt), "runtime receipt")
        unless runtime_receipt["target"] == host_target
            abort "The runtime receipt is for #{runtime_receipt['target'].inspect}, not #{host_target}"
        end
        firmware, boot_policy = (runtime_receipt["provides"] || {}).values_at("firmware", "boot_policy")
    else
        firmware = options.fetch(:firmware)
        boot_policy = options.fetch(:boot_policy)
    end
    data_layout = options.fetch(:data_layout)
    { "firmware" => firmware, "boot policy" => boot_policy, "data layout" => data_layout }.each do |what, value|
        abort "The guest's #{what} must be a short lowercase name, not #{value.inspect}" unless name?(value)
    end
    source = File.expand_path(options.fetch(:image))
end

# The private key: Ed25519 only, from a file or the named environment variable.
pem = if options[:signing_key]
    File.read(options.fetch(:signing_key))
else
    ENV.fetch(options.fetch(:signing_key_env)) { abort "#{options.fetch(:signing_key_env)} is not set" }
end
begin
    key = OpenSSL::PKey.read(pem)
rescue OpenSSL::PKey::PKeyError
    abort "The signing key is not a readable private key"
end
pem = nil
abort "The signing key must be an Ed25519 private key" unless key.oid == "ED25519"
begin
    key.private_to_der
rescue OpenSSL::PKey::PKeyError
    abort "The signing key must be an Ed25519 private key"
end
spki = key.public_to_der
abort "Unexpected Ed25519 public key encoding" unless spki.bytesize == 44 && spki.start_with?(ED25519_SPKI_PREFIX)
public_key = Base64.strict_encode64(spki.byteslice(12, 32))
if options[:expect_public_key] && options.fetch(:expect_public_key).strip != public_key
    abort "The signing key does not match the expected public key that Desktop trusts"
end

# Where it goes. In --root mode the feed's own current descriptor is the published one.
root = File.expand_path(options[:root] || options.fetch(:output))
object_relative = nil # set once the digest is known
current_relative = NativePartsFormat.current_descriptor_path(part, host_target, channel)
numbered_relative = NativePartsFormat.numbered_descriptor_path(part, host_target, channel, sequence)
published_bytes = nil
if options[:root]
    abort "The feed root must be a directory: #{root}" unless File.directory?(root)
    current = File.join(root, current_relative)
    published_bytes = File.binread(current) if File.exist?(current)
else
    FileUtils.mkdir_p(root, mode: 0o700)
    abort "The output directory must be empty: #{root}" unless Dir.empty?(root)
    published_bytes = File.binread(options.fetch(:published_descriptor)) if options[:published_descriptor]
end

# The channel's published descriptor, checked before any source is read: it must be one Desktop accepts,
# signed by this key (or, for a key rotation, by the key being rotated from), and the new sequence and
# floor must not be lower. An equal sequence is decided once the descriptor is signed: the identical
# descriptor again is a no-op, anything else is refused.
baseline_key = public_key
if published_bytes && republishing && !signed_by?(published_bytes, public_key)
    baseline_key = options.fetch(:republish_public_key)
end
if published_bytes
    baseline = verified_descriptor(published_bytes, baseline_key, "published descriptor", part, host_target, channel)
    if sequence < baseline.fetch("sequence")
        abort "The sequence #{sequence} is not higher than the published #{baseline['sequence']}"
    end
    if minimum < baseline.fetch("minimum_eligible_sequence")
        abort "The security floor #{minimum} is lower than the published #{baseline['minimum_eligible_sequence']}"
    end
    # A republish on the same channel signs an old object again under a new sequence. One published
    # below the channel's live floor is a part Desktop must no longer run: signing it again would
    # bring it back.
    if republishing && resign_channel == channel
        floor = baseline.fetch("minimum_eligible_sequence")
        if resigned.fetch("sequence") < floor
            abort "The object to republish was published at sequence #{resigned['sequence']}, below the " \
                "channel's live floor #{floor}"
        end
    end
end
# Across channels, the floor that counts is the source channel's own: an object below it must not
# come back on another channel, signed with the current key.
if republishing && resign_channel != channel
    source_relative = NativePartsFormat.current_descriptor_path(part, host_target, resign_channel)
    source_live = if options[:source_channel_descriptor]
        File.binread(options[:source_channel_descriptor])
    elsif options[:root]
        File.join(root, source_relative).then { |file| File.exist?(file) ? File.binread(file) : nil }
    end
    unless source_live
        abort "Republishing from channel #{resign_channel} to #{channel} needs that channel's live descriptor " \
            "(--source-channel-descriptor), to hold the object to its floor"
    end
    source_key = signed_by?(source_live, public_key) ? public_key : options.fetch(:republish_public_key)
    source_floor = verified_descriptor(source_live, source_key, "source channel's live descriptor", part, host_target,
        resign_channel).fetch("minimum_eligible_sequence")
    if resigned.fetch("sequence") < source_floor
        abort "The object to republish was published at sequence #{resigned['sequence']}, below channel " \
            "#{resign_channel}'s live floor #{source_floor}"
    end
end
# Nor may a republish keep an object below the floor it is signed with.
if republishing && resign_channel == channel && resigned.fetch("sequence") < minimum
    abort "The object to republish was published at sequence #{resigned['sequence']}, below the floor #{minimum} " \
        "it would be signed with"
end

# Check the source before anything is written. A republished object is checked by its digest below:
# the old descriptor's signature vouches for the bytes it names.
abort "The #{part} source must be a regular file: #{source}" unless File.file?(source) && !File.symlink?(source)
if republishing
    nil
elsif part == "runtime"
    # The archive's own manifest.json must be the one the receipt names: it is what Desktop checks the
    # unpacked tree against.
    manifest_bytes = Open3.pipeline_r(["zstd", "-q", "-d", "-c", source], ["tar", "-x", "-O", "-f", "-", RUNTIME_MANIFEST]) do |out, threads|
        bytes = out.read
        abort "The archive's #{RUNTIME_MANIFEST} cannot be read" unless threads.all? { |thread| thread.value.success? }
        bytes
    end
    unless Digest::SHA256.hexdigest(manifest_bytes) == manifest_sha256
        abort "The archive's #{RUNTIME_MANIFEST} is not the one the receipt names (#{manifest_sha256})"
    end
    manifest = JSON.parse(manifest_bytes)
    unless manifest["target"] == host_target && manifest["provider"] == receipt["provider"]
        abort "The archive's manifest is for #{manifest['target']} #{manifest['provider']}, not the receipt's"
    end
    # The web app it serves and the artifacts kit its server uses must be the release's: the manifest
    # names the commit they were built from and each tree's digest, each digest matches the archive's
    # files there and the manifest's records of them, and the commit is the release commit or one
    # whose app/ is the same.
    app_commit = manifest["app_commit"]
    abort "The runtime manifest has no app_commit" unless NativeAppBuild::COMMIT.match?(app_commit.to_s)
    NativeAppBuild::TREES.each do |tree|
        abort "The runtime manifest has no #{tree.field}" unless NativeAppBuild::TREE_SHA256.match?(manifest[tree.field].to_s)
    end
    Dir.mktmpdir("publish-native-part-app-") do |unpacked|
        Open3.pipeline_r(["zstd", "-q", "-d", "-c", source],
            ["tar", "-x", "-f", "-", "-C", unpacked, *NativeAppBuild::TREES.map(&:path)]) do |out, threads|
            out.read
            abort "The archive does not hold #{NativeAppBuild::TREES.map(&:path).join(' and ')}" unless
                threads.all? { |thread| thread.value.success? }
        end
        NativeAppBuild::TREES.each do |tree|
            files, problem = NativeAppBuild.files(File.join(unpacked, tree.path), tree)
            abort "The archive's #{tree.path}: #{problem}" if problem
            actual = NativeAppBuild.tree_sha256(files)
            unless actual == manifest[tree.field]
                abort "The runtime manifest's #{tree.field} #{manifest[tree.field]} does not match the " \
                    "#{tree.name}'s files (#{actual})"
            end
            unless NativeAppBuild.from_records(manifest.fetch("files"), tree) == files
                abort "The runtime manifest's records of #{tree.path} are not the archive's #{tree.name} files"
            end
        end
    end
    app_repo = File.expand_path(options[:app_repo] || File.join(__dir__, "../.."))
    problem = NativeAppBuild.commit_problem(app_repo, app_commit, options.fetch(:release_commit))
    abort problem if problem
else
    # A regular, standalone QCOW2 (no backing file, no external data file, not encrypted, not corrupt),
    # checked with the rules Desktop applies, plus a `qemu-img check`.
    # A bare name is looked up on PATH; a path is taken as given.
    qemu_img = options.fetch(:qemu_img)
    qemu_img = File.expand_path(qemu_img) if qemu_img.include?("/")
    info = JSON.parse(run(qemu_img, "info", "--output=json", "-f", "qcow2", source))
    details = info.dig("format-specific", "data")
    unless info["format"] == "qcow2" && info["virtual-size"].to_i.positive? &&
        !info.key?("backing-filename") && !info.key?("full-backing-filename") && info["encrypted"] != true &&
        details.is_a?(Hash) && !details.key?("data-file") && details["corrupt"] != true
        abort "The guest is not a standalone QCOW2 image"
    end
    run(qemu_img, "check", "-q", "-f", "qcow2", source)
end

# Copy once (a clone where the filesystem allows) beside where it goes, then hash the copy that will be
# published, so the bytes signed are the bytes served.
File.umask(0o022)
objects = File.join(root, File.dirname(NativePartsFormat.object_path(part, host_target, "0" * 64)))
FileUtils.mkdir_p(objects)
staged = File.join(objects, ".staged-#{Process.pid}.#{NativePartsFormat::ASSET_FORMATS.fetch(part)}")
begin
    if RUBY_PLATFORM.include?("darwin")
        run("/bin/cp", "-c", source, staged)
    else
        run("cp", "--reflink=auto", source, staged)
    end
    File.chmod(0o444, staged)
    byte_length = File.size(staged)
    sha256 = Digest::SHA256.file(staged).hexdigest
    abort "The #{part} changed while it was copied" unless byte_length == File.size(source)
    if republishing
        named = resigned.fetch("asset")
        unless sha256 == named["sha256"] && byte_length == named["byte_length"]
            abort "The object is not the one the descriptor to republish names (#{named['sha256']}, " \
                "#{named['byte_length']} bytes)"
        end
    elsif part == "runtime" && !(sha256 == receipt["sha256"] && byte_length == receipt["byte_length"])
        abort "The archive is not the one the receipt names (#{receipt['sha256']}, #{receipt['byte_length']} bytes)"
    end
    if part == "guest" && options[:seal_receipt]
        seal = read_json_file(options.fetch(:seal_receipt), "seal receipt")
        unless seal["cleanPolicyImageSha256"] == sha256 && seal["cleanPolicyImageBytes"] == byte_length
            abort "The guest does not match its seal receipt (expected #{seal['cleanPolicyImageSha256']}, " \
                "#{seal['cleanPolicyImageBytes']} bytes)"
        end
    end

    object_relative = NativePartsFormat.object_path(part, host_target, sha256)
    asset_uri = "#{origin}/#{object_relative}"
    payload = {
        "kind" => NativePartsFormat::DESCRIPTOR_KIND,
        "version" => NativePartsFormat::DESCRIPTOR_VERSION,
        "part" => part,
        "sequence" => sequence,
        "minimum_eligible_sequence" => minimum,
        "channel" => channel,
        "host_target" => host_target,
        "compatibility" => if republishing
            resigned.fetch("compatibility")
        elsif part == "runtime"
            { "minimum_launcher" => launcher, "database_layout" => database_layout }
        else
            { "minimum_launcher" => launcher, "firmware" => firmware, "boot_policy" => boot_policy,
              "data_layout" => data_layout }
        end,
        "asset" => {
            "byte_length" => byte_length, "sha256" => sha256, "uri" => asset_uri,
            "format" => NativePartsFormat::ASSET_FORMATS.fetch(part),
        },
    }
    if part == "runtime"
        payload["manifest_sha256"] = manifest_sha256
        payload["provides"] = { "firmware" => provides.fetch("firmware"), "boot_policy" => provides.fetch("boot_policy") }
    else
        payload["guest_target"] = GUEST_TARGETS.fetch(host_target)
    end
    abort "The payload's fields are not the format's" unless payload.keys == NativePartsFormat.descriptor_fields(part)
    payload_bytes = JSON.generate(payload)
    envelope = JSON.generate({
        "payload" => Base64.strict_encode64(payload_bytes),
        "signature" => Base64.strict_encode64(key.sign(nil, payload_bytes)),
    }) + "\n"
    # Read back what was signed as the upload check and Desktop will read it.
    verified_descriptor(envelope, public_key, "signed descriptor", part, host_target, channel)

    # Publishing the same descriptor again is a no-op; anything else must move the channel forward. A
    # republish under a new key reads a channel that the old key still signs as its baseline.
    already_published = published_bytes == envelope
    if published_bytes && !already_published
        check_moves_forward(published_bytes, baseline_key, part, host_target, channel, sequence, minimum)
    end

    # Publish order: the object, then the numbered descriptor, then the channel's descriptor. Anything
    # already there must hold exactly these bytes: objects and numbered descriptors are immutable.
    object = File.join(root, object_relative)
    if File.exist?(object)
        unless File.size(object) == byte_length && Digest::SHA256.file(object).hexdigest == sha256
            abort "#{object_relative} already holds other bytes"
        end
        File.unlink(staged)
    else
        File.rename(staged, object)
    end
ensure
    File.unlink(staged) if staged && File.exist?(staged)
end

def write_once(root, relative, bytes)
    path = File.join(root, relative)
    if File.exist?(path)
        abort "#{relative} already holds other bytes" unless File.binread(path) == bytes
        return
    end
    write_replacing(root, relative, bytes)
end

# Stage beside the target, then rename over it, so a server never serves half a descriptor.
def write_replacing(root, relative, bytes)
    path = File.join(root, relative)
    FileUtils.mkdir_p(File.dirname(path))
    staged = "#{path}.staged-#{Process.pid}"
    File.binwrite(staged, bytes)
    File.chmod(0o444, staged)
    File.rename(staged, path)
end

write_once(root, numbered_relative, envelope)
# In --root mode the feed already serves these bytes. An --output layout is new and empty, and the
# publish job uploads the channel's descriptor that receipt.json names, so it is always written there:
# a re-run then completes as a no-op (or finishes a partial publish) instead of finding no file.
write_replacing(root, current_relative, envelope) unless already_published && options[:root]

result = {
    "time_local" => Time.now.strftime("%Y-%m-%d %I:%M:%S %p %Z"),
    "part" => part,
    "host_target" => host_target,
    "channel" => channel,
    "sequence" => sequence,
    "minimum_eligible_sequence" => minimum,
    "public_key" => public_key,
    "already_published" => already_published,
    "asset" => {
        "path" => object_relative, "uri" => asset_uri, "byte_length" => byte_length, "sha256" => sha256,
        "format" => NativePartsFormat::ASSET_FORMATS.fetch(part),
    },
    "descriptor" => {
        "path" => current_relative,
        "immutable_path" => numbered_relative,
        "uri" => "#{origin}/#{current_relative}",
        "payload_sha256" => Digest::SHA256.hexdigest(payload_bytes),
        "envelope_sha256" => Digest::SHA256.hexdigest(envelope),
    },
}
result["manifest_sha256"] = manifest_sha256 if part == "runtime"
if republishing
    result["republished_from"] = {
        "channel" => resigned.fetch("channel"), "sequence" => resigned.fetch("sequence"),
        "uri" => resigned.dig("asset", "uri"), "public_key" => options.fetch(:republish_public_key).strip,
    }
end
result_bytes = JSON.pretty_generate(result) + "\n"
File.binwrite(File.join(root, "receipt.json"), result_bytes) if options[:output]
File.binwrite(File.expand_path(options[:receipt_out]), result_bytes) if options[:receipt_out]
puts result_bytes
