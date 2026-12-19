require "digest"
require "fileutils"
require "json"
require "open3"
require "rbconfig"
require "tmpdir"

SCRIPT = File.join(__dir__, "stage-native-guest-pilot.rb")
# A real packaged policy, written by publish-native-guest.rb with a throwaway Ed25519 key.
POLICY_FIXTURE = File.join(__dir__, "fixtures", "native-guest-policy.json")
GUEST = "computer-vm/base.qcow2"
POLICY = "computer-vm/guest-delivery.json"
PROGRAM = "database/bin/postgres"
FIRMWARE_VARS = "computer-vm/share/edk2-arm-vars.fd"
HELPER_DATA = "openbot/bin/artifacts-bucket.mjs"
EXECUTABLES = %w[
    computer-vm/bin/qemu-system-aarch64 computer-vm/bin/qemu-img
    database/bin/postgres intelligence/bin/intelligence-api openbot/bin/openbot
].freeze
DATA = [GUEST, "computer-vm/share/edk2-aarch64-code.fd", FIRMWARE_VARS, HELPER_DATA].freeze

# Loaded into the real stage script with `ruby -r` to change the tree under it at one exact step,
# the way another process could between the script's copy and its checks.
FAULTS = <<~'RUBY'
    module StageFault
        def system(*args, **options)
            result = super
            target = args.last.to_s
            fault = ENV["STAGE_FAULT"]
            if fault == "bundled-manifest" && target.end_with?("/bundled/embedded-postgres")
                File.binwrite(File.join(target, "manifest.json"), "{}\n")
            elsif target.end_with?("/thin/embedded-postgres")
                path = File.join(target, "computer-vm/share/edk2-arm-vars.fd")
                File.chmod(0o600, path) if fault == "thin-mode"
                File.binwrite(path, File.binread(path).swapcase) if fault == "thin-bytes"
            end
            result
        end
    end
    Object.prepend(StageFault)

    module GuestFault
        def rename(from, to)
            result = super
            if ENV["STAGE_FAULT"] == "guest" && to.to_s.end_with?("/guest-assets/base.qcow2")
                File.binwrite(to, File.binread(to).swapcase)
            end
            result
        end
    end
    File.singleton_class.prepend(GuestFault)
RUBY

def assert(condition, message)
    raise message unless condition
end

def digest(path)
    Digest::SHA256.file(path).hexdigest
end

def fixture_file(root, name, bytes, mode = 0o644)
    path = File.join(root, name)
    FileUtils.mkdir_p(File.dirname(path))
    File.binwrite(path, bytes)
    File.chmod(mode, path)
    path
end

def mode_of(path)
    File.lstat(path).mode & 0o777
end

# A bundled resource tree and its manifest. The block may change the manifest before it is written.
def bundled_tree(source, executables: EXECUTABLES, data: DATA)
    records = (executables + data).to_h do |name|
        executable = executables.include?(name)
        mode = executable || name == HELPER_DATA ? 0o755 : 0o644
        path = fixture_file(source, name, "fixture bytes for #{name}\n", mode)
        [name, { "sha256" => digest(path), "executable" => executable }]
    end
    manifest = {
        "version" => 1, "target" => "aarch64-apple-darwin", "provider" => "embedded-postgres",
        "intelligence_commit" => "a" * 40, "files" => records.sort.to_h,
    }
    yield manifest if block_given?
    manifest_path = fixture_file(source, "manifest.json", JSON.pretty_generate(manifest) + "\n")
    [records, manifest, digest(manifest_path)]
end

def empty_output(root, name, mode = 0o700)
    path = File.join(root, name)
    Dir.mkdir(path)
    File.chmod(mode, path)
    path
end

def stage(source, manifest_pin, output, policy_pin: digest(POLICY_FIXTURE), env: {}, preload: nil)
    command = [RbConfig.ruby]
    command += ["-r", preload] if preload
    command += [SCRIPT, source, manifest_pin, POLICY_FIXTURE, policy_pin, output]
    Open3.capture3(env, *command)
end

def refused(root, name, expected, env: {}, preload: nil, output: nil, &tweak)
    source = File.join(root, "#{name}-input")
    FileUtils.mkdir_p(source)
    _, _, manifest_pin = bundled_tree(source) { |manifest| tweak&.call(manifest, source) }
    out = output ? output.call(source) : empty_output(root, "#{name}-output")
    stdout, stderr, status = stage(source, manifest_pin, out, env: env, preload: preload)
    assert(!status.success?, "#{name}: staging was accepted: #{stdout}")
    assert(stderr.include?(expected), "#{name}: expected #{expected.inspect}, got #{stderr.strip.inspect}")
    assert(Dir.empty?(out), "#{name}: a refused stage left a partial result")
    puts "PASS #{name} is refused"
end

Dir.mktmpdir("openbot-native-guest-stage-test-") do |root|
    source = File.join(root, "input")
    output = empty_output(root, "output")
    records, manifest, manifest_pin = bundled_tree(source)
    policy_pin = digest(POLICY_FIXTURE)
    assert(JSON.parse(File.binread(POLICY_FIXTURE)).fetch("kind") == "openbot-native-guest-policy",
        "The policy fixture is not a packaged guest policy")

    stdout, stderr, status = stage(source, manifest_pin, output)
    assert(status.success?, "Expected successful paired staging: #{stderr}")
    pair = File.join(output, "paired")
    bundled = File.join(pair, "bundled", "embedded-postgres")
    thin = File.join(pair, "thin", "embedded-postgres")
    separate_guest = File.join(pair, "guest-assets", "base.qcow2")
    assert(digest(File.join(bundled, "manifest.json")) == manifest_pin, "Bundled manifest changed")
    assert(digest(File.join(bundled, GUEST)) == records.fetch(GUEST).fetch("sha256"), "Bundled guest changed")
    assert(digest(separate_guest) == records.fetch(GUEST).fetch("sha256"),
        "Separate guest does not match the pinned bundled bytes")
    assert(mode_of(separate_guest) == 0o400, "Separate guest is not read-only")
    assert(!File.exist?(File.join(thin, GUEST)), "Thin layout contains the guest")
    assert(File.binread(File.join(thin, POLICY)) == File.binread(POLICY_FIXTURE), "Policy was rewritten")
    assert(mode_of(File.join(thin, POLICY)) == 0o644, "Staged policy is not world-readable data")
    thin_manifest = JSON.parse(File.binread(File.join(thin, "manifest.json")))
    expected = records.reject { |name, _entry| name == GUEST }
    expected[POLICY] = { "sha256" => policy_pin, "executable" => false }
    assert(thin_manifest == manifest.merge("files" => expected), "Unrelated manifest entries changed")
    expected.keys.reject { |name| name == POLICY }.each do |name|
        assert(digest(File.join(thin, name)) == digest(File.join(bundled, name)), "Retained bytes changed: #{name}")
        assert(mode_of(File.join(thin, name)) == mode_of(File.join(bundled, name)), "Retained mode changed: #{name}")
    end

    # The receipt, computed here from the input tree and the staged files, not from the script.
    sizes = records.keys.to_h { |name| [name, File.size(File.join(source, name))] }
    manifest_bytes = File.size(File.join(source, "manifest.json"))
    thin_manifest_path = File.join(thin, "manifest.json")
    thin_sizes = sizes.reject { |name, _size| name == GUEST }.merge(POLICY => File.size(POLICY_FIXTURE))
    expected_receipt = {
        "target" => "aarch64-apple-darwin",
        "provider" => "embedded-postgres",
        "bundled_manifest_sha256" => manifest_pin,
        "thin_manifest_sha256" => digest(thin_manifest_path),
        "policy_sha256" => policy_pin,
        "guest_sha256" => records.fetch(GUEST).fetch("sha256"),
        "guest_bytes" => File.size(File.join(source, GUEST)),
        "bundled_resource_count" => records.size,
        "thin_resource_count" => records.size,
        "bundled_logical_bytes" => sizes.values.sum + manifest_bytes,
        "thin_logical_bytes" => thin_sizes.values.sum + File.size(thin_manifest_path),
        "removed" => [GUEST],
        "added" => [POLICY],
    }
    assert(expected_receipt.fetch("thin_manifest_sha256") != manifest_pin, "Thin manifest equals the bundled one")
    receipt = JSON.parse(File.binread(File.join(pair, "receipt.json")))
    assert(receipt == expected_receipt, "Staged receipt is wrong: #{receipt} != #{expected_receipt}")
    assert(JSON.parse(stdout) == expected_receipt, "Reported receipt is wrong: #{stdout}")
    puts "PASS paired staging preserves bundled bytes, moves exactly the guest and reports a true receipt"
    assert(mode_of(File.join(thin, HELPER_DATA)) == 0o755 &&
        thin_manifest.fetch("files").fetch(HELPER_DATA).fetch("executable") == false,
        "Helper data did not keep its mode and manifest classification")
    puts "PASS executable helper data is preserved"

    _, stderr, status = stage(source, manifest_pin, output)
    assert(!status.success? && stderr.include?("empty"), "Existing stage was not preserved")
    assert(digest(File.join(bundled, "manifest.json")) == manifest_pin, "Repeated stage modified its predecessor")
    puts "PASS existing staged result is preserved"

    rejected = empty_output(root, "rejected")
    _, stderr, status = stage(source, manifest_pin, rejected, policy_pin: "0" * 64)
    assert(!status.success? && stderr.include?("policy") && Dir.empty?(rejected), "Unpinned policy entered the stage")
    puts "PASS policy with wrong pin is refused"

    # Manifest and tree shapes the stage must refuse.
    refused(root, "manifest naming the policy", "already names a guest policy") do |doc, input|
        path = fixture_file(input, POLICY, "{}\n")
        doc["files"][POLICY] = { "sha256" => digest(path), "executable" => false }
        doc["files"] = doc["files"].sort.to_h
    end
    refused(root, "required data marked executable", "Missing required resource #{FIRMWARE_VARS}") do |doc|
        doc["files"][FIRMWARE_VARS]["executable"] = true
    end
    refused(root, "required program marked as data", "Missing required executable #{PROGRAM}") do |doc|
        doc["files"][PROGRAM]["executable"] = false
    end
    refused(root, "manifest version 2", "Expected the Apple Silicon") { |doc| doc["version"] = 2 }
    refused(root, "manifest with an extra key", "Expected the Apple Silicon") { |doc| doc["extra"] = true }
    refused(root, "resource record with an extra key", "Invalid manifest resource record for #{PROGRAM}") do |doc|
        doc["files"][PROGRAM]["mode"] = 0o755
    end
    refused(root, "undeclared resource", "Undeclared resource: openbot/bin/undeclared") do |_doc, input|
        fixture_file(input, "openbot/bin/undeclared", "extra\n")
    end
    refused(root, "linked resource", "Expected a regular resource: #{FIRMWARE_VARS}") do |_doc, input|
        linked = File.join(input, FIRMWARE_VARS)
        outside = fixture_file(root, "linked-target", File.binread(linked))
        File.unlink(linked)
        File.symlink(outside, linked)
    end
    refused(root, "output readable by others", "empty owner-only directory",
        output: ->(_source) { empty_output(root, "output readable by others-output", 0o755) })
    refused(root, "output inside the bundled tree", "outside the bundled resource tree",
        output: ->(input) { empty_output(input, "nested") })

    # A tree that changes under the stage between its copy and its checks.
    preload = fixture_file(root, "stage-fault.rb", FAULTS)
    refused(root, "changed staged bundled manifest", "staged bundled manifest does not match",
        env: { "STAGE_FAULT" => "bundled-manifest" }, preload: preload)
    refused(root, "changed separate guest", "separate guest does not match",
        env: { "STAGE_FAULT" => "guest" }, preload: preload)
    refused(root, "changed thin resource bytes", "Resource SHA-256 mismatch: #{FIRMWARE_VARS}",
        env: { "STAGE_FAULT" => "thin-bytes" }, preload: preload)
    refused(root, "changed thin resource mode", "Retained resource sizes or modes changed",
        env: { "STAGE_FAULT" => "thin-mode" }, preload: preload)

    File.chmod(0o645, File.join(source, PROGRAM))
    _, stderr, status = stage(source, manifest_pin, rejected)
    assert(!status.success? && stderr.include?(PROGRAM) && Dir.empty?(rejected),
        "Resource without owner execute permission was staged or left a partial result")
    puts "PASS declared program without owner execute permission leaves no partial stage"

    fixture_file(source, PROGRAM, "changed non-guest bytes", 0o755)
    _, stderr, status = stage(source, manifest_pin, rejected)
    assert(!status.success? && stderr.include?(PROGRAM) && Dir.empty?(rejected),
        "Changed non-guest resource was accepted or left a partial result")
    File.unlink(File.join(source, PROGRAM))
    _, stderr, status = stage(source, manifest_pin, rejected)
    assert(!status.success? && stderr.include?(PROGRAM) && Dir.empty?(rejected),
        "Missing non-guest resource was accepted or left a partial result")
    puts "PASS changed and missing non-guest resources leave no partial stage"
end

# A Windows bundle without the helpers native Start runs is refused before anything is staged.
Dir.mktmpdir("openbot-native-windows-stage-test-") do |root|
    script = File.join(__dir__, "stage-native-guest-pilot.rb")
    helpers = %w[
        intelligence/bin/psql.exe intelligence/bin/graphile-migrate.exe intelligence/bin/buffer-guard.exe
        intelligence/bin/learning-queue-migrate.exe openbot/bin/esbuild.exe
    ]
    executables = %w[
        computer-vm/bin/qemu-system-x86_64.exe computer-vm/bin/qemu-img.exe database/bin/postgres.exe
        intelligence/bin/intelligence-api.exe openbot/bin/openbot.exe
    ] + helpers
    data = %w[computer-vm/share/edk2-x86_64-code.fd computer-vm/share/edk2-i386-vars.fd]
    policy = fixture_file(root, "policy.json", "{\"host_target\":\"x86_64-pc-windows-msvc\"}\n")
    stage = lambda do |name, programs|
        source = File.join(root, name, "input")
        output = File.join(root, name, "output")
        FileUtils.mkdir_p(output, mode: 0o700)
        records = (programs + data).to_h do |file|
            executable = programs.include?(file)
            path = fixture_file(source, file, "fixture bytes for #{file}\n", executable ? 0o755 : 0o644)
            [file, { "sha256" => digest(path), "executable" => executable }]
        end
        manifest = {
            "version" => 1, "target" => "x86_64-pc-windows-msvc", "provider" => "embedded-postgres",
            "intelligence_commit" => "a" * 40, "files" => records.sort.to_h,
        }
        manifest_path = fixture_file(source, "manifest.json", JSON.pretty_generate(manifest) + "\n")
        result = Open3.capture3(RbConfig.ruby, script, source, digest(manifest_path), policy, digest(policy), output)
        [*result, output]
    end

    _, stderr, status, output = stage.call("complete", executables)
    assert(status.success?, "Expected the complete Windows bundle to stage: #{stderr}")
    thin = File.join(output, "paired", "thin", "embedded-postgres")
    helpers.each { |file| assert(File.file?(File.join(thin, file)), "Staged Windows bundle lacks #{file}") }
    puts "PASS a Windows bundle with the native Start helpers stages them"

    helpers.each do |missing|
        _, stderr, status, output = stage.call("without-#{File.basename(missing)}", executables - [missing])
        assert(!status.success? && stderr.include?(missing) && Dir.empty?(output),
            "A Windows bundle without #{missing} was staged or left a partial result")
    end
    puts "PASS a Windows bundle without any one native Start helper is refused"
end
