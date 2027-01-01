# Tests for publish-native-part.rb, through the script itself: a real tar.zst runtime with its
# build receipt, a real QCOW2 guest made with qemu-img, a real Ed25519 key, and the hosting layout read
# back from disk. Needs zstd, tar and qemu-img (QEMU_IMG or on PATH).
# Usage: ruby desktop/scripts/publish-native-part.test.rb
require "base64"
require "digest"
require "fileutils"
require "json"
require "open3"
require "openssl"
require "rbconfig"
require "tmpdir"
require_relative "native_parts_format"

SCRIPT = File.join(__dir__, "publish-native-part.rb")
TARGET = "aarch64-apple-darwin"
ORIGIN = "https://127.0.0.1:48443"
QEMU_IMG = ENV.fetch("QEMU_IMG", "qemu-img")
SPKI_PREFIX = ["302a300506032b6570032100"].pack("H*")
# The runtimes here carry an app built from the release commit itself; native-app-commit.test.rb
# covers the app checks.
RELEASE_COMMIT = "e" * 40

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

def run!(*command)
    output, error, status = Open3.capture3(*command)
    raise "#{command.first} failed: #{error}" unless status.success?
    output
end

def make_key(path)
    key = OpenSSL::PKey.generate_key("ED25519")
    File.write(path, key.private_to_pem)
    Base64.strict_encode64(key.public_to_der.byteslice(12, 32))
end

def payload_of(envelope_bytes, public_key)
    envelope = JSON.parse(envelope_bytes)
    payload_bytes = Base64.strict_decode64(envelope.fetch("payload"))
    verifier = OpenSSL::PKey.read(SPKI_PREFIX + Base64.strict_decode64(public_key))
    assert(verifier.verify(nil, Base64.strict_decode64(envelope.fetch("signature")), payload_bytes),
        "The descriptor's signature does not verify")
    JSON.parse(payload_bytes)
end

# A runtime build's output: runtime.tar.zst holding manifest.json at its root, and receipt.json. It
# carries what every shipping runtime must: the Recorder's profile, the guest policy and its carrier.
RUNTIME_FILES = {
    "computer-vm/recorder-runtime" => ["recorder-vnext-trajectory-v1\n", false],
    "computer-vm/guest-policy-runtime" => ["stock-qemu-egress-v1\n", false],
    "computer-vm/bin/qemu-egress" => ["fixture carrier\n", true],
}.freeze

def make_runtime(directory, label, provides: { "firmware" => "a" * 64, "boot_policy" => "stock-qemu-egress-v1" })
    tree = File.join(directory, "runtime")
    files = RUNTIME_FILES.merge(
        "openbot/label.txt" => ["#{label}\n", false],
        "openbot/app/dist/index.html" => ["<p>#{label}</p>\n", false],
        "openbot/artifacts-kit/kit.json" => ["{}\n", false],
    )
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
    tar = File.join(directory, "runtime.tar")
    run!("tar", "-c", "-f", tar, "-C", tree, "manifest.json", "computer-vm", "openbot")
    archive = File.join(directory, "runtime.tar.zst")
    run!("zstd", "-q", "-o", archive, tar)
    receipt = {
        "target" => TARGET, "provider" => "embedded-postgres", "label" => label,
        "manifest_sha256" => Digest::SHA256.hexdigest(manifest), "format" => "tar.zst",
        "sha256" => Digest::SHA256.file(archive).hexdigest, "byte_length" => File.size(archive),
        "provides" => provides,
    }
    File.write(File.join(directory, "receipt.json"), JSON.pretty_generate(receipt))
    File.join(directory, "receipt.json")
end

def runtime_arguments(root, receipt, key, sequence, minimum = "1")
    ["--part", "runtime", "--root", root, "--receipt", receipt, "--sequence", sequence.to_s,
        "--minimum-eligible-sequence", minimum, "--channel", "proof", "--origin", ORIGIN, "--launcher", "1",
        "--database-layout", "pg17-v1", "--release-commit", RELEASE_COMMIT, "--key", key]
end

def layout(part, sha256, sequence)
    [NativePartsFormat.object_path(part, TARGET, sha256),
        NativePartsFormat.numbered_descriptor_path(part, TARGET, "proof", sequence),
        NativePartsFormat.current_descriptor_path(part, TARGET, "proof")]
end

Dir.mktmpdir("publish-native-part-test-") do |work|
    key = File.join(work, "parts.pem")
    public_key = make_key(key)
    other_key = File.join(work, "other.pem")
    make_key(other_key)
    one = make_runtime(FileUtils.mkdir_p(File.join(work, "one")).first, "one")
    two = make_runtime(FileUtils.mkdir_p(File.join(work, "two")).first, "two")
    root = FileUtils.mkdir_p(File.join(work, "feed")).first
    receipt_one = JSON.parse(File.read(one))

    # A runtime goes into the feed in the hosting layout; its descriptor is signed and carries the
    # receipt's manifest digest and provides, in the format's field order.
    result = expect_success(publish(*runtime_arguments(root, one, key, 1)), "Publishing runtime 1")
    object, numbered, current = layout("runtime", receipt_one["sha256"], 1)
    assert(Digest::SHA256.file(File.join(root, object)).hexdigest == receipt_one["sha256"], "The object is not the archive")
    assert(File.binread(File.join(root, numbered)) == File.binread(File.join(root, current)),
        "The numbered and channel descriptors differ")
    payload = payload_of(File.binread(File.join(root, current)), public_key)
    assert(payload.keys == NativePartsFormat.descriptor_fields("runtime"), "The payload's fields are not the format's")
    assert(payload["part"] == "runtime" && payload["kind"] == "openbot-native-part" && payload["sequence"] == 1,
        "The payload does not name runtime 1")
    assert(payload["manifest_sha256"] == receipt_one["manifest_sha256"], "The payload does not name the manifest")
    assert(payload["provides"] == receipt_one["provides"], "The payload does not carry the receipt's provides")
    assert(payload["asset"] == { "byte_length" => receipt_one["byte_length"], "sha256" => receipt_one["sha256"],
                                 "uri" => "#{ORIGIN}/#{object}", "format" => "tar.zst" }, "The asset is wrong")
    assert(result["already_published"] == false, "A first publish reads as already published")

    # Publishing the same thing again changes nothing; other bytes at the same sequence are refused, and
    # so are a lower floor and a different key. A higher sequence moves the channel forward.
    again = expect_success(publish(*runtime_arguments(root, one, key, 1)), "Publishing runtime 1 again")
    assert(again["already_published"] == true, "The same descriptor was not seen as already published")
    expect_refusal(publish(*runtime_arguments(root, two, key, 1)), /not higher than the published 1/,
        "Other bytes at sequence 1")
    expect_refusal(publish(*runtime_arguments(root, two, other_key, 2)), /not signed by the parts key/,
        "A channel signed by another key")
    expect_success(publish(*runtime_arguments(root, two, key, 2, "2")), "Publishing runtime 2")
    expect_refusal(publish(*runtime_arguments(root, one, key, 3, "1")), /security floor 1 is lower than the published 2/,
        "A lower floor")
    receipt_two = JSON.parse(File.read(two))
    _, numbered_two, = layout("runtime", receipt_two["sha256"], 2)
    assert(File.binread(File.join(root, numbered)) != File.binread(File.join(root, current)), "The channel did not move")
    assert(File.binread(File.join(root, numbered_two)) == File.binread(File.join(root, current)), "The channel is not at 2")
    assert(payload_of(File.binread(File.join(root, numbered)), public_key)["sequence"] == 1, "Descriptor 1 changed")

    # A receipt that does not name the archive, or the archive's own manifest, is refused, and the
    # channel does not move.
    before = File.binread(File.join(root, current))
    bad = JSON.parse(File.read(two)).merge("sha256" => "c" * 64)
    File.write(File.join(work, "two", "bad-receipt.json"), JSON.generate(bad))
    expect_refusal(publish(*runtime_arguments(root, File.join(work, "two", "bad-receipt.json"), key, 3, "2")),
        /not the one the receipt names/, "A receipt with another archive digest")
    bad = JSON.parse(File.read(two)).merge("manifest_sha256" => "d" * 64)
    File.write(File.join(work, "two", "bad-receipt.json"), JSON.generate(bad))
    expect_refusal(publish(*runtime_arguments(root, File.join(work, "two", "bad-receipt.json"), key, 3, "2")),
        /manifest.json is not the one the receipt names/, "A receipt with another manifest digest")
    no_policy = make_runtime(FileUtils.mkdir_p(File.join(work, "three")).first, "three",
        provides: { "firmware" => "a" * 64, "boot_policy" => nil })
    expect_refusal(publish(*runtime_arguments(root, no_policy, key, 3, "2")), /provides must be exactly/,
        "A runtime with no boot policy")
    expect_refusal(publish(*runtime_arguments(root, two, key, 3, "1"), "--expect-public-key", "A" * 43 + "="),
        /does not match the expected public key/, "A key Desktop does not trust")
    assert(File.binread(File.join(root, current)) == before, "A refused publish moved the channel")
    assert(Dir.glob("**/.staged-*", File::FNM_DOTMATCH, base: root).empty?, "A refused publish left a staged file")

    # A guest takes its firmware and boot policy from the runtime it boots with.
    image = File.join(work, "guest.qcow2")
    run!(QEMU_IMG, "create", "-q", "-f", "qcow2", image, "1M")
    guest = ["--part", "guest", "--root", root, "--image", image, "--host-target", TARGET, "--qemu-img", QEMU_IMG,
        "--runtime-receipt", two, "--data-layout", "split-data-v1", "--sequence", "1",
        "--minimum-eligible-sequence", "1", "--channel", "proof", "--origin", ORIGIN, "--launcher", "1", "--key", key]
    expect_success(publish(*guest), "Publishing the guest")
    guest_current = File.join(root, NativePartsFormat.current_descriptor_path("guest", TARGET, "proof"))
    guest_payload = payload_of(File.binread(guest_current), public_key)
    assert(guest_payload.keys == NativePartsFormat.descriptor_fields("guest"), "The guest payload's fields are wrong")
    assert(guest_payload["compatibility"] == { "minimum_launcher" => 1, "firmware" => "a" * 64,
                                               "boot_policy" => "stock-qemu-egress-v1", "data_layout" => "split-data-v1" },
        "The guest does not name the runtime's provides")
    assert(guest_payload["guest_target"] == "aarch64-unknown-linux-gnu" && guest_payload["asset"]["format"] == "qcow2",
        "The guest's target or format is wrong")
    assert(File.exist?(File.join(root, NativePartsFormat.object_path("guest", TARGET, Digest::SHA256.file(image).hexdigest))),
        "The guest object is missing")
    File.write(File.join(work, "not-qcow2"), "plain bytes\n")
    expect_refusal(publish(*guest.map { |value| value == image ? File.join(work, "not-qcow2") : value }),
        /qemu-img failed|not a standalone QCOW2/, "A guest that is not QCOW2")

    # The upload check: a guest descriptor never passes as a runtime one; the channel never moves back.
    check = ["--check-upload", guest_current, "--host-target", TARGET, "--channel", "proof",
        "--expect-public-key", public_key]
    _, error, status = publish("--part", "runtime", *check)
    assert(!status.success? && error.include?("is for \"guest\""), "A guest descriptor passed as a runtime: #{error}")
    output, _, status = publish("--part", "guest", *check)
    assert(status.success? && output.include?("first"), "The guest descriptor did not pass its own check")
    _, error, status = publish("--part", "runtime", "--check-upload", File.join(root, numbered), "--host-target", TARGET,
        "--channel", "proof", "--expect-public-key", public_key, "--published-descriptor", File.join(root, current))
    assert(!status.success? && error.include?("not higher"), "Runtime 1 passed over the published runtime 2")

    # --output: the same layout in an empty directory, plus receipt.json, for the upload workflow.
    output_dir = File.join(work, "upload")
    arguments = runtime_arguments(root, one, key, 1)
    arguments[arguments.index("--root"), 2] = ["--output", output_dir]
    expect_success(publish(*arguments, "--first-on-channel"), "Publishing into an upload directory")
    object, numbered, current = layout("runtime", receipt_one["sha256"], 1)
    [object, numbered, current, "receipt.json"].each do |relative|
        assert(File.file?(File.join(output_dir, relative)), "The upload directory has no #{relative}")
    end
    expect_refusal(publish(*arguments, "--first-on-channel"), /must be empty/, "A second publish into the same directory")

    # A re-run of the sign job after the channel already serves this descriptor, with the workflow's
    # argv: the layout still holds the channel's descriptor that receipt.json names, and the upload
    # check the publish job runs on it passes as a no-op.
    rerun_dir = File.join(work, "upload-rerun")
    live = File.join(output_dir, current)
    rerun = arguments.dup
    rerun[rerun.index("--output") + 1] = rerun_dir
    rerun[rerun.index("--key"), 2] = ["--signing-key-env", "A9_TEST_SIGNING_KEY"]
    rerun_result = Open3.capture3({ "A9_TEST_SIGNING_KEY" => File.read(key) }, RbConfig.ruby, SCRIPT, *rerun,
        "--published-descriptor", live)
    rerun_receipt = expect_success(rerun_result, "Signing the descriptor the channel already serves")
    assert(rerun_receipt["already_published"] == true, "The re-run was not seen as already published")
    rerun_current = File.join(rerun_dir, rerun_receipt.dig("descriptor", "path"))
    assert(File.file?(rerun_current), "The re-run's layout has no #{rerun_receipt.dig('descriptor', 'path')}")
    assert(File.binread(rerun_current) == File.binread(live), "The re-run's channel descriptor is not the served one")
    output, error, status = publish("--part", "runtime", "--check-upload", rerun_current, "--published-descriptor", live,
        "--host-target", TARGET, "--channel", "proof", "--expect-public-key", public_key)
    assert(status.success? && output.include?("already serves"), "The re-run's upload check failed: #{error}#{output}")

    # --republish: the published runtime 2, signed again under a new key, origin and channel, with no
    # new bytes. The new descriptor keeps every fact of the old one.
    new_key = File.join(work, "rotated.pem")
    new_public_key = make_key(new_key)
    live_two = File.join(root, NativePartsFormat.current_descriptor_path("runtime", TARGET, "proof"))
    object_two = File.join(root, NativePartsFormat.object_path("runtime", TARGET, receipt_two["sha256"]))
    rotated_root = FileUtils.mkdir_p(File.join(work, "rotated")).first
    republish = ["--part", "runtime", "--republish", live_two, "--republish-public-key", public_key,
        "--object", object_two, "--channel", "stable", "--sequence", "1", "--minimum-eligible-sequence", "1",
        "--origin", "https://downloads.example.test", "--key", new_key, "--expect-public-key", new_public_key,
        "--root", rotated_root, "--source-channel-descriptor", live_two]
    resigned = expect_success(publish(*republish), "Republishing runtime 2 under a new key, origin and channel")
    old_payload = payload_of(File.binread(live_two), public_key)
    new_payload = payload_of(File.binread(File.join(rotated_root,
        NativePartsFormat.current_descriptor_path("runtime", TARGET, "stable"))), new_public_key)
    %w[compatibility manifest_sha256 provides].each do |field|
        assert(new_payload[field] == old_payload[field], "The republished descriptor changed its #{field}")
    end
    assert(new_payload["asset"] == old_payload["asset"].merge("uri" => "https://downloads.example.test/" +
        NativePartsFormat.object_path("runtime", TARGET, receipt_two["sha256"])), "The republished asset is wrong")
    assert(new_payload["channel"] == "stable" && new_payload["sequence"] == 1, "The republish did not take its channel")
    assert(resigned["republished_from"]["sequence"] == 2, "The receipt does not name what was republished")
    rotated_object = File.join(rotated_root, NativePartsFormat.object_path("runtime", TARGET, receipt_two["sha256"]))
    assert(File.binread(rotated_object) == File.binread(object_two), "The republished object has new bytes")

    # Other bytes than the descriptor names, a descriptor the given old key did not sign, and source
    # options that would change the facts are all refused.
    one_object = File.join(root, NativePartsFormat.object_path("runtime", TARGET, receipt_one["sha256"]))
    wrong = republish.dup
    wrong[wrong.index("--object") + 1] = one_object
    wrong[wrong.index("--root") + 1] = FileUtils.mkdir_p(File.join(work, "rotated-wrong")).first
    expect_refusal(publish(*wrong), /not the one the descriptor to republish names/, "Republishing other bytes")
    unsigned = republish.dup
    unsigned[unsigned.index("--republish-public-key") + 1] = new_public_key
    expect_refusal(publish(*unsigned), /descriptor to republish is not signed/, "Republishing under the wrong old key")
    expect_refusal(publish(*republish, "--launcher", "2"), /--republish does not take --launcher/,
        "A republish that changes a fact")

    # A key rotation on the same channel: the channel's live descriptor is signed by the old key and is
    # still the baseline the new one must move forward from.
    in_place = republish.dup
    in_place[in_place.index("--channel") + 1] = "proof"
    in_place[in_place.index("--origin") + 1] = ORIGIN
    in_place[in_place.index("--root") + 1] = root
    expect_refusal(publish(*in_place), /sequence 1 is not higher than the published 2/,
        "A rotation that moves the channel back")
    in_place[in_place.index("--sequence") + 1] = "3"
    in_place[in_place.index("--minimum-eligible-sequence") + 1] = "2"
    expect_success(publish(*in_place), "A key rotation on the same channel")
    assert(payload_of(File.binread(live_two), new_public_key)["sequence"] == 3, "The channel is not at 3 under the new key")

    # Runtime 1 was published at sequence 1; the channel's live floor is now 2. Signing it again under
    # a new, higher sequence would hand Desktop a part below its floor: refused.
    below = in_place.dup
    below[below.index("--republish") + 1] = File.join(root, NativePartsFormat.numbered_descriptor_path("runtime", TARGET, "proof", 1))
    below[below.index("--object") + 1] = one_object
    below[below.index("--sequence") + 1] = "4"
    expect_refusal(publish(*below), /published at sequence 1, below the channel's live floor 2/,
        "Republishing an object below the live floor")
    assert(payload_of(File.binread(live_two), new_public_key)["sequence"] == 3, "A refused republish moved the channel")

    # The floor holds across channels too. Runtime 1 sits below proof's live floor 2: republished to another channel, it would
    # come back there signed with the current key. Refused against proof's own floor, and refused
    # outright when proof's live descriptor is not given.
    across_root = FileUtils.mkdir_p(File.join(work, "across")).first
    across = ["--part", "runtime", "--republish",
        File.join(root, NativePartsFormat.numbered_descriptor_path("runtime", TARGET, "proof", 1)),
        "--republish-public-key", public_key, "--object", one_object, "--channel", "beta", "--sequence", "1",
        "--minimum-eligible-sequence", "1", "--origin", ORIGIN, "--key", new_key, "--expect-public-key", new_public_key,
        "--root", across_root]
    expect_refusal(publish(*across, "--source-channel-descriptor", live_two),
        /published at sequence 1, below channel proof's live floor 2/, "Republishing below the source channel's floor to another channel")
    expect_refusal(publish(*across), /needs that channel's live descriptor/,
        "Republishing to another channel without the source channel's live descriptor")
    assert(Dir.empty?(across_root), "A refused cross-channel republish wrote into the feed")
end

puts "publish-native-part tests passed"
