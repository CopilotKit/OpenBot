# Regenerates the native guest delivery test fixtures that the Rust tests in
# src/native_guest_delivery_tests.rs verify: the signed layout of native_guest_delivery.rs's own
# format (`openbot-native-guest` descriptors under a packaged `openbot-native-guest-policy`), as its
# publisher, publish-native-guest.rb, wrote it. That publisher is gone: native parts are published
# by desktop/scripts/publish-native-part.rb, in another format, which these tests do not read. So
# this script writes the same files itself, byte for byte what the publisher wrote for these inputs
# (only receipt.json's time_local changes), from a real QCOW2 that qemu-img makes.
#
#   ruby desktop/src-tauri/test-fixtures/native-guest/regenerate.rb [/path/to/qemu-img]
#
# The signing key is TEST-ONLY. Its 32-byte Ed25519 seed is the SHA-256 of a public sentence
# (TEST_ONLY_SEED_TEXT, repeated in the Rust tests), so anyone can derive it and no shipping
# Desktop trusts it. No private key file is committed.
#
# Writes, next to this script:
#   guest-delivery.json  the packaged policy
#   descriptor.json      the channel's signed descriptor
#   receipt.json         the receipt: what was signed, with digests
#   small-order-r.json   the same payload under a signature whose R is the identity point: it
#                        passes cofactorless Ed25519 verification but not strict verification.
require "base64"
require "digest"
require "json"
require "open3"
require "openssl"
require "tmpdir"

TEST_ONLY_SEED_TEXT = "openbot native guest delivery TEST-ONLY signing key; no shipping Desktop trusts it"
PKCS8_ED25519_PREFIX = ["302e020100300506032b657004220420"].pack("H*")
# The order of the Ed25519 base point.
GROUP_ORDER = 2**252 + 27742317777372353535851937790883648493

HOST_TARGET = "aarch64-apple-darwin"
GUEST_TARGET = "aarch64-unknown-linux-gnu"
CHANNEL = "stable"
SEQUENCE = 11
MINIMUM_ELIGIBLE_SEQUENCE = 10
ORIGIN = "https://downloads.example.test"
CAPABILITIES = { "launcher" => 1, "firmware" => "uefi-v1", "boot_policy" => "boot-v1", "data_layout" => "data-v1" }.freeze

here = __dir__
qemu_img = ARGV.fetch(0, "/opt/homebrew/bin/qemu-img")

def run(*command)
    output, error, status = Open3.capture3(*command)
    abort "#{command.first} failed (#{status.exitstatus}): #{error.strip}" unless status.success?
    output
end

def little_endian(bytes)
    bytes.bytes.each_with_index.sum { |byte, index| byte << (8 * index) }
end

seed = Digest::SHA256.digest(TEST_ONLY_SEED_TEXT)
key = OpenSSL::PKey.read(PKCS8_ED25519_PREFIX + seed)
public_key = Base64.strict_encode64(key.public_to_der.byteslice(12, 32))
Dir.mktmpdir("native-guest-fixtures") do |work|
    # A real, standalone QCOW2: the descriptor names its length and SHA-256.
    image = File.join(work, "guest.qcow2")
    run(qemu_img, "create", "-q", "-f", "qcow2", image, "4M")
    virtual_bytes = JSON.parse(run(qemu_img, "info", "--output=json", "-f", "qcow2", image)).fetch("virtual-size")
    bytes = File.size(image)
    sha256 = Digest::SHA256.file(image).hexdigest
    image_path = "guests/#{HOST_TARGET}/images/#{sha256}.qcow2"
    descriptor_path = "guests/#{HOST_TARGET}/#{CHANNEL}/descriptor.json"
    asset_uri = "#{ORIGIN}/#{image_path}"

    payload = JSON.generate({
        "kind" => "openbot-native-guest", "version" => 1,
        "sequence" => SEQUENCE, "minimum_eligible_sequence" => MINIMUM_ELIGIBLE_SEQUENCE,
        "channel" => CHANNEL, "host_target" => HOST_TARGET, "guest_target" => GUEST_TARGET,
        "compatibility" => {
            "minimum_launcher" => CAPABILITIES.fetch("launcher"), "firmware" => CAPABILITIES.fetch("firmware"),
            "boot_policy" => CAPABILITIES.fetch("boot_policy"), "data_layout" => CAPABILITIES.fetch("data_layout"),
        },
        "asset" => { "byte_length" => bytes, "sha256" => sha256, "uri" => asset_uri },
    })
    envelope = JSON.generate({
        "payload" => Base64.strict_encode64(payload),
        "signature" => Base64.strict_encode64(key.sign(nil, payload)),
    }) + "\n"
    policy = JSON.pretty_generate({
        "kind" => "openbot-native-guest-policy", "version" => 1, "keys" => [public_key], "origins" => [ORIGIN],
        "descriptor_uri" => "#{ORIGIN}/#{descriptor_path}", "channel" => CHANNEL,
        "host_target" => HOST_TARGET, "guest_target" => GUEST_TARGET, "capabilities" => CAPABILITIES,
    }) + "\n"
    receipt = JSON.pretty_generate({
        "time_local" => Time.now.strftime("%Y-%m-%d %I:%M:%S %p %Z"),
        "host_target" => HOST_TARGET, "guest_target" => GUEST_TARGET, "channel" => CHANNEL,
        "sequence" => SEQUENCE, "minimum_eligible_sequence" => MINIMUM_ELIGIBLE_SEQUENCE, "public_key" => public_key,
        "image" => { "path" => image_path, "uri" => asset_uri, "bytes" => bytes, "sha256" => sha256,
                     "virtual_bytes" => virtual_bytes },
        "descriptor" => {
            "path" => descriptor_path, "immutable_path" => "guests/#{HOST_TARGET}/#{CHANNEL}/descriptors/#{SEQUENCE}.json",
            "uri" => "#{ORIGIN}/#{descriptor_path}", "payload_sha256" => Digest::SHA256.hexdigest(payload),
            "envelope_sha256" => Digest::SHA256.hexdigest(envelope),
        },
        "policy_sha256" => Digest::SHA256.hexdigest(policy),
    }) + "\n"
    File.write(File.join(here, "descriptor.json"), envelope)
    File.write(File.join(here, "guest-delivery.json"), policy)
    File.write(File.join(here, "receipt.json"), receipt)
end

# R = the identity point (order 1), s = k * a mod L with k = SHA-512(R || A || M) and a the
# clamped secret scalar, so [s]B - [k]A = identity = R.
envelope = JSON.parse(File.read(File.join(here, "descriptor.json")))
payload = Base64.strict_decode64(envelope.fetch("payload"))
public_key = Base64.strict_decode64(JSON.parse(File.read(File.join(here, "guest-delivery.json"))).fetch("keys").fetch(0))
expanded = Digest::SHA512.digest(seed).byteslice(0, 32).bytes
expanded[0] &= 248
expanded[31] &= 127
expanded[31] |= 64
secret = little_endian(expanded.pack("C*"))
identity = ([1] + [0] * 31).pack("C*")
challenge = little_endian(Digest::SHA512.digest(identity + public_key + payload)) % GROUP_ORDER
scalar = (challenge * secret) % GROUP_ORDER
signature = identity + (0...32).map { |index| (scalar >> (8 * index)) & 0xff }.pack("C*")
File.write(File.join(here, "small-order-r.json"), JSON.generate({
    "payload" => envelope.fetch("payload"),
    "signature" => Base64.strict_encode64(signature),
}) + "\n")
puts "regenerated fixtures in #{here}"
