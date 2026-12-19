require "digest"
require "fileutils"
require "json"
require "open3"
require "rbconfig"
require "tmpdir"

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

Dir.mktmpdir("openbot-native-guest-stage-test-") do |root|
    script = File.join(__dir__, "stage-native-guest-pilot.rb")
    source = File.join(root, "input")
    output = File.join(root, "output")
    Dir.mkdir(output, 0o700)
    guest = "computer-vm/base.qcow2"
    policy_path = "computer-vm/guest-delivery.json"
    program = "database/bin/postgres"
    helper_data = "openbot/bin/artifacts-bucket.mjs"
    executables = %w[
        computer-vm/bin/qemu-system-aarch64 computer-vm/bin/qemu-img
        database/bin/postgres intelligence/bin/intelligence-api openbot/bin/openbot
    ]
    data = [guest, "computer-vm/share/edk2-aarch64-code.fd", "computer-vm/share/edk2-arm-vars.fd", helper_data]
    records = (executables + data).to_h do |name|
        executable = executables.include?(name)
        mode = executable || name == helper_data ? 0o755 : 0o644
        path = fixture_file(source, name, "fixture bytes for #{name}\n", mode)
        [name, { "sha256" => digest(path), "executable" => executable }]
    end
    manifest = {
        "version" => 1, "target" => "aarch64-apple-darwin", "provider" => "embedded-postgres",
        "intelligence_commit" => "a" * 40, "files" => records.sort.to_h,
    }
    manifest_path = fixture_file(source, "manifest.json", JSON.pretty_generate(manifest) + "\n")
    manifest_pin = digest(manifest_path)
    policy = fixture_file(root, "policy.json", "{ \"fixture\":  true }\n\n")
    policy_pin = digest(policy)
    command = [RbConfig.ruby, script, source, manifest_pin, policy, policy_pin, output]

    stdout, stderr, status = Open3.capture3(*command)
    assert(status.success?, "Expected successful paired staging: #{stderr}")
    pair = File.join(output, "paired")
    bundled = File.join(pair, "bundled", "embedded-postgres")
    thin = File.join(pair, "thin", "embedded-postgres")
    assert(digest(File.join(bundled, "manifest.json")) == manifest_pin, "Bundled manifest changed")
    assert(digest(File.join(bundled, guest)) == records.fetch(guest).fetch("sha256"), "Bundled guest changed")
    assert(digest(File.join(pair, "guest-assets", "base.qcow2")) == records.fetch(guest).fetch("sha256"),
        "Separate guest does not match the pinned bundled bytes")
    assert(!File.exist?(File.join(thin, guest)), "Thin layout contains the guest")
    assert(File.binread(File.join(thin, policy_path)) == File.binread(policy), "Policy was rewritten")
    thin_manifest = JSON.parse(File.binread(File.join(thin, "manifest.json")))
    expected = records.reject { |name, _entry| name == guest }
    expected[policy_path] = { "sha256" => policy_pin, "executable" => false }
    assert(thin_manifest == manifest.merge("files" => expected), "Unrelated manifest entries changed")
    expected.keys.reject { |name| name == policy_path }.each do |name|
        assert(digest(File.join(thin, name)) == digest(File.join(bundled, name)), "Retained bytes changed: #{name}")
        mode = File.stat(File.join(bundled, name)).mode & 0o777
        assert((File.stat(File.join(thin, name)).mode & 0o777) == mode, "Retained mode changed: #{name}")
    end
    receipt = JSON.parse(File.binread(File.join(pair, "receipt.json")))
    assert(JSON.parse(stdout) == receipt, "Reported and staged receipts differ")
    puts "PASS paired staging preserves bundled bytes and moves exactly the guest"
    assert((File.stat(File.join(thin, helper_data)).mode & 0o777) == 0o755 &&
        thin_manifest.fetch("files").fetch(helper_data).fetch("executable") == false,
        "Helper data did not keep its mode and manifest classification")
    puts "PASS executable helper data is preserved"

    _, stderr, status = Open3.capture3(*command)
    assert(!status.success? && stderr.include?("empty"), "Existing stage was not preserved")
    assert(digest(File.join(bundled, "manifest.json")) == manifest_pin, "Repeated stage modified its predecessor")
    puts "PASS existing staged result is preserved"

    rejected = File.join(root, "rejected")
    Dir.mkdir(rejected, 0o700)
    base_command = [RbConfig.ruby, script, source, manifest_pin, policy]
    _, stderr, status = Open3.capture3(*base_command, "0" * 64, rejected)
    assert(!status.success? && stderr.include?("policy") && Dir.empty?(rejected), "Unpinned policy entered the stage")
    puts "PASS policy with wrong pin is refused"

    File.chmod(0o645, File.join(source, program))
    _, stderr, status = Open3.capture3(*base_command, policy_pin, rejected)
    assert(!status.success? && stderr.include?(program) && Dir.empty?(rejected),
        "Resource without owner execute permission was staged or left a partial result")
    puts "PASS declared program without owner execute permission leaves no partial stage"

    fixture_file(source, program, "changed non-guest bytes", 0o755)
    _, stderr, status = Open3.capture3(*base_command, policy_pin, rejected)
    assert(!status.success? && stderr.include?(program) && Dir.empty?(rejected),
        "Changed non-guest resource was accepted or left a partial result")
    File.unlink(File.join(source, program))
    _, stderr, status = Open3.capture3(*base_command, policy_pin, rejected)
    assert(!status.success? && stderr.include?(program) && Dir.empty?(rejected),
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
