# Regenerates the native guest delivery test fixtures from a real run of the publisher,
# desktop/scripts/publish-native-guest.rb, so the Rust tests in
# src/native_guest_delivery_tests.rs verify what the publisher actually emits.
#
#   ruby desktop/src-tauri/test-fixtures/native-guest/regenerate.rb [/path/to/qemu-img]
#
# The signing key is TEST-ONLY. Its 32-byte Ed25519 seed is the SHA-256 of a public sentence
# (TEST_ONLY_SEED_TEXT, repeated in the Rust tests), so anyone can derive it and no shipping
# Desktop trusts it. No private key file is committed.
#
# Writes, next to this script:
#   guest-delivery.json  the packaged policy the publisher wrote
#   descriptor.json      the channel's signed descriptor the publisher wrote
#   receipt.json         the publisher's receipt
#   small-order-r.json   the same payload under a signature whose R is the identity point: it
#                        passes cofactorless Ed25519 verification but not strict verification.
require "base64"
require "digest"
require "fileutils"
require "json"
require "open3"
require "tmpdir"

TEST_ONLY_SEED_TEXT = "openbot native guest delivery TEST-ONLY signing key; no shipping Desktop trusts it"
PKCS8_ED25519_PREFIX = ["302e020100300506032b657004220420"].pack("H*")
# The order of the Ed25519 base point.
GROUP_ORDER = 2**252 + 27742317777372353535851937790883648493

here = __dir__
publisher = File.expand_path("../../../scripts/publish-native-guest.rb", here)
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
Dir.mktmpdir("native-guest-fixtures") do |work|
    key = File.join(work, "test-only-signing-key.pem")
    File.write(key, "-----BEGIN PRIVATE KEY-----\n#{Base64.strict_encode64(PKCS8_ED25519_PREFIX + seed)}\n-----END PRIVATE KEY-----\n")
    File.chmod(0o600, key)
    image = File.join(work, "guest.qcow2")
    run(qemu_img, "create", "-q", "-f", "qcow2", image, "4M")
    output = File.join(work, "out")
    run(RbConfig.ruby, publisher,
        "--image", image, "--host-target", "aarch64-apple-darwin", "--channel", "stable",
        "--sequence", "11", "--minimum-eligible-sequence", "10",
        "--origin", "https://downloads.example.test", "--qemu-img", qemu_img,
        "--launcher", "1", "--firmware", "uefi-v1", "--boot-policy", "boot-v1", "--data-layout", "data-v1",
        "--signing-key", key, "--first-on-channel", "--output", output)
    FileUtils.cp(File.join(output, "guest-delivery.json"), here)
    FileUtils.cp(File.join(output, "receipt.json"), here)
    FileUtils.cp(File.join(output, "guests/aarch64-apple-darwin/stable/descriptor.json"), here)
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
