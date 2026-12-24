# Tests for check-native-parts-release.rb, through the script itself, against a real HTTPS feed: a
# throwaway CA and 127.0.0.1 certificate, WEBrick serving a feed directory, and a runtime and guest
# published into it by publish-native-part.rb with a throwaway Ed25519 key under a release-shaped
# origin (https://downloads.example.test, sent to the local server with the test-only --connect-to).
# Needs zstd, tar, qemu-img (QEMU_IMG or on PATH) and the webrick gem.
# Usage: ruby desktop/scripts/check-native-parts-release.test.rb
require "base64"
require "digest"
require "fileutils"
require "json"
require "open3"
require "openssl"
require "rbconfig"
require "socket"
require "tmpdir"
require "webrick"
require "webrick/https"

GATE = File.join(__dir__, "check-native-parts-release.rb")
PUBLISHER = File.join(__dir__, "publish-native-part.rb")
# The runtime carries an app built from the release commit itself.
RELEASE_COMMIT = "e" * 40
TARGET = "aarch64-apple-darwin"
ORIGIN = "https://downloads.example.test"
QEMU_IMG = ENV.fetch("QEMU_IMG", "qemu-img")

def assert(condition, message)
    raise message unless condition
end

def run!(*command)
    output, error, status = Open3.capture3(*command)
    raise "#{command.first} failed: #{error}#{output}" unless status.success?
    output
end

def certificate(subject, issuer, public_key, signer, serial, ca)
    cert = OpenSSL::X509::Certificate.new
    cert.version = 2
    cert.serial = serial
    cert.subject = OpenSSL::X509::Name.parse(subject)
    cert.issuer = issuer || cert.subject
    cert.public_key = public_key
    cert.not_before = Time.now - 300
    cert.not_after = Time.now + 3600
    factory = OpenSSL::X509::ExtensionFactory.new
    factory.subject_certificate = cert
    factory.issuer_certificate = cert if ca
    if ca
        cert.add_extension(factory.create_extension("basicConstraints", "CA:TRUE", true))
        cert.add_extension(factory.create_extension("keyUsage", "keyCertSign,cRLSign", true))
    else
        cert.add_extension(factory.create_extension("basicConstraints", "CA:FALSE", true))
        cert.add_extension(factory.create_extension("extendedKeyUsage", "serverAuth", false))
        cert.add_extension(factory.create_extension("subjectAltName", "IP:127.0.0.1", false))
    end
    cert.sign(signer, OpenSSL::Digest.new("SHA256"))
    cert
end

def make_key(path)
    key = OpenSSL::PKey.generate_key("ED25519")
    File.write(path, key.private_to_pem)
    Base64.strict_encode64(key.public_to_der.byteslice(12, 32))
end

# A runtime build's output: runtime.tar.zst with manifest.json at its root, and receipt.json.
def make_runtime(directory)
    tree = File.join(directory, "runtime")
    FileUtils.mkdir_p(File.join(tree, "openbot/app/dist"))
    FileUtils.mkdir_p(File.join(tree, "openbot/artifacts-kit"))
    File.write(File.join(tree, "openbot/label.txt"), "gate\n")
    File.write(File.join(tree, "openbot/app/dist/index.html"), "<p>gate</p>\n")
    File.write(File.join(tree, "openbot/artifacts-kit/kit.json"), "{}\n")
    files = %w[openbot/label.txt openbot/app/dist/index.html openbot/artifacts-kit/kit.json].to_h do |name|
        [name, { "sha256" => Digest::SHA256.file(File.join(tree, name)).hexdigest, "executable" => false }]
    end
    tree_of = ->(path, name) { Digest::SHA256.hexdigest("#{files.fetch(path).fetch('sha256')}  #{name}\n") }
    manifest = JSON.pretty_generate({
        "version" => 1, "target" => TARGET, "provider" => "embedded-postgres", "intelligence_commit" => "b" * 40,
        "app_commit" => RELEASE_COMMIT, "app_dist_tree_sha256" => tree_of.call("openbot/app/dist/index.html", "index.html"),
        "artifacts_kit_tree_sha256" => tree_of.call("openbot/artifacts-kit/kit.json", "kit.json"),
        "files" => files.sort.to_h,
    }) + "\n"
    File.write(File.join(tree, "manifest.json"), manifest)
    run!("tar", "-c", "-f", File.join(directory, "runtime.tar"), "-C", tree, "manifest.json", "openbot")
    run!("zstd", "-q", "-o", File.join(directory, "runtime.tar.zst"), File.join(directory, "runtime.tar"))
    archive = File.join(directory, "runtime.tar.zst")
    File.write(File.join(directory, "receipt.json"), JSON.generate({
        "target" => TARGET, "provider" => "embedded-postgres", "manifest_sha256" => Digest::SHA256.hexdigest(manifest),
        "format" => "tar.zst", "sha256" => Digest::SHA256.file(archive).hexdigest, "byte_length" => File.size(archive),
        "provides" => { "firmware" => "a" * 64, "boot_policy" => "stock-qemu-egress-v1" },
    }))
    File.join(directory, "receipt.json")
end

def policy(overrides = {})
    {
        "kind" => "openbot-native-parts-policy", "version" => 1, "provider" => "embedded-postgres",
        "host_target" => TARGET, "channel" => "stable", "keys" => [], "origins" => [ORIGIN],
        "descriptors" => {
            "runtime" => "#{ORIGIN}/native/runtime/#{TARGET}/stable/descriptor.json",
            "guest" => "#{ORIGIN}/native/guest/#{TARGET}/stable/descriptor.json",
        },
        "capabilities" => { "launcher" => 1, "database_layout" => "pg18-v1", "guest_data_layout" => "split-data-v1" },
        "minimum_runtime_sequence" => 1, "minimum_guest_sequence" => 1,
    }.merge(overrides)
end

def for_channel(channel, overrides = {})
    policy({ "channel" => channel, "descriptors" => {
        "runtime" => "#{ORIGIN}/native/runtime/#{TARGET}/#{channel}/descriptor.json",
        "guest" => "#{ORIGIN}/native/guest/#{TARGET}/#{channel}/descriptor.json",
    } }.merge(overrides))
end

Dir.mktmpdir("check-native-parts-release-test-") do |work|
    ca_key = OpenSSL::PKey::EC.generate("prime256v1")
    ca = certificate("/CN=release gate test CA", nil, ca_key, ca_key, 1, true)
    server_key = OpenSSL::PKey::EC.generate("prime256v1")
    server_cert = certificate("/CN=127.0.0.1", ca.subject, server_key, ca_key, 2, false)
    ca_file = File.join(work, "ca.pem")
    File.write(ca_file, ca.to_pem)

    feed = FileUtils.mkdir_p(File.join(work, "feed")).first
    key = File.join(work, "parts.pem")
    public_key = make_key(key)
    other_public_key = make_key(File.join(work, "other.pem"))
    receipt = make_runtime(FileUtils.mkdir_p(File.join(work, "runtime-out")).first)
    image = File.join(work, "guest.qcow2")
    run!(QEMU_IMG, "create", "-q", "-f", "qcow2", image, "1M")
    common = ->(channel) { ["--channel", channel, "--sequence", "1", "--minimum-eligible-sequence", "1",
        "--origin", ORIGIN, "--launcher", "1", "--key", key, "--root", feed] }
    # stable: a runtime, then a guest made for it. mismatch: a guest whose firmware is not the runtime's.
    %w[stable mismatch].each do |channel|
        run!(RbConfig.ruby, PUBLISHER, "--part", "runtime", "--receipt", receipt, "--database-layout", "pg18-v1",
            "--release-commit", RELEASE_COMMIT, *common.call(channel))
    end
    run!(RbConfig.ruby, PUBLISHER, "--part", "guest", "--image", image, "--host-target", TARGET, "--qemu-img", QEMU_IMG,
        "--runtime-receipt", receipt, "--data-layout", "split-data-v1", *common.call("stable"))
    run!(RbConfig.ruby, PUBLISHER, "--part", "guest", "--image", image, "--host-target", TARGET, "--qemu-img", QEMU_IMG,
        "--firmware", "c" * 64, "--boot-policy", "stock-qemu-egress-v1", "--data-layout", "split-data-v1",
        *common.call("mismatch"))

    port = TCPServer.open("127.0.0.1", 0) { |probe| probe.addr[1] }
    server = WEBrick::HTTPServer.new(BindAddress: "127.0.0.1", Port: port, SSLEnable: true,
        SSLCertificate: server_cert, SSLPrivateKey: server_key, DocumentRoot: feed,
        Logger: WEBrick::Log.new(File::NULL), AccessLog: [])
    thread = Thread.new { server.start }
    begin
        local = ["--connect-to", "#{ORIGIN}=https://127.0.0.1:#{port}", "--ca-file", ca_file]
        gate = lambda do |document, *extra, env: {}|
            path = File.join(work, "policy-#{Digest::SHA256.hexdigest(JSON.generate(document))[0, 12]}.json")
            File.write(path, document.is_a?(String) ? document : JSON.pretty_generate(document))
            output, error, status = Open3.capture3({ "CI" => nil }.merge(env), RbConfig.ruby, GATE, "--policy", path, *extra)
            [output + error, status.success?]
        end
        refused = lambda do |(text, ok), pattern, what|
            assert(!ok, "#{what} passed the gate:\n#{text}")
            assert(text.match?(pattern), "#{what} was refused for another reason:\n#{text}")
        end
        keyed = ->(overrides = {}) { policy({ "keys" => [public_key] }.merge(overrides)) }

        # A release-shaped policy whose channel serves both parts, signed by its key: passes.
        text, ok = gate.call(keyed.call, *local)
        assert(ok, "The release-shaped policy was refused:\n#{text}")
        assert(text.include?("runtime: asset") && text.include?("guest: asset"), "Not every asset was checked:\n#{text}")

        # A proof policy: refused for each proof mark, with nothing downloaded.
        proof = keyed.call("channel" => "proof", "origins" => ["https://127.0.0.1:48444"],
            "descriptors" => { "runtime" => "https://127.0.0.1:48444/native/runtime/#{TARGET}/proof/descriptor.json",
                               "guest" => "https://127.0.0.1:48444/native/guest/#{TARGET}/proof/descriptor.json" },
            "proof_root_ca" => ca.to_pem)
        text, ok = gate.call(proof, *local)
        refused.call([text, ok], /proof_root_ca/, "A proof policy")
        assert(text.include?("channel is \"proof\"") && text.include?("is loopback") && text.include?("nothing was downloaded"),
            "The proof policy was not refused for every proof mark:\n#{text}")
        refused.call(gate.call(keyed.call("proof_root_ca" => ca.to_pem), *local), /proof_root_ca/, "proof_root_ca alone")
        refused.call(gate.call(for_channel("proof", "keys" => [public_key]), *local), /channel is "proof"/, "The proof channel")
        { "https://localhost:8443" => /is loopback/, "https://10.0.0.5" => /private/, "https://203.0.113.9" => /IP address/,
          "http://downloads.example.test" => /not an exact HTTPS origin/ }.each do |origin, pattern|
            refused.call(gate.call(keyed.call("origins" => [origin]), *local), pattern, "The origin #{origin}")
        end

        # A CI policy, or no keys: nothing could verify.
        refused.call(gate.call(keyed.call("ci_no_keys" => true, "keys" => []), *local), /ci_no_keys/, "A CI policy")
        refused.call(gate.call(policy, *local), /no signing keys/, "A policy with no keys")
        refused.call(gate.call(keyed.call("extra" => 1), *local), /unknown field "extra"/, "An unknown field")
        refused.call(gate.call('{"kind":"openbot-native-parts-policy","kind":"x"}', *local), /duplicate key/, "A repeated key")

        # A channel with no descriptor: a Desktop with it would find nothing to download.
        refused.call(gate.call(for_channel("beta", "keys" => [public_key]), *local), /HTTP 404: no descriptor is published on beta/,
            "A channel with nothing published")
        # Signed by a key the policy does not list.
        refused.call(gate.call(keyed.call("keys" => [other_public_key]), *local), /no key in the policy signed it/,
            "A policy with another key")
        # Compatibility: another database layout, a newer launcher the descriptors do not need is fine,
        # a higher policy minimum, and a guest that does not match the runtime.
        refused.call(gate.call(keyed.call("capabilities" => { "launcher" => 1, "database_layout" => "pg17-v1",
            "guest_data_layout" => "split-data-v1" }), *local), /database layout pg18-v1 is not this Desktop's pg17-v1/,
            "Another database layout")
        refused.call(gate.call(keyed.call("minimum_runtime_sequence" => 2), *local), /below the policy's minimum 2/,
            "A runtime below the minimum")
        refused.call(gate.call(for_channel("mismatch", "keys" => [public_key]), *local), /guest: it needs firmware c{64}/,
            "A guest that does not match the runtime")

        # The test-only flags are refused under CI, so a workflow step can never use them.
        refused.call(gate.call(keyed.call, *local, env: { "CI" => "true" }), /refused when CI is set/, "--connect-to under CI")
        # Without the test-only CA, the local feed's certificate is not trusted.
        text, ok = gate.call(keyed.call, "--connect-to", "#{ORIGIN}=https://127.0.0.1:#{port}")
        refused.call([text, ok], /could not be fetched \(OpenSSL::SSL::SSLError/, "A feed whose certificate is not trusted")
    ensure
        server.shutdown
        thread.join
    end
end

puts "check-native-parts-release tests passed"
