# Tests for publish-native-desktop-update.rb, through the script itself: an updater archive with a
# .sig beside it in the format `tauri signer sign` writes (base64 of a minisign signature, made here
# with a throwaway Ed25519 key), and the feed read back from disk.
# Usage: ruby desktop/scripts/publish-native-desktop-update.test.rb
require "base64"
require "fileutils"
require "json"
require "open3"
require "openssl"
require "rbconfig"
require "tmpdir"

SCRIPT = File.join(__dir__, "publish-native-desktop-update.rb")
TARGET = "aarch64-apple-darwin"
ORIGIN = "https://127.0.0.1:48443"
ARCHIVE_NAME = "OpenBot-#{TARGET}.app.tar.gz"

def assert(condition, message)
    raise message unless condition
end

def publish(*arguments)
    Open3.capture3(RbConfig.ruby, SCRIPT, *arguments)
end

def expect_success(result, what)
    output, error, status = result
    assert(status.success?, "#{what} failed: #{error}#{output}")
    JSON.parse(output)
end

def expect_refusal(result, pattern, what)
    output, error, status = result
    assert(!status.success?, "#{what} was not refused: #{output}")
    assert(error.match?(pattern), "#{what} was refused for another reason: #{error}")
end

# The .sig `tauri signer sign` writes: base64 of the minisign signature text, prehashed (BLAKE2b-512).
def minisign_sig(key, key_id, data, trusted_comment)
    signature = key.sign(nil, OpenSSL::Digest.new("BLAKE2b512").digest(data))
    global = key.sign(nil, signature + trusted_comment.b)
    text = "untrusted comment: signature from tauri secret key\n" \
        "#{Base64.strict_encode64('ED'.b + key_id + signature)}\n" \
        "trusted comment: #{trusted_comment}\n" \
        "#{Base64.strict_encode64(global)}\n"
    Base64.strict_encode64(text)
end

def write_archive(directory, sig_text)
    FileUtils.mkdir_p(directory)
    archive = File.join(directory, ARCHIVE_NAME)
    File.binwrite(archive, "updater archive bytes\n")
    File.write("#{archive}.sig", sig_text)
    archive
end

# The Tauri updater public key: base64 of minisign's public key text, "Ed", the key id and the key.
def tauri_public_key(key, key_id)
    Base64.strict_encode64("untrusted comment: minisign public key\n" \
        "#{Base64.strict_encode64('Ed'.b + key_id + key.public_to_der.byteslice(-32, 32))}\n")
end

def run_publish(directory, archive, version, public_key: PUBLIC_KEY)
    publish("--host-target", TARGET, "--archive", archive, "--version", version, "--origin", ORIGIN,
        "--notes", "notes", "--output", File.join(directory, "layout"), *(public_key ? ["--public-key", public_key] : []))
end

key = OpenSSL::PKey.generate_key("ED25519")
key_id = OpenSSL::Random.random_bytes(8)
PUBLIC_KEY = tauri_public_key(key, key_id)
data = "updater archive bytes\n"
stamp = "timestamp:1700000000\tfile:OpenBot.app.tar.gz"

Dir.mktmpdir("publish-native-desktop-update-test-") do |directory|
    # A .sig whose text is only "untrusted comment:" lines: "untrusted comment:" contains
    # "trusted comment:", but it is no minisign signature and every Desktop would fail to install it.
    bogus = Base64.strict_encode64("untrusted comment: x\nuntrusted comment: x\n")
    expect_refusal(run_publish(File.join(directory, "bogus"), write_archive(File.join(directory, "bogus"), bogus), "0.4.1"),
        /not a Tauri updater signature/, "A .sig of untrusted comments only")

    # Right shape, but the signature line is not a minisign signature (wrong length).
    short = Base64.strict_encode64("untrusted comment: x\n#{Base64.strict_encode64('ED' + 'a' * 10)}\n" \
        "trusted comment: #{stamp}\n#{Base64.strict_encode64('b' * 64)}\n")
    expect_refusal(run_publish(File.join(directory, "short"), write_archive(File.join(directory, "short"), short), "0.4.1"),
        /not a Tauri updater signature/, "A .sig with a truncated signature line")

    # Not base64 at all.
    expect_refusal(run_publish(File.join(directory, "text"), write_archive(File.join(directory, "text"), "hello"), "0.4.1"),
        /not a Tauri updater signature/, "A .sig that is not base64")

    # A real signature for 0.4.0, published as 0.4.1: Desktop refuses it at install.
    wrong = minisign_sig(key, key_id, data, "#{stamp}\tversion:0.4.0")
    expect_refusal(run_publish(File.join(directory, "wrong"), write_archive(File.join(directory, "wrong"), wrong), "0.4.1"),
        /signed for version 0\.4\.0, not --version 0\.4\.1/, "A signature for another version")

    # A real signature for the right version is published, and the feed carries it as is.
    right = minisign_sig(key, key_id, data, "#{stamp}\tversion:0.4.1")
    receipt = expect_success(run_publish(File.join(directory, "right"), write_archive(File.join(directory, "right"), right), "0.4.1"),
        "A signature for the right version")
    feed = JSON.parse(File.read(File.join(directory, "right", "layout", receipt.fetch("feed").fetch("path"))))
    assert(feed.dig("platforms", "darwin-aarch64", "signature") == right, "The feed does not carry the .sig as is")
    assert(feed.fetch("version") == "0.4.1", "The feed names #{feed.fetch('version')}")

    # A signature that does not verify against the updater public key is refused before any feed
    # is written: another key under the same key id, or the right key over other bytes.
    other = OpenSSL::PKey.generate_key("ED25519")
    foreign = minisign_sig(other, key_id, data, "#{stamp}\tversion:0.4.1")
    expect_refusal(run_publish(File.join(directory, "foreign"), write_archive(File.join(directory, "foreign"), foreign), "0.4.1"),
        /does not verify against the updater public key/, "A signature by another key")
    assert(!File.exist?(File.join(directory, "foreign", "layout")), "A feed was written for a signature by another key")
    changed_dir = File.join(directory, "changed")
    changed = write_archive(changed_dir, right)
    File.binwrite(changed, "other archive bytes\n")
    expect_refusal(run_publish(changed_dir, changed, "0.4.1"),
        /does not verify against the updater public key/, "A signature over other bytes")
    # Without --public-key the committed updater key is the one checked, and a throwaway key's
    # signature does not verify against it.
    expect_refusal(run_publish(File.join(directory, "committed"), write_archive(File.join(directory, "committed"), right), "0.4.1",
        public_key: nil), /does not verify against the updater public key/, "A signature checked against the committed key")

    # A signature with no signed version (timestamp and file only, as `tauri signer sign` writes it)
    # is refused. latest.json is not signed: with no version under the signature, whoever serves the
    # feed could announce any version over an older signed archive, and the native Desktop, built
    # with requireSignedVersion, refuses it at install.
    plain = minisign_sig(key, key_id, data, stamp)
    expect_refusal(run_publish(File.join(directory, "plain"), write_archive(File.join(directory, "plain"), plain), "0.4.1"),
        /carries no signed version/, "A signature without a signed version")
    # Two version fields: which one a reader takes is not ours to guess.
    twice = minisign_sig(key, key_id, data, "#{stamp}\tversion:0.4.1\tversion:0.4.1")
    expect_refusal(run_publish(File.join(directory, "twice"), write_archive(File.join(directory, "twice"), twice), "0.4.1"),
        /more than one signed version/, "A signature with two signed versions")
end

puts "publish-native-desktop-update tests passed"
