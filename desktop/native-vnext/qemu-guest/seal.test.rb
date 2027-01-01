# seal.rb marks a guest sealed only when the seal boot made the guest's users and enabled every
# unit the manifest names. The boot runs under stand-ins for QEMU, qemu-img and the seed image tools
# that answer as the real ones do; the stand-in QEMU writes the serial log a seal boot would.
#
#     ruby desktop/native-vnext/qemu-guest/seal.test.rb
require "fileutils"
require "json"
require "open3"
require "rbconfig"
require "tmpdir"

SEAL = ENV.fetch("SEAL", File.expand_path("seal.rb", __dir__))

QEMU = <<~'RUBY'
    # The seal boot: reads the seed's seal line and writes the serial log the test names.
    serial = ARGV[ARGV.index("-serial") + 1].delete_prefix("file:")
    sealed = File.read("seed/user-data")[/OPENBOT_GUEST_SEALED_[0-9a-f]+/]
    lines = ENV.fetch("SERIAL_LINES").split("|")
    File.write(serial, lines.map { |line| "#{line}\r\n" }.join + "#{sealed}\r\n")
RUBY

QEMU_IMG = <<~'RUBY'
    case ARGV.first
    when "create", "convert" then File.write(ARGV.last, "qcow2")
    when "info" then puts "{}"
    end
RUBY

SEED = <<~'RUBY'
    File.write("seed.iso", "iso")
RUBY

def seal(dir, serial_lines)
    stubs = File.join(dir, "stubs")
    FileUtils.mkdir_p(stubs)
    { "qemu-system-aarch64" => QEMU, "qemu-img" => QEMU_IMG, "hdiutil" => SEED, "genisoimage" => SEED }.each do |name, body|
        File.write(File.join(stubs, name), "#!#{RbConfig.ruby}\n#{body}")
        File.chmod(0o755, File.join(stubs, name))
    end
    overlay = File.join(dir, "overlay")
    assets = File.join(overlay, "usr/lib/openbot-vnext-qemu")
    FileUtils.mkdir_p(assets)
    File.write(File.join(assets, "manifest.json"), JSON.generate(
        "recorderLoopbackPorts" => [], "guestDataLayout" => 1, "files" => {},
        "enableUnits" => ["engine.service", "host-share.service"]
    ))
    base = File.join(dir, "base.qcow2")
    File.write(base, "base")
    firmware = File.join(dir, "firmware.fd")
    File.write(firmware, "\0" * 64)
    output = File.join(dir, "out", "sealed.qcow2")
    FileUtils.mkdir_p(File.dirname(output))
    env = {
        "PATH" => "#{stubs}:#{ENV.fetch('PATH')}",
        "OPENBOT_SEAL_QEMU" => File.join(stubs, "qemu-system-aarch64"),
        "OPENBOT_SEAL_QEMU_IMG" => File.join(stubs, "qemu-img"),
        "OPENBOT_SEAL_FIRMWARE" => firmware,
        "SERIAL_LINES" => serial_lines.join("|")
    }
    out, status = Open3.capture2e(env, RbConfig.ruby, SEAL, base, overlay, output)
    [status.success?, out, File.exist?(output + ".json")]
end

USERS_OK = ["USER openbot-share-0 986", "USER openbot-share-1 987", "USER openbot-share-2 988",
            "USER openbot-share-3 989", "USER openbot-engine 991"].freeze
UNITS_OK = ["ENABLED engine.service enabled", "ENABLED host-share.service enabled"].freeze

failures = 0
check = lambda do |name, lines, sealed|
    Dir.mktmpdir("openbot-seal-test-") do |dir|
        passed, out, receipt = seal(dir, lines)
        if passed == sealed && receipt == sealed
            puts "PASS #{name}"
        else
            failures += 1
            puts "FAIL #{name}: exit #{passed ? 0 : 'non-zero'}, receipt #{receipt ? 'written' : 'none'}\n#{out}"
        end
    end
end

check.call("a guest with every user and every unit enabled is sealed", USERS_OK + UNITS_OK, true)
check.call("a guest without the openbot-engine user is not sealed", USERS_OK[0...-1] + ["USER openbot-engine "] + UNITS_OK, false)
check.call("a guest with one shared folder user, not one per slot, is not sealed",
           ["USER openbot-share 990", USERS_OK.last] + UNITS_OK, false)
check.call("a guest whose unit is not enabled is not sealed", USERS_OK + [UNITS_OK.first, "ENABLED host-share.service disabled"], false)
check.call("a guest that prints no unit line is not sealed", USERS_OK, false)
abort "#{failures} seal test(s) failed" unless failures.zero?
puts "seal tests passed"
