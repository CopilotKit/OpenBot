# Every absolute program an OpenBot unit runs must exist in the image (build-image.rb, step 4).
#
# One exception, declared by the overlay: a unit whose RootDirectory= is a root that another unit
# fills at run time (the overlay manifest's runtimeRoots, from qemu-guest/build.rb). Such a root is
# empty in the image, so its programs cannot be checked here. The build checks the unit that fills
# it instead: that unit is in the image, the unit requires it (so a failed fill stops the unit) and
# is ordered after it, and the unit is enabled. The fill itself refuses to finish when a program
# the unit runs is missing from the filled root (engine-prepare.py, check_programs). A declared root
# must be under /run/, never a folder of the image, and must be the unit's own RootDirectory=.
# Every other unit, the filling unit's own steps and any "+" step keep the strict check.
# unit_programs.test.rb runs it on a copy of the overlay's own units.
require "json"

module UnitPrograms
    UNIT_GLOB = "etc/systemd/system/{openbot*,openbot-managed-computer.service.d/*}"
    MANIFEST = "usr/lib/openbot-vnext-qemu/manifest.json"
    SYSTEM = "etc/systemd/system"

    # The words a directive lists in a unit's text, over every line that sets it.
    def self.listed(text, key)
        text.scan(/^#{Regexp.escape(key)}=(.*)$/).flatten.flat_map(&:split)
    end

    # Enabled: systemctl enable linked it into some target's .wants or .requires folder.
    def self.enabled?(root, unit)
        Dir.glob(File.join(root, SYSTEM, "*.{wants,requires}", unit)).any? { |link| File.symlink?(link) }
    end

    # The problems of a unit whose root a declared unit fills at run time; empty when it is filled
    # before it starts and cannot start without it.
    def self.runtime_root_problems(root, unit, text, declared)
        problems = []
        directory = text[/^RootDirectory=(.+)$/, 1].to_s.strip
        unless declared["root"] == directory
            return ["#{unit}: RootDirectory=#{directory} is not the root the overlay declares (#{declared['root']})."]
        end
        unless directory.start_with?("/run/") && !directory.split("/").include?("..")
            return ["#{unit}: its declared root #{directory} is not under /run/, so the image must hold its programs."]
        end
        filler = declared["preparedBy"].to_s
        filler_file = File.join(root, SYSTEM, filler)
        return ["#{unit}: #{filler}, which fills its root, is not in the image."] unless filler.end_with?(".service") && File.file?(filler_file)
        filler_text = File.read(filler_file)
        problems << "#{unit} does not require #{filler}, which fills its root." unless listed(text, "Requires").include?(filler)
        unless listed(text, "After").include?(filler) || listed(filler_text, "Before").include?(unit)
            problems << "#{filler} is not ordered before #{unit}, whose root it fills."
        end
        problems << "#{unit} is not enabled." unless enabled?(root, unit)
        problems
    end

    # The problems in the image at ROOT, one sentence each; empty when every program is there.
    def self.problems(root)
        manifest_file = File.join(root, MANIFEST)
        runtime_roots = File.file?(manifest_file) ? JSON.parse(File.read(manifest_file)).fetch("runtimeRoots", {}) : {}
        unit_files = Dir.glob(File.join(root, UNIT_GLOB)).select { |p| File.file?(p) }
        main_of = ->(unit) { unit.end_with?(".d/" + File.basename(unit)) ? unit.sub(%r{\.d/[^/]+\z}, "") : unit }
        unit_root = lambda do |unit|
            main = main_of.(unit)
            directory = File.file?(main) ? File.read(main)[/^RootDirectory=(.+)$/, 1] : nil
            directory ? File.join(root, directory) : root
        end
        problems = []
        filled = {}
        runtime_roots.each do |unit, declared|
            main = File.join(root, SYSTEM, unit)
            unless File.file?(main)
                problems << "The overlay declares a runtime root for #{unit}, which is not in the image."
                next
            end
            found = runtime_root_problems(root, unit, File.read(main), declared)
            problems.concat(found)
            filled[main] = true if found.empty?
        end
        unit_files.sort.each do |unit|
            File.readlines(unit).grep(/\AExec[A-Za-z]*=/).each do |line|
                command = line.split("=", 2).last
                prefix = command[/\A[-+@!:|]*/]
                program = command.delete_prefix(prefix).split.first
                next unless program&.start_with?("/")
                # "+" runs on the guest itself; otherwise a unit with RootDirectory= runs inside that root.
                guest = prefix.include?("+")
                # A root filled at run time: its unit checked above, its programs by the fill.
                next if !guest && filled[main_of.(unit)]
                base = guest ? root : unit_root.(unit)
                resolved = File.join(base, program)
                resolved = File.join(base, File.readlink(resolved)) while File.symlink?(resolved) && File.readlink(resolved).start_with?("/")
                problems << "#{File.basename(unit)} runs #{program}, which the image does not have." unless File.exist?(resolved)
            end
        end
        problems
    end
end
