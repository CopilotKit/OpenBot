# Builds the split-data guest overlay with build.rb, as the seal takes it, and checks that every
# engine file is in it, at its place and mode, listed in the manifest, and that the manifest asks the
# seal to enable the engine's units. Needs the LLVM build.rb needs.
#
#     ruby desktop/native-vnext/qemu-guest/build-test.rb
require "digest"
require "fileutils"
require "json"
require "minitest/autorun"
require "open3"
require "rbconfig"
require "tmpdir"

class GuestOverlayEngineTest < Minitest::Test
    HERE = __dir__
    ASSETS = "usr/lib/openbot-vnext-qemu"
    # source file => [path in the guest, mode]
    ENGINE = {
        "engine-prepare.py" => ["#{ASSETS}/engine-prepare.py", 0o755],
        "engine.service" => ["etc/systemd/system/openbot-engine.service", 0o644],
        "engine-rules.service" => ["etc/systemd/system/openbot-engine-rules.service", 0o644],
        "engine-prepare.service" => ["etc/systemd/system/openbot-engine-prepare.service", 0o644],
        "engine-settle.service" => ["etc/systemd/system/openbot-engine-settle.service", 0o644],
        "engine.sysusers" => ["usr/lib/sysusers.d/openbot-engine.conf", 0o644],
        "engine.tmpfiles" => ["usr/lib/tmpfiles.d/openbot-engine.conf", 0o644]
    }.freeze
    ENABLED = %w[openbot-engine-rules.service openbot-engine.service].freeze

    # One build for every test.
    def build
        @@build ||= begin
            parent = Dir.mktmpdir("openbot-guest-test-")
            output = File.join(parent, "overlay")
            log, status = Open3.capture2e(RbConfig.ruby, File.join(HERE, "build.rb"), output, "--split-data")
            assert status.success?, "build.rb failed:\n#{log}"
            Minitest.after_run { FileUtils.rm_rf(parent) }
            [output, JSON.parse(File.read(File.join(output, ASSETS, "manifest.json")))]
        end
    end

    def test_the_overlay_carries_every_engine_file
        output, manifest = build
        ENGINE.each do |source, (path, mode)|
            installed = File.join(output, path)
            assert File.file?(installed), "missing #{path}"
            assert_equal File.binread(File.join(HERE, source)), File.binread(installed), "#{path} differs from #{source}"
            assert_equal mode, File.stat(installed).mode & 0o777, "#{path} mode"
            assert_equal Digest::SHA256.file(installed).hexdigest, manifest.fetch("files")[path], "#{path} not in the manifest"
        end
    end

    def test_the_seal_enables_the_engine_units_and_applies_its_users_and_folders
        _, manifest = build
        ENABLED.each { |unit| assert_includes manifest.fetch("enableUnits", []), unit }
        assert_includes manifest.fetch("tmpfiles", []), "/usr/lib/tmpfiles.d/openbot-engine.conf"
    end

    # The Computer's unit has no CAP_NET_RAW in its bounding set, so no file capability can give it
    # back, and `ping` uses an unprivileged ICMP socket that the group range allows for gid 1001.
    def test_the_computer_has_no_raw_network_capability_and_ping_uses_icmp_sockets
        output, manifest = build
        dropin = File.read(File.join(output, "etc/systemd/system/openbot-managed-computer.service.d/20-vnext-guest-policy.conf"))
        bounding = dropin.lines.grep(/\ACapabilityBoundingSet=/)
        assert_equal "CapabilityBoundingSet=", bounding.first.chomp
        bounding.drop(1).each { |line| refute_match(/CAP_NET_RAW/, line) }
        sysctl = "usr/lib/sysctl.d/60-openbot-ping.conf"
        assert_equal "net.ipv4.ping_group_range = 1001 1001\n", File.read(File.join(output, sysctl))
        assert manifest.fetch("files").key?(sysctl), "#{sysctl} not in the manifest"
    end

    # networkd removed the uplink's rule 12100 as foreign when it started after the uplink unit
    # (24 Dec 2026), and the Computer had no internet. networkd leaves foreign rules alone, the uplink
    # starts after networkd without requiring it, and the uplink fails when the rule is gone.
    def test_networkd_keeps_the_uplink_rule
        output, manifest = build
        conf = "etc/systemd/networkd.conf.d/10-openbot-uplink.conf"
        assert_match(/^\[Network\]\nManageForeignRoutingPolicyRules=no$/, File.read(File.join(output, conf)))
        assert manifest.fetch("files").key?(conf), "#{conf} not in the manifest"
        unit = File.read(File.join(output, "etc/systemd/system/openbot-vnext-private-uplink.service"))
        assert_includes unit.lines.map(&:chomp), "After=systemd-networkd.service"
        refute_match(/^(Requires|Wants|BindsTo|Requisite)=.*systemd-networkd/, unit)
        # UDP and ICMP get their first route in table 121, after the main table (which has no default).
        assert_includes unit, "ExecStart=/usr/sbin/ip -4 rule add priority 32800 ipproto udp lookup 121\n"
        assert_includes unit, "ExecStart=/usr/sbin/ip -4 rule add priority 32801 ipproto icmp lookup 121\n"
        refute_match(/route (add|replace) default(?!.*table 121)(?!.*metric 4242)/, unit)
        last = unit.lines.grep(/\AExecStart=/).last
        assert_includes last, "ip -4 rule list priority 12100 fwmark 0x4f42 table 121"
        assert_includes last, "ip -4 route show table 121 default"
        assert_includes last, "exit 1"
    end

    # The guest asked its Computer for about 10 s only, so a slow one never got to report ready
    # (30 Dec 2026, Windows). It asks for as long as Desktop waits for a boot, at an even pace.
    def test_the_ready_report_waits_for_the_computer_as_long_as_desktop_does
        source = File.read(File.join(HERE, "../../src-tauri/src/native_vnext_process_windows.rs"))
        limit = Integer(source[/^pub const FIRST_BOOT_LIMIT: Duration = Duration::from_secs\((\d+)\);$/, 1])
        unit = File.read(File.join(HERE, "guest-ready.service"))
        waits = Integer(unit[/ --retry-max-time (\d+) /, 1])
        assert_operator waits, :>=, limit
        assert_operator Integer(unit[/ --retry (\d+) /, 1]) * Integer(unit[/ --retry-delay (\d+) /, 1]), :>=, waits
        assert_operator Integer(unit[/^TimeoutStartSec=(\d+)s$/, 1]), :>, waits
    end
end
