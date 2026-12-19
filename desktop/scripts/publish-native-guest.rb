# Turns one sealed Agent Computer guest image into the signed, publishable layout that Desktop's
# native guest acquisition (desktop/src-tauri/src/native_guest_delivery.rs) consumes.
#
# The output directory mirrors the download distribution's paths, so it can be uploaded as is:
#
#   guests/<host_target>/images/<sha256>.qcow2           immutable guest, named by its digest
#   guests/<host_target>/<channel>/descriptors/<n>.json  immutable signed descriptor, sequence n
#   guests/<host_target>/<channel>/descriptor.json       the channel's current signed descriptor
#   guest-delivery.json                                  the matching packaged policy for Desktop
#   receipt.json                                         what was signed, with digests
#
# Publish in this order: the image, then descriptors/<n>.json, check the distribution serves both
# with the expected bytes, and only then descriptor.json (.github/workflows/native-guest-publish.yml).
#
# The descriptor is the signed envelope Desktop verifies: {"payload": base64(JSON),
# "signature": base64(Ed25519 over those exact payload bytes)}, the same pattern as
# security_floor.rs, under the separate guest trust keys of the packaged policy.
#
# The signing key is an Ed25519 private key in PEM, read from a file (--signing-key) or from an
# environment variable (--signing-key-env), never from the command line. --expect-public-key pins
# the key Desktop trusts, so a wrong secret fails here instead of in every installed app.
#
# --check-upload DESCRIPTOR runs right before the channel's descriptor.json is uploaded, and signs
# nothing: it refuses unless DESCRIPTOR, signed by --expect-public-key, still moves the channel
# forward from the live descriptor (--published-descriptor, whose signature it checks too), or is
# already exactly what the channel serves. A re-run of an older run's publish job, with its kept
# artifact, must not move the channel back.
#
# Every descriptor this script reads or writes (the live one, the one to upload, and its own signed
# output) goes through verified_descriptor. It reads JSON as strictly as Desktop does, and it makes
# the same field, type, range, sequence and floor checks. It does not make Desktop's checks against
# the bundled policy.
#
# The signature check is not the same. Desktop uses strict Ed25519 (ed25519_dalek verify_strict).
# This script uses OpenSSL's Ed25519 verify, which is not strict. A non-canonical or small-order
# signature made with the real private key can pass here and be refused by every Desktop (the
# fixture small-order-r.json is one). The normal signer, OpenSSL's sign, always makes signatures
# Desktop accepts.

require "base64"
require "digest"
require "fileutils"
require "json"
require "open3"
require "openssl"
require "optparse"
require "strscan"

TARGETS = {
    "aarch64-apple-darwin" => "aarch64-unknown-linux-gnu",
    "x86_64-pc-windows-msvc" => "x86_64-unknown-linux-gnu",
}.freeze
MAX_SEQUENCE = (1 << 53) - 1
MAX_U32 = (1 << 32) - 1
MAX_U64 = (1 << 64) - 1
DECIMAL = /\A(?:0|[1-9][0-9]*)\z/
OCTET = /\A(?:0|[1-9][0-9]{0,2})\z/
HOST_LABEL = /\A[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\z/
DOCUMENT_LIMIT = 64 * 1024
SHA256 = /\A[0-9a-f]{64}\z/
NAME = /\A[a-z0-9][a-z0-9.-]{0,63}\z/
ED25519_SPKI_PREFIX = ["302a300506032b6570032100"].pack("H*")

options = { launcher: nil }
parser = OptionParser.new do |opts|
    opts.banner = "Usage: ruby publish-native-guest.rb --image GUEST.qcow2 --host-target TARGET --channel NAME " \
        "--sequence N --minimum-eligible-sequence N --origin https://HOST --qemu-img PATH " \
        "--launcher N --firmware ID --boot-policy ID --data-layout ID " \
        "(--signing-key PEM | --signing-key-env VAR) [--expect-public-key BASE64] " \
        "(--published-descriptor JSON | --first-on-channel) [--seal-receipt JSON] --output EMPTY_DIRECTORY"
    opts.on("--image PATH") { |value| options[:image] = value }
    opts.on("--host-target TARGET") { |value| options[:host_target] = value }
    opts.on("--channel NAME") { |value| options[:channel] = value }
    opts.on("--sequence N") { |value| options[:sequence] = value }
    opts.on("--minimum-eligible-sequence N") { |value| options[:minimum] = value }
    opts.on("--origin URL") { |value| options[:origin] = value }
    opts.on("--qemu-img PATH") { |value| options[:qemu_img] = value }
    opts.on("--launcher N") { |value| options[:launcher] = value }
    opts.on("--firmware ID") { |value| options[:firmware] = value }
    opts.on("--boot-policy ID") { |value| options[:boot_policy] = value }
    opts.on("--data-layout ID") { |value| options[:data_layout] = value }
    opts.on("--signing-key PATH") { |value| options[:signing_key] = value }
    opts.on("--signing-key-env VAR") { |value| options[:signing_key_env] = value }
    opts.on("--expect-public-key BASE64") { |value| options[:expect_public_key] = value }
    opts.on("--published-descriptor PATH") { |value| options[:published_descriptor] = value }
    opts.on("--first-on-channel") { options[:first_on_channel] = true }
    opts.on("--seal-receipt PATH") { |value| options[:seal_receipt] = value }
    opts.on("--output PATH") { |value| options[:output] = value }
    opts.on("--check-upload DESCRIPTOR") { |value| options[:check_upload] = value }
end
begin
    parser.parse!(ARGV)
rescue OptionParser::ParseError => error
    abort "#{error.message}\n#{parser.banner}"
end
abort parser.banner unless ARGV.empty?
unless options[:published_descriptor].nil? ^ options[:first_on_channel].nil?
    abort "Give exactly one of --published-descriptor or --first-on-channel"
end

# Strict JSON, read the way Desktop's serde_json reads it: RFC 8259 only, UTF-8, a repeated key in
# an object refused, at most 128 levels deep. Ruby's JSON.parse keeps the last of a repeated key and
# skips /* */ comments (json 2.9), so the same bytes could read as sequence 2 here while every
# Desktop refuses them. The json gem has no switch for either in the versions the workflow's apt
# Ruby may bring, so this small reader is the one place a descriptor is parsed.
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
ENVELOPE_FIELDS = %w[payload signature].freeze
DESCRIPTOR_FIELDS = %w[kind version sequence minimum_eligible_sequence channel host_target guest_target
                       compatibility asset].freeze
COMPATIBILITY_FIELDS = %w[minimum_launcher firmware boot_policy data_layout].freeze
ASSET_FIELDS = %w[byte_length sha256 uri].freeze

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

# A signed descriptor envelope's payload, read with the rules of Desktop's GuestPolicy::verify
# (native_guest_delivery.rs) for this host target and channel: at most 64 KiB; an object of exactly
# a base64 payload and a base64 64-byte Ed25519 signature over it by the given key; a payload object
# of exactly Desktop's fields, with the types and ranges it reads them into.
# Two differences. Desktop also checks the asset URL and the compatibility against its bundled
# policy, which this script does not have here. And the signature check here is OpenSSL's Ed25519
# verify, not Desktop's verify_strict: a non-canonical or small-order signature can pass here and be
# refused by Desktop. Both the live descriptor and the one to upload are read through this.
def verified_descriptor(bytes, public_key, what, host_target, channel)
    raw = begin
        Base64.strict_decode64(public_key.to_s.strip)
    rescue ArgumentError
        ""
    end
    abort "The guest public key must be 32 bytes of base64" unless raw.bytesize == 32
    verifier = OpenSSL::PKey.read(ED25519_SPKI_PREFIX + raw)
    raise DescriptorError, "it is larger than Desktop reads" if bytes.bytesize > DOCUMENT_LIMIT
    envelope = fields(StrictJSON.parse(bytes), ENVELOPE_FIELDS, "the envelope")
    raise DescriptorError, "the envelope's payload and signature must be text" unless envelope.values.all?(String)
    payload_bytes = Base64.strict_decode64(envelope.fetch("payload"))
    signature = Base64.strict_decode64(envelope.fetch("signature"))
    unless signature.bytesize == 64 && verifier.verify(nil, signature, payload_bytes)
        abort "The #{what} is not signed by the guest key Desktop trusts"
    end
    payload = fields(StrictJSON.parse(payload_bytes), DESCRIPTOR_FIELDS, "the payload")
    compatibility = fields(payload.fetch("compatibility"), COMPATIBILITY_FIELDS, "the compatibility")
    asset = fields(payload.fetch("asset"), ASSET_FIELDS, "the asset")
    unless payload["kind"] == "openbot-native-guest" && payload["host_target"] == host_target &&
        payload["channel"] == channel
        abort "The #{what} is for #{payload['host_target']} #{payload['channel']} (#{payload['kind']}), " \
            "not #{host_target} #{channel}"
    end
    sequence = payload["sequence"]
    {
        "its version is not 1" => within?(payload["version"], 1..1),
        "its sequence is not from 1 to #{MAX_SEQUENCE}" => within?(sequence, 1..MAX_SEQUENCE),
        "its minimum eligible sequence is not from 1 to its sequence" =>
            within?(sequence, 1..MAX_SEQUENCE) && within?(payload["minimum_eligible_sequence"], 1..sequence),
        "its guest target is not #{TARGETS[host_target]}" => payload["guest_target"] == TARGETS[host_target],
        "its minimum launcher is not from 1 to #{MAX_U32}" => within?(compatibility["minimum_launcher"], 1..MAX_U32),
        "its compatibility names are not text" =>
            compatibility.values_at("firmware", "boot_policy", "data_layout").all?(String),
        "its asset size is not from 1 to #{MAX_U64}" => within?(asset["byte_length"], 1..MAX_U64),
        "its asset sha256 is not 64 lowercase hex digits" => asset["sha256"].is_a?(String) && SHA256.match?(asset["sha256"]),
        "its asset uri is not text" => asset["uri"].is_a?(String),
    }.each { |reason, ok| raise DescriptorError, reason unless ok }
    payload
rescue DescriptorError, StrictJSON::Error, ArgumentError, OpenSSL::PKey::PKeyError => error
    abort "The #{what} is not one Desktop accepts: #{error.message}"
end

# The channel only moves forward. Desktop keeps a floor per installation only, so a new install
# would take a lower sequence (an older guest) or a lower security floor without complaint. Compare
# with the descriptor the channel serves now, once Desktop would accept it; --first-on-channel says
# nothing is published yet.
def check_moves_forward(path, public_key, host_target, channel, sequence, minimum)
    published = verified_descriptor(File.binread(path), public_key, "published descriptor", host_target, channel)
    was_sequence = published.fetch("sequence")
    was_minimum = published.fetch("minimum_eligible_sequence")
    unless sequence > was_sequence
        abort "The sequence #{sequence} is not higher than the published #{was_sequence}"
    end
    unless minimum >= was_minimum
        abort "The security floor #{minimum} is lower than the published #{was_minimum}"
    end
end

if options[:check_upload]
    missing = %i[host_target channel expect_public_key].reject { |key| options[key] }
    abort "--check-upload needs #{missing.map { |key| "--#{key.to_s.tr('_', '-')}" }.join(', ')}" unless missing.empty?
    upload = File.binread(options.fetch(:check_upload))
    public_key = options.fetch(:expect_public_key)
    payload = verified_descriptor(upload, public_key, "descriptor to upload", options[:host_target], options[:channel])
    published = options[:published_descriptor]
    if published && File.binread(published) == upload
        puts "The channel already serves sequence #{payload['sequence']}"
    elsif published
        check_moves_forward(published, public_key, options[:host_target], options[:channel],
            payload["sequence"], payload["minimum_eligible_sequence"])
        puts "Sequence #{payload['sequence']} moves the channel forward"
    else
        puts "Sequence #{payload['sequence']} is the channel's first guest"
    end
    exit 0
end
missing = %i[image host_target channel sequence minimum origin qemu_img launcher firmware boot_policy data_layout output]
    .reject { |key| options[key] }
abort "Missing #{missing.map { |key| "--#{key.to_s.tr('_', '-')}" }.join(', ')}\n#{parser.banner}" unless missing.empty?
unless options[:signing_key].nil? ^ options[:signing_key_env].nil?
    abort "Give exactly one of --signing-key or --signing-key-env"
end

host_target = options.fetch(:host_target)
guest_target = TARGETS[host_target] or abort "Unsupported host target #{host_target}; expected #{TARGETS.keys.join(' or ')}"
channel = options.fetch(:channel)
abort "The channel must be a short lowercase name" unless NAME.match?(channel)
# Numbers are plain decimal only. Ruby's Integer() reads 010 as 8, 0x2 as 2 and 1_1 as 11, and the
# script would sign the changed value. The ranges are the Rust types Desktop reads them into.
def decimal(flag, text, range)
    unless DECIMAL.match?(text) && range.cover?(text.to_i)
        abort "#{flag} must be a plain decimal number from #{range.first} to #{range.last}, not #{text.inspect}"
    end
    text.to_i
end
sequence = decimal("--sequence", options.fetch(:sequence), 1..MAX_SEQUENCE)
minimum = decimal("--minimum-eligible-sequence", options.fetch(:minimum), 1..MAX_SEQUENCE)
abort "The minimum eligible sequence must be between 1 and the sequence" unless minimum <= sequence
options[:launcher] = decimal("--launcher", options.fetch(:launcher), 1..MAX_U32)
%i[firmware boot_policy data_layout].each do |key|
    abort "--#{key.to_s.tr('_', '-')} must be a short lowercase name" unless NAME.match?(options.fetch(key))
end

# Desktop accepts an origin only when the url crate serialises it back to the same text. Accept
# only text already in that form: https, a lowercase ASCII host name or a dotted-quad IPv4 address,
# and an optional port from 1 to 65535 other than 443. Nothing else: no user, path, query, fragment,
# percent-encoding, IPv6, short or hexadecimal IPv4 (127.1, 0x7f.1), or punycode, which this script
# cannot check the way the url crate does. Port 0 is refused too: Desktop accepts it, but nothing can
# download from it.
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
origin = options.fetch(:origin)
unless canonical_origin?(origin)
    abort "The origin must be an exact HTTPS origin, lowercase, with no path and a port from 1 to " \
        "65535 if any, such as https://downloads.copilotkit.ai, not #{origin.inspect}"
end

def run(*command)
    output, error, status = Open3.capture3(*command)
    abort "#{File.basename(command.first)} failed (#{status.exitstatus}): #{error.strip}" unless status.success?
    output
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
if options[:published_descriptor]
    check_moves_forward(options.fetch(:published_descriptor), public_key, host_target, channel, sequence, minimum)
end

# The image: a regular, standalone QCOW2 (no backing file, no external data file, not encrypted,
# not corrupt), checked with the rules Desktop applies, plus a `qemu-img check`. Desktop runs its
# bundled qemu-img; this script runs the one given with --qemu-img.
image = File.expand_path(options.fetch(:image))
abort "The guest image must be a regular file: #{image}" unless File.lstat(image).file?
qemu_img = File.expand_path(options.fetch(:qemu_img))
info = JSON.parse(run(qemu_img, "info", "--output=json", "-f", "qcow2", image))
details = info.dig("format-specific", "data")
unless info["format"] == "qcow2" && info["virtual-size"].to_i.positive? &&
    !info.key?("backing-filename") && !info.key?("full-backing-filename") && info["encrypted"] != true &&
    details.is_a?(Hash) && !details.key?("data-file") && details["corrupt"] != true
    abort "The guest is not a standalone QCOW2 image"
end
run(qemu_img, "check", "-q", "-f", "qcow2", image)

output = File.expand_path(options.fetch(:output))
FileUtils.mkdir_p(output, mode: 0o700)
abort "The output directory must be empty: #{output}" unless Dir.empty?(output)
File.umask(0o022)

guest_root = File.join(output, "guests", host_target)
images = File.join(guest_root, "images")
channel_root = File.join(guest_root, channel)
descriptors = File.join(channel_root, "descriptors")
[images, descriptors].each { |path| FileUtils.mkdir_p(path) }

# Copy once (a clone where the filesystem allows), then hash the copy that will be published.
staged = File.join(images, ".staged.qcow2")
if RUBY_PLATFORM.include?("darwin")
    run("/bin/cp", "-c", image, staged)
else
    run("cp", "--reflink=auto", image, staged)
end
File.chmod(0o444, staged)
bytes = File.size(staged)
sha256 = Digest::SHA256.file(staged).hexdigest
abort "The guest changed while it was copied" unless bytes == File.size(image)
image_path = File.join(images, "#{sha256}.qcow2")
File.rename(staged, image_path)

if options[:seal_receipt]
    seal = JSON.parse(File.read(options.fetch(:seal_receipt)))
    unless seal["cleanPolicyImageSha256"] == sha256 && seal["cleanPolicyImageBytes"] == bytes
        abort "The guest does not match its seal receipt (expected #{seal['cleanPolicyImageSha256']}, " \
            "#{seal['cleanPolicyImageBytes']} bytes)"
    end
end

asset_uri = "#{origin}/guests/#{host_target}/images/#{sha256}.qcow2"
payload = {
    "kind" => "openbot-native-guest",
    "version" => 1,
    "sequence" => sequence,
    "minimum_eligible_sequence" => minimum,
    "channel" => channel,
    "host_target" => host_target,
    "guest_target" => guest_target,
    "compatibility" => {
        "minimum_launcher" => options.fetch(:launcher),
        "firmware" => options.fetch(:firmware),
        "boot_policy" => options.fetch(:boot_policy),
        "data_layout" => options.fetch(:data_layout),
    },
    "asset" => { "byte_length" => bytes, "sha256" => sha256, "uri" => asset_uri },
}
payload_bytes = JSON.generate(payload)
signature = key.sign(nil, payload_bytes)
envelope = JSON.generate({
    "payload" => Base64.strict_encode64(payload_bytes),
    "signature" => Base64.strict_encode64(signature),
}) + "\n"
# Read back what was signed as the upload check will read it. OpenSSL's sign makes a signature
# that Desktop's strict check also accepts.
verified_descriptor(envelope, public_key, "signed descriptor", host_target, channel)
File.write(File.join(descriptors, "#{sequence}.json"), envelope)
File.write(File.join(channel_root, "descriptor.json"), envelope)

# The packaged policy that trusts this key and reads this channel. Desktop's capabilities must
# meet every descriptor requirement; the producer writes exactly the published ones.
policy = {
    "kind" => "openbot-native-guest-policy",
    "version" => 1,
    "keys" => [public_key],
    "origins" => [origin],
    "descriptor_uri" => "#{origin}/guests/#{host_target}/#{channel}/descriptor.json",
    "channel" => channel,
    "host_target" => host_target,
    "guest_target" => guest_target,
    "capabilities" => {
        "launcher" => options.fetch(:launcher),
        "firmware" => options.fetch(:firmware),
        "boot_policy" => options.fetch(:boot_policy),
        "data_layout" => options.fetch(:data_layout),
    },
}
policy_bytes = JSON.pretty_generate(policy) + "\n"
File.write(File.join(output, "guest-delivery.json"), policy_bytes)

receipt = {
    "time_local" => Time.now.strftime("%Y-%m-%d %I:%M:%S %p %Z"),
    "host_target" => host_target,
    "guest_target" => guest_target,
    "channel" => channel,
    "sequence" => sequence,
    "minimum_eligible_sequence" => minimum,
    "public_key" => public_key,
    "image" => {
        "path" => image_path.delete_prefix("#{output}/"),
        "uri" => asset_uri,
        "bytes" => bytes,
        "sha256" => sha256,
        "virtual_bytes" => info.fetch("virtual-size"),
    },
    "descriptor" => {
        "path" => File.join(channel_root, "descriptor.json").delete_prefix("#{output}/"),
        "immutable_path" => File.join(descriptors, "#{sequence}.json").delete_prefix("#{output}/"),
        "uri" => policy.fetch("descriptor_uri"),
        "payload_sha256" => Digest::SHA256.hexdigest(payload_bytes),
        "envelope_sha256" => Digest::SHA256.hexdigest(envelope),
    },
    "policy_sha256" => Digest::SHA256.hexdigest(policy_bytes),
}
File.write(File.join(output, "receipt.json"), JSON.pretty_generate(receipt) + "\n")
puts JSON.pretty_generate(receipt)
