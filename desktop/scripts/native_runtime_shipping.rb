# What every runtime that ships must carry, as Desktop reads it at Start:
#
# - computer-vm/recorder-runtime, the Recorder's profile. Desktop starts the native Recorder only
#   when the runtime has it (native_intelligence.rs `Intelligence::launch`).
# - computer-vm/guest-policy-runtime with the QEMU egress carrier, which Desktop requires as a pair
#   (native_computer_vm.rs `launch_with`). Without them the Computer starts ungoverned.
#
# A person's Computer seeded on a runtime without them keeps that seed, and a later runtime with the
# Recorder cannot start it. So build-native-runtime.rb refuses to build such a runtime unless asked
# for a test build, and publish-native-part.rb refuses to publish one.
require "digest"

module NativeRuntimeShipping
    RECORDER = "computer-vm/recorder-runtime"
    RECORDER_PROFILE = "recorder-vnext-trajectory-v1\n"
    GUEST_POLICY = "computer-vm/guest-policy-runtime"
    GUEST_POLICY_VERSION = "stock-qemu-egress-v1\n"
    # native_qemu_egress.rs `RESOURCE`, per host target.
    EGRESS = {
        "aarch64-apple-darwin" => "computer-vm/bin/qemu-egress",
        "x86_64-pc-windows-msvc" => "computer-vm/bin/qemu-egress.exe",
    }.freeze
    # The build's flag for a runtime without them, and the receipt field that marks it.
    TEST_BUILD_FLAG = "--test-build-without-shipping-markers"
    TEST_BUILD_FIELD = "test_build"

    # What a runtime for `target` lacks: an empty list when it can ship. `files` is its manifest's
    # records; `read` gives a file's bytes, or nil when the runtime has none.
    def self.problems(target, files, read)
        egress = EGRESS.fetch(target) { return ["no shipping rules for target #{target.inspect}"] }
        problems = []
        { RECORDER => RECORDER_PROFILE, GUEST_POLICY => GUEST_POLICY_VERSION }.each do |name, expected|
            record = files[name]
            bytes = record && read.call(name)
            if record.nil? || bytes.nil?
                problems << "no #{name}"
            elsif bytes != expected
                problems << "#{name} does not hold #{expected.strip.inspect}"
            elsif record["sha256"] != Digest::SHA256.hexdigest(bytes)
                problems << "#{name} does not match its manifest record"
            end
        end
        record = files[egress]
        if record.nil?
            problems << "no #{egress}, which #{GUEST_POLICY} needs"
        elsif record["executable"] != true
            problems << "#{egress} is not declared a program"
        end
        problems
    end
end
