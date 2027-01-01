# The unit program check (unit_programs.rb) on a stand-in image root holding the overlay's own engine
# units, named and declared as qemu-guest/build.rb installs them, enabled as systemctl enables them.
#   - the engine's root is filled at run time by openbot-engine-prepare.service: the build checks that
#     unit instead (in the image, pulled in by Requires=, ordered before the engine), and passes;
#   - without that prepare unit, not pulled in, or not ordered before the engine, the build fails;
#   - not enabled, or a root the overlay does not declare, or a declared root inside the image, fails;
#   - every other unit keeps the strict check: a program missing from the image fails.
# Usage: ruby desktop/native-vnext/guest-image/unit_programs.test.rb
require "fileutils"
require "json"
require "tmpdir"
require_relative "unit_programs"

QEMU_GUEST = File.expand_path("../qemu-guest", __dir__)
SYSTEM = "etc/systemd/system"
MANIFEST = "usr/lib/openbot-vnext-qemu/manifest.json"
failures = 0

# The image root: the four engine units, python3 and engine-prepare.py, the engine enabled, and the
# manifest's declaration (build.rb's RUNTIME_ROOTS) unless `declare` is false.
def image(root, declare: true, enable: true, edit: {}, declared_root: "/run/openbot-engine/root")
    FileUtils.mkdir_p(File.join(root, SYSTEM, "multi-user.target.wants"))
    %w[engine engine-rules engine-prepare engine-settle].each do |name|
        text = File.read(File.join(QEMU_GUEST, "#{name}.service"))
        edit.fetch(name, []).each { |from, to| text = text.gsub(from, to) }
        File.write(File.join(root, SYSTEM, "openbot-#{name}.service"), text) unless text.empty?
    end
    %w[usr/bin/python3 usr/lib/openbot-vnext-qemu/engine-prepare.py].each do |path|
        FileUtils.mkdir_p(File.dirname(File.join(root, path)))
        File.write(File.join(root, path), "")
    end
    if enable
        %w[openbot-engine.service openbot-engine-rules.service].each do |unit|
            File.symlink("/#{SYSTEM}/#{unit}", File.join(root, SYSTEM, "multi-user.target.wants", unit))
        end
    end
    manifest = { "files" => {} }
    if declare
        manifest["runtimeRoots"] = { "openbot-engine.service" =>
            { "root" => declared_root, "preparedBy" => "openbot-engine-prepare.service" } }
    end
    FileUtils.mkdir_p(File.dirname(File.join(root, MANIFEST)))
    File.write(File.join(root, MANIFEST), JSON.generate(manifest))
end

check = lambda do |name, want, **options|
    Dir.mktmpdir("unit-programs") do |root|
        image(root, **options)
        problems = UnitPrograms.problems(root)
        ok = want.nil? ? problems.empty? : problems.any? { |problem| want.match?(problem) }
        failures += 1 unless ok
        puts "#{ok ? 'PASS' : 'FAIL'} #{name}"
        puts problems.map { |problem| "    #{problem}" } unless ok
    end
end

check.("the engine, whose root its prepare unit fills at run time, passes through that unit", nil)
check.("without its prepare unit, the engine fails", /openbot-engine-prepare\.service.*not in the image/,
    edit: { "engine-prepare" => [[/\A[\s\S]*\z/, ""]] })
check.("a prepare unit the engine does not require fails", /does not require openbot-engine-prepare\.service/,
    edit: { "engine" => [["Requires=openbot-engine-rules.service openbot-engine-prepare.service", "Requires=openbot-engine-rules.service\nWants=openbot-engine-prepare.service"]] })
check.("a prepare unit not ordered before the engine fails", /not ordered before openbot-engine\.service/,
    edit: { "engine" => [["After=openbot-engine-rules.service openbot-engine-prepare.service", "After=openbot-engine-rules.service"]] })
check.("an engine that is not enabled fails", /openbot-engine\.service is not enabled/, enable: false)
check.("a root the overlay does not declare keeps the strict check", /openbot-engine\.service runs \/usr\/bin\/env, which the image does not have/,
    declare: false)
check.("a declared root other than the unit's own fails", /RootDirectory=\/run\/elsewhere is not the root the overlay declares/,
    edit: { "engine" => [["RootDirectory=/run/openbot-engine/root", "RootDirectory=/run/elsewhere"]] })
check.("a declared root in the image itself keeps the strict check", /\/opt\/engine is not under \/run\//,
    declared_root: "/opt/engine", edit: { "engine" => [["RootDirectory=/run/openbot-engine/root", "RootDirectory=/opt/engine"]] })
check.("a program missing from the image fails elsewhere as before", /openbot-engine-rules\.service runs \/usr\/bin\/python9/,
    edit: { "engine-rules" => [["/usr/bin/python3", "/usr/bin/python9"]] })
check.("a step the prepare unit runs on a missing program fails", /openbot-engine-prepare\.service runs \/usr\/bin\/python9/,
    edit: { "engine-prepare" => [["/usr/bin/python3", "/usr/bin/python9"]] })

puts failures.zero? ? "unit program tests passed" : "#{failures} unit program tests failed"
exit(failures.zero? ? 0 : 1)
