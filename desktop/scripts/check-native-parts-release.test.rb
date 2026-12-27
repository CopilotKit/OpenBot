# Tests for check-native-parts-release.rb, through the script itself, against a real HTTPS feed: a
# throwaway CA and 127.0.0.1 certificate, WEBrick serving a feed directory, and a runtime and guest
# published into it by publish-native-part.rb with a throwaway Ed25519 key under the release origin
# (https://downloads.copilotkit.ai, sent to a local server with the test-only --connect-to). Each
# feed is its own server: the release's stable channel, one whose guest does not match its runtime,
# one whose descriptors raise the floor, an empty one, and one on a foreign bucket's host.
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
# The committed stable policies, and the origin they name: the only one a release is served from.
SRC_TAURI = File.expand_path("../src-tauri", __dir__)
MAC_STABLE = File.join(SRC_TAURI, "native-parts-policy.stable.json")
WINDOWS_STABLE = File.join(SRC_TAURI, "native-parts-policy.windows.stable.json")
ORIGIN = "https://downloads.copilotkit.ai"
# The native parts public key the stable policies commit (raw Ed25519, base64).
RELEASE_PUBLIC_KEY = "Hu6C42xW2wbR8vfMdi0UEj94aP8MnCa4aUP9PCm9aJA="
# A bucket's own host name, in another account: a public host name, but not the release's.
FOREIGN = "https://openbot-parts.s3.amazonaws.com"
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

# A runtime build's output: runtime.tar.zst with manifest.json at its root, and receipt.json. It
# carries what every shipping runtime must: the Recorder's profile, the guest policy and its carrier.
def make_runtime(directory)
    tree = File.join(directory, "runtime")
    files = {
        "openbot/label.txt" => ["gate\n", false],
        "openbot/app/dist/index.html" => ["<p>gate</p>\n", false],
        "openbot/artifacts-kit/kit.json" => ["{}\n", false],
        "computer-vm/recorder-runtime" => ["recorder-vnext-trajectory-v1\n", false],
        "computer-vm/guest-policy-runtime" => ["stock-qemu-egress-v1\n", false],
        "computer-vm/bin/qemu-egress" => ["fixture carrier\n", true],
    }
    records = files.to_h do |name, (bytes, executable)|
        FileUtils.mkdir_p(File.dirname(File.join(tree, name)))
        File.write(File.join(tree, name), bytes)
        [name, { "sha256" => Digest::SHA256.file(File.join(tree, name)).hexdigest, "executable" => executable }]
    end
    tree_of = ->(path, name) { Digest::SHA256.hexdigest("#{records.fetch(path).fetch('sha256')}  #{name}\n") }
    manifest = JSON.pretty_generate({
        "version" => 1, "target" => TARGET, "provider" => "embedded-postgres", "intelligence_commit" => "b" * 40,
        "app_commit" => RELEASE_COMMIT, "app_dist_tree_sha256" => tree_of.call("openbot/app/dist/index.html", "index.html"),
        "artifacts_kit_tree_sha256" => tree_of.call("openbot/artifacts-kit/kit.json", "kit.json"),
        "files" => records.sort.to_h,
    }) + "\n"
    File.write(File.join(tree, "manifest.json"), manifest)
    run!("tar", "-c", "-f", File.join(directory, "runtime.tar"), "-C", tree, "manifest.json", "computer-vm", "openbot")
    run!("zstd", "-q", "-o", File.join(directory, "runtime.tar.zst"), File.join(directory, "runtime.tar"))
    archive = File.join(directory, "runtime.tar.zst")
    File.write(File.join(directory, "receipt.json"), JSON.generate({
        "target" => TARGET, "provider" => "embedded-postgres", "manifest_sha256" => Digest::SHA256.hexdigest(manifest),
        "format" => "tar.zst", "sha256" => Digest::SHA256.file(archive).hexdigest, "byte_length" => File.size(archive),
        "provides" => { "firmware" => "a" * 64, "boot_policy" => "stock-qemu-egress-v1" },
    }))
    File.join(directory, "receipt.json")
end

def policy(overrides = {}, origin: ORIGIN)
    {
        "kind" => "openbot-native-parts-policy", "version" => 1, "provider" => "embedded-postgres",
        "host_target" => TARGET, "channel" => "stable", "keys" => [], "origins" => [origin],
        "descriptors" => {
            "runtime" => "#{origin}/native/runtime/#{TARGET}/stable/descriptor.json",
            "guest" => "#{origin}/native/guest/#{TARGET}/stable/descriptor.json",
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

    key = File.join(work, "parts.pem")
    public_key = make_key(key)
    other_public_key = make_key(File.join(work, "other.pem"))
    receipt = make_runtime(FileUtils.mkdir_p(File.join(work, "runtime-out")).first)
    image = File.join(work, "guest.qcow2")
    run!(QEMU_IMG, "create", "-q", "-f", "qcow2", image, "1M")
    # A feed with the stable channel's runtime and a guest, each at `sequence` with floor `floor`.
    # guest: [] gives a guest made for the runtime; firmware: a guest whose firmware is not its.
    publish_feed = lambda do |name, origin: ORIGIN, sequence: 1, floor: 1, firmware: nil|
        root = FileUtils.mkdir_p(File.join(work, name)).first
        common = ["--channel", "stable", "--sequence", sequence.to_s, "--minimum-eligible-sequence", floor.to_s,
            "--origin", origin, "--launcher", "1", "--key", key, "--root", root]
        run!(RbConfig.ruby, PUBLISHER, "--part", "runtime", "--receipt", receipt, "--database-layout", "pg18-v1",
            "--release-commit", RELEASE_COMMIT, *common)
        made_for = firmware ? ["--firmware", firmware, "--boot-policy", "stock-qemu-egress-v1"] :
            ["--runtime-receipt", receipt]
        run!(RbConfig.ruby, PUBLISHER, "--part", "guest", "--image", image, "--host-target", TARGET, "--qemu-img",
            QEMU_IMG, *made_for, "--data-layout", "split-data-v1", *common)
        root
    end
    feed = publish_feed.call("feed")
    mismatch_feed = publish_feed.call("mismatch-feed", firmware: "c" * 64)
    floor_feed = publish_feed.call("floor-feed", sequence: 2, floor: 2)
    foreign_feed = publish_feed.call("foreign-feed", origin: FOREIGN)
    empty_feed = FileUtils.mkdir_p(File.join(work, "empty-feed")).first
    # The feed with each descriptor's signature changed: its floor can no longer be trusted.
    tampered_feed = File.join(work, "tampered-feed")
    FileUtils.cp_r(feed, tampered_feed)
    Dir.glob(File.join(tampered_feed, "native/*/#{TARGET}/stable/descriptor.json")).each do |path|
        document = JSON.parse(File.read(path))
        signature = Base64.strict_decode64(document.fetch("signature"))
        document["signature"] = Base64.strict_encode64(signature.bytes.tap { |bytes| bytes[0] ^= 1 }.pack("C*"))
        File.delete(path)
        File.write(path, JSON.generate(document))
    end

    serve = lambda do |root|
        port = TCPServer.open("127.0.0.1", 0) { |probe| probe.addr[1] }
        server = WEBrick::HTTPServer.new(BindAddress: "127.0.0.1", Port: port, SSLEnable: true,
            SSLCertificate: server_cert, SSLPrivateKey: server_key, DocumentRoot: root,
            Logger: WEBrick::Log.new(File::NULL), AccessLog: [])
        [port, server, Thread.new { server.start }]
    end
    served = { feed => ORIGIN, mismatch_feed => ORIGIN, floor_feed => ORIGIN, empty_feed => ORIGIN,
               foreign_feed => FOREIGN, tampered_feed => ORIGIN }.map { |root, origin| [root, origin, *serve.call(root)] }
    # A release origin that answers 503 to everything, and one that takes the connection and never
    # answers: the floor cannot be read, so the gate must stop, never pass.
    failing = serve.call(empty_feed)
    failing[1].mount_proc("/") { |_, response| response.status = 503; response.body = "unavailable" }
    hanging = TCPServer.new("127.0.0.1", 0)
    held = []
    hanging_thread = Thread.new { loop { held << hanging.accept } rescue nil }
    port = served.first[2]
    to = ->(root) do
        _, origin, at = served.find { |entry| entry.first == root }
        ["--connect-to", "#{origin}=https://127.0.0.1:#{at}", "--ca-file", ca_file]
    end
    begin
        local = to.call(feed)
        committed = FileUtils.mkdir_p(File.join(work, "committed")).first
        # Each policy is run as the committed stable policy of its target unless `committed:` says
        # otherwise (the bytes to commit, or nil for none), and against the release key unless `key:`
        # names another.
        # The guest pins and the recipe: by default, the test feed's guest pinned as built from v1.3.3,
        # the Computer the recipe names. `pins: nil` reads the repository's own files.
        image_sha256 = Digest::SHA256.file(image).hexdigest
        write_pins = lambda do |sha256: image_sha256, computer: "v1.3.3", recipe: "v1.3.3"|
            pins = File.join(work, "pins-#{Digest::SHA256.hexdigest([sha256, computer, recipe].join)[0, 12]}")
            FileUtils.mkdir_p(pins)
            File.write(File.join(pins, "pinned.json"),
                JSON.generate({ "arm64" => { "sha256" => sha256, "stockComputerRelease" => computer } }))
            File.write(File.join(pins, "recipe.json"), JSON.generate({ "stockComputer" => { "release" => recipe } }))
            ["--guest-pins", File.join(pins, "pinned.json"), "--guest-recipe", File.join(pins, "recipe.json")]
        end
        release_pins = write_pins.call
        gate = lambda do |document, *extra, env: {}, key: public_key, as_committed: :same, pins: release_pins|
            extra = (pins || []) + extra
            bytes = document.is_a?(String) ? document : JSON.pretty_generate(document)
            path = File.join(work, "policy-#{Digest::SHA256.hexdigest(bytes)[0, 12]}.json")
            File.write(path, bytes)
            FileUtils.rm_f(Dir.glob(File.join(committed, "*")))
            stable = as_committed == :same ? bytes : as_committed
            if stable
                %w[native-parts-policy.stable.json native-parts-policy.windows.stable.json].each do |name|
                    File.write(File.join(committed, name), stable)
                end
            end
            # A gate that doesn't finish in 60 s is stopped, and counts as refused for that reason.
            said = "#{path}.said"
            pid = Process.spawn({ "CI" => nil }.merge(env), RbConfig.ruby, GATE, "--policy", path,
                "--expect-public-key", key, "--committed-dir", committed, *extra, out: said, err: [:child, :out])
            deadline = Time.now + 60
            status = nil
            until (status = Process.wait2(pid, Process::WNOHANG)&.last)
                if Time.now > deadline
                    Process.kill("KILL", pid)
                    Process.wait(pid)
                    return ["the gate was still running after 60 s, and was stopped\n#{File.read(said)}", false]
                end
                sleep 0.05
            end
            [File.read(said), status.success?]
        end
        refused = lambda do |(text, ok), pattern, what|
            assert(!ok, "#{what} passed the gate:\n#{text}")
            assert(text.match?(pattern), "#{what} was refused for another reason:\n#{text}")
        end
        keyed = ->(overrides = {}) { policy({ "keys" => [public_key] }.merge(overrides)) }

        # A release ships the guest pinned on its branch, built from the Computer its recipe names.
        # With the repository's own pins, the test feed's guest is not one pinned.json pins: refused.
        refused.call(gate.call(keyed.call, *local, pins: nil), /guest: the channel's guest [0-9a-f]{64} is not the one pinned\.json pins/,
            "A guest the repository does not pin")
        refused.call(gate.call(keyed.call, *local, pins: write_pins.call(computer: "v1.3.2")),
            /guest: its Computer is "v1\.3\.2", recipe\.json names v1\.3\.3/, "A guest built from another Computer than the recipe's")
        refused.call(gate.call(keyed.call, *local, pins: write_pins.call(sha256: "d" * 64)),
            /guest: the channel's guest [0-9a-f]{64} is not the one pinned\.json pins/, "A guest pinned.json does not pin")
        refused.call(gate.call(keyed.call, *local, pins: write_pins.call(computer: "main", recipe: "main")),
            /recipe\.json names the Computer "main", not a vX\.Y\.Z release/, "A recipe that names main")
        refused.call(gate.call(keyed.call, *local, env: { "CI" => "true" }, pins: write_pins.call),
            /refused when CI is set/, "--guest-pins under CI")
        # An earlier release's Computer, pinned and named by the recipe, passes: release vN's own
        # GitHub release is published only after its signed Desktop.
        text, ok = gate.call(keyed.call, *local, pins: write_pins.call(computer: "v1.3.2", recipe: "v1.3.2"))
        assert(ok && text.include?("guest: #{image_sha256} is pinned.json's, built from Computer v1.3.2"),
            "The pinned guest of an earlier release was refused:\n#{text}")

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
          "http://downloads.copilotkit.ai" => /not an exact HTTPS origin/ }.each do |origin, pattern|
            refused.call(gate.call(keyed.call("origins" => [origin]), *local), pattern, "The origin #{origin}")
        end
        # A foreign bucket's host: a public host name, serving a feed signed by the release key, whose
        # descriptors and assets are all on it. Only the release origin serves a release.
        foreign = policy({ "keys" => [public_key] }, origin: FOREIGN)
        refused.call(gate.call(foreign, *to.call(foreign_feed)), /not the release origin https:\/\/downloads\.copilotkit\.ai/,
            "A policy whose origin is a foreign bucket")
        refused.call(gate.call(keyed.call("origins" => [ORIGIN, FOREIGN]), *local), /#{Regexp.escape(FOREIGN)} is not the release origin/,
            "A policy with a foreign bucket beside the release origin")

        # A CI policy, or no keys: nothing could verify.
        refused.call(gate.call(keyed.call("ci_no_keys" => true, "keys" => []), *local), /ci_no_keys/, "A CI policy")
        refused.call(gate.call(policy, *local), /no signing keys/, "A policy with no keys")
        refused.call(gate.call(keyed.call("extra" => 1), *local), /unknown field "extra"/, "An unknown field")
        refused.call(gate.call('{"kind":"openbot-native-parts-policy","kind":"x"}', *local), /duplicate key/, "A repeated key")
        # Ruby's JSON.parse takes /* */ comments; Desktop's serde reader doesn't. One with a lone quote
        # in it could keep a repeated key out of the key check, or stop that check from finishing.
        refused.call(gate.call('{"kind":"openbot-native-parts-policy" /* " */,"kind":"x"}', *local), /not plain JSON/,
            "A comment with a lone quote")

        # A release is on stable: any other channel is refused before anything is downloaded.
        text, ok = gate.call(for_channel("beta", "keys" => [public_key]), *local)
        refused.call([text, ok], /a release is on channel stable, not "beta"/, "A release on another channel")
        assert(text.include?("nothing was downloaded"), "The beta policy was downloaded for:\n#{text}")
        # A stable channel with no descriptor: a Desktop with it would find nothing to download.
        refused.call(gate.call(keyed.call, *to.call(empty_feed)), /HTTP 404: no descriptor is published on stable/,
            "A channel with nothing published")
        # Signed by a key the policy does not list.
        refused.call(gate.call(keyed.call("keys" => [other_public_key]), *local, key: other_public_key),
            /no key in the policy signed it/, "A policy with another key")
        # Compatibility: another database layout, a newer launcher the descriptors do not need is fine,
        # a higher policy minimum, and a guest that does not match the runtime.
        refused.call(gate.call(keyed.call("capabilities" => { "launcher" => 1, "database_layout" => "pg17-v1",
            "guest_data_layout" => "split-data-v1" }), *local), /database layout pg18-v1 is not this Desktop's pg17-v1/,
            "Another database layout")
        refused.call(gate.call(keyed.call("minimum_runtime_sequence" => 2), *local), /below the policy's minimum 2/,
            "A runtime below the minimum")
        refused.call(gate.call(keyed.call, *to.call(mismatch_feed)), /guest: it needs firmware c{64}/,
            "A guest that does not match the runtime")
        # The published floor. A new install has no floor of its own: it takes anything at or above the
        # policy's minimum. A minimum below the floor the channel's descriptors name would let a new
        # install take an older part the channel has retired, so it is refused, part by part.
        text, ok = gate.call(keyed.call, *to.call(floor_feed))
        refused.call([text, ok], /runtime: the policy's minimum_runtime_sequence 1 is below the published floor 2/,
            "A policy minimum below the published floor")
        assert(text.include?("guest: the policy's minimum_guest_sequence 1 is below the published floor 2"),
            "The guest's floor was not checked:\n#{text}")
        text, ok = gate.call(keyed.call("minimum_runtime_sequence" => 2, "minimum_guest_sequence" => 2), *to.call(floor_feed))
        assert(ok, "A policy minimum at the published floor was refused:\n#{text}")
        # The floor fails closed. When it cannot be read and trusted, the gate stops: a 5xx, a
        # connection that never answers, a signature that does not verify. A 404 is never read as
        # "nothing published yet, so no floor": it stops the gate too (above), for every part, so a
        # missing descriptor cannot reset the floor. The gate has no first-publish exception.
        at = ->(port) { ["--connect-to", "#{ORIGIN}=https://127.0.0.1:#{port}", "--ca-file", ca_file] }
        text, ok = gate.call(keyed.call, *at.call(failing[0]))
        refused.call([text, ok], /runtime: .* answered HTTP 503/, "A release origin answering 503")
        assert(text.include?("guest: ") && text.include?("answered HTTP 503"), "The guest's 503 was not a failure:\n#{text}")
        text, ok = gate.call(keyed.call, *at.call(hanging.addr[1]))
        refused.call([text, ok], /runtime: .* could not be fetched \(Net::(Open|Read)Timeout/, "A release origin that never answers")
        text, ok = gate.call(keyed.call, *to.call(tampered_feed))
        refused.call([text, ok], /runtime: the descriptor at .* is refused/, "A descriptor whose signature does not verify")
        assert(text.include?("guest: the descriptor at"), "The guest's bad signature was not a failure:\n#{text}")
        assert(!text.include?("floor"), "A floor was read from a descriptor that does not verify:\n#{text}")

        # The test-only flags are refused under CI, so a workflow step can never use them.
        refused.call(gate.call(keyed.call, *local, env: { "CI" => "true" }), /refused when CI is set/, "--connect-to under CI")
        # Without the test-only CA, the local feed's certificate is not trusted.
        text, ok = gate.call(keyed.call, "--connect-to", "#{ORIGIN}=https://127.0.0.1:#{port}")
        refused.call([text, ok], /could not be fetched \(OpenSSL::SSL::SSLError/, "A feed whose certificate is not trusted")

        # The release key. With the variable empty nothing passes, nor with a policy key it does not
        # name: a proof key, a test key, or the release key beside another.
        proof_key = make_key(File.join(work, "proof.pem"))
        refused.call(gate.call(keyed.call, *local, key: ""), /no release key was given/, "An empty key variable")
        refused.call(gate.call(keyed.call("keys" => [proof_key]), *local), /not exactly the release key/,
            "A stable policy with a proof key")
        refused.call(gate.call(keyed.call("keys" => [public_key, proof_key]), *local), /not exactly the release key/,
            "A stable policy with a proof key beside the release key")
        # A stable CI policy, and a stable policy that is not the committed one.
        refused.call(gate.call(keyed.call("ci_no_keys" => true), *local), /ci_no_keys/, "A stable CI policy")
        refused.call(gate.call(keyed.call, *local, as_committed: JSON.pretty_generate(keyed.call("minimum_guest_sequence" => 2))),
            /must be the committed native-parts-policy.stable.json/, "A stable policy that is not the committed one")
        refused.call(gate.call(keyed.call, *local, as_committed: nil), /no committed stable policy|must be the committed/,
            "A stable policy with nothing committed")
        refused.call(gate.call(keyed.call, env: { "CI" => "true" }), /refused when CI is set/, "--committed-dir under CI")

        refused.call(gate.call(keyed.call("keys" => ["REPLACE_WITH_OPENBOT_NATIVE_PARTS_PUBLIC_KEY"]), *local),
            /still holds the key placeholder/, "A policy with the key placeholder")
        # The committed stable policies hold the release key, and only it. Against another release key
        # (this test's), each is refused for that alone, nothing downloaded.
        [MAC_STABLE, WINDOWS_STABLE].each do |file|
            assert(JSON.parse(File.read(file)).fetch("keys") == [RELEASE_PUBLIC_KEY],
                "#{File.basename(file)} does not hold exactly the release key")
            text, ok = gate.call(File.read(file), key: public_key, as_committed: File.read(file))
            reasons = text.lines.grep(/\AREFUSED/)
            assert(!ok && reasons.size == 1 && text.include?("not exactly the release key") &&
                text.include?("nothing was downloaded"),
                "#{File.basename(file)} was not refused for its key alone:\n#{text}")
        end
        # The committed Mac stable policy with this test's key in place of the release key, and nothing
        # else changed, passes against the release origin's stable channel.
        released = File.read(MAC_STABLE).sub(RELEASE_PUBLIC_KEY, public_key)
        text, ok = gate.call(released, *local)
        assert(ok && text.include?("Release gate: PASSED (aarch64-apple-darwin, channel stable)"),
            "The committed stable policy with its release key was refused:\n#{text}")
    ensure
        served.each { |_, _, _, server| server.shutdown }
        served.each { |_, _, _, _, thread| thread.join }
        failing[1].shutdown
        failing[2].join
        hanging.close
        hanging_thread.join
        held.each(&:close)
    end
end

puts "check-native-parts-release tests passed"
