# Tests that the Apple Silicon qemu-egress ships built from this repository's source.
#
# rebuild-native-mac-input.rb builds qemu-egress from this repository's source
# (native_egress_build.rb) into every input it writes, and records the commit, so the carrier in
# an input is always the one its commit holds.
#
# Needs Go. Usage: ruby desktop/scripts/native-egress-build.test.rb
require "digest"
require "json"
require "tmpdir"
require_relative "native_egress_build"

def assert(condition, message)
    raise message unless condition
end

rebuild = File.read(File.join(__dir__, "rebuild-native-mac-input.rb"))
kept = rebuild[/^COMPUTER_KEPT = %w\[([^\]]*)\]/, 1]
assert(kept, "rebuild-native-mac-input.rb has no COMPUTER_KEPT list")
assert(!kept.split.include?("bin/qemu-egress"),
    "rebuild-native-mac-input.rb keeps the input's qemu-egress instead of building it: #{kept}")
assert(rebuild.include?('require_relative "native_egress_build"') && rebuild.include?("NativeEgressBuild.build("),
    "rebuild-native-mac-input.rb does not build qemu-egress from source")
assert(!rebuild.include?("EGRESS_ORIGIN = "), "rebuild-native-mac-input.rb still labels the carrier from a constant")

Dir.mktmpdir("native-egress-build-test-") do |work|
    first = NativeEgressBuild.build(File.join(work, "one"))
    second = NativeEgressBuild.build(File.join(work, "two"))
    # Reproducible: the same commit and Go make the same bytes, so a shipped binary can be checked.
    assert(File.binread(File.join(work, "one")) == File.binread(File.join(work, "two")), "Two builds of qemu-egress differ")
    assert(first == second, "Two builds' provenance differs: #{first} #{second}")
    magic, cpu = File.binread(File.join(work, "one"), 8).unpack("VV")
    assert(magic == 0xfeedfacf && cpu == 0x0100000c, "qemu-egress is not an arm64 Mach-O (#{magic.to_s(16)} #{cpu.to_s(16)})")
    head = NativeEgressBuild.git("rev-parse", "HEAD")
    assert(first["commit"] == head && first["origin"].include?(head), "The provenance does not name the source commit")
    assert(first["sha256"] == Digest::SHA256.file(File.join(work, "one")).hexdigest, "The provenance's SHA-256 is wrong")
    assert(first["go"].start_with?("go"), "The provenance does not name the Go version")
end

puts "native-egress-build tests passed"
