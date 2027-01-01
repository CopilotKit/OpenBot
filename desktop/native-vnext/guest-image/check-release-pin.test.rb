# The release pin check, through check-release-pin.rb itself, in a copy of the files it reads: the
# guest's Computer is recipe.json's stockComputer.release, a vX.Y.Z tag.
#   --branch-kind main: backend-images.env names `main` (or that same release), and the recipe's
#     release is not older than the latest published release.
#   --branch-kind release, or no kind, or an unknown one: backend-images.env names a vX.Y.Z, and the
#     recipe's release is not newer than it. An earlier published release's Computer is accepted.
# And build-image.rb refuses a recipe whose release is not vX.Y.Z before it builds anything.
# The pin cases run with --local (and --latest-release), which leave out the lookups on GitHub and in
# the registry; both are refused when CI is set.
# Usage: ruby desktop/native-vnext/guest-image/check-release-pin.test.rb
require "fileutils"
require "json"
require "open3"
require "rbconfig"
require "tmpdir"

GUEST_IMAGE = __dir__
failures = 0

def expect(name, ok, output)
    puts "#{ok ? 'PASS' : 'FAIL'} #{name}"
    puts output.gsub(/^/, "    ") unless ok
    ok
end

Dir.mktmpdir("release-pin") do |root|
    guest_image = File.join(root, "desktop/native-vnext/guest-image")
    qemu_guest = File.join(root, "desktop/native-vnext/qemu-guest")
    FileUtils.mkdir_p([guest_image, qemu_guest])
    FileUtils.cp(File.join(GUEST_IMAGE, "check-release-pin.rb"), guest_image)
    FileUtils.cp(File.join(GUEST_IMAGE, "build-image.rb"), guest_image)
    FileUtils.cp(File.join(GUEST_IMAGE, "unit_programs.rb"), guest_image)
    FileUtils.cp(File.join(GUEST_IMAGE, "share_agent_version.rb"), guest_image)
    FileUtils.cp(File.join(GUEST_IMAGE, "../qemu-guest/build.rb"), qemu_guest)
    recipe = JSON.parse(File.read(File.join(GUEST_IMAGE, "recipe.json")))
    write_recipe = lambda do |pin|
        recipe["stockComputer"]["release"] = pin
        File.write(File.join(guest_image, "recipe.json"), JSON.generate(recipe))
    end

    # kind: nil passes no --branch-kind at all; latest: nil passes no --latest-release.
    run = lambda do |backend, kind, pin: "v1.3.3", latest: nil, ci: nil|
        write_recipe.call(pin)
        File.write(File.join(root, "backend-images.env"), "# images\nOPENBOT_BACKEND_TAG=#{backend}\n")
        flags = (kind ? ["--branch-kind", kind] : []) + (latest ? ["--latest-release", latest] : [])
        Open3.capture2e({ "CI" => ci }, RbConfig.ruby, File.join(guest_image, "check-release-pin.rb"), *flags, "--local")
    end
    check = lambda do |name, passes, (output, status), includes: nil|
        ok = passes ? status.success? : !status.success? && (includes.nil? || output.include?(includes))
        expect(name, ok, output)
    end

    {
        "main: backend-images.env main, recipe v1.3.3, latest published v1.3.3: passes" =>
            [true, run.call("main", "main", latest: "v1.3.3")],
        "main: recipe v1.3.3, latest published v1.3.2: passes" =>
            [true, run.call("main", "main", latest: "v1.3.2")],
        "main: recipe v1.3.3 older than the latest published v1.3.4: refused" =>
            [false, run.call("main", "main", latest: "v1.3.4"), "older than the latest published release v1.3.4"],
        "main: backend-images.env names the recipe's v1.3.3: passes" =>
            [true, run.call("v1.3.3", "main", latest: "v1.3.3")],
        "main: backend-images.env names another release: refused" =>
            [false, run.call("v1.3.2", "main")],
        "release v1.3.4 with the guest of the published v1.3.3: passes" =>
            [true, run.call("v1.3.4", "release")],
        "release v1.3.3 with the guest of v1.3.3: passes" =>
            [true, run.call("v1.3.3", "release")],
        "release v1.3.2 with a guest of the newer v1.3.3: refused" =>
            [false, run.call("v1.3.2", "release"), "newer than this release, v1.3.2"],
        "release: backend-images.env names main: refused" =>
            [false, run.call("main", "release"), "a release pins its own vX.Y.Z"],
        "no --branch-kind gets the release check: backend-images.env main refused" =>
            [false, run.call("main", nil), "a release pins its own vX.Y.Z"],
        "an unknown --branch-kind gets the release check: backend-images.env main refused" =>
            [false, run.call("main", "staging"), "a release pins its own vX.Y.Z"],
        "no --branch-kind, release v1.3.4 with the guest of v1.3.3: passes" =>
            [true, run.call("v1.3.4", nil)],
        "--local is refused when CI is set" =>
            [false, run.call("main", "main", ci: "true"), "refused when CI is set"],
        "--latest-release is refused when CI is set" =>
            [false, run.call("main", "main", latest: "v1.3.3", ci: "true"), "refused when CI is set"],
    }.each do |name, (passes, result, includes)|
        failures += 1 unless check.call(name, passes, result, includes: includes)
    end
    ["main", nil, "release"].each do |kind|
        failures += 1 unless check.call("a recipe that pins main is refused (--branch-kind #{kind.inspect})", false,
                                        run.call("main", kind, pin: "main"), includes: "not a vX.Y.Z release")
    end

    # build-image.rb refuses the same recipe before anything else, root or not.
    write_recipe.call("main")
    output, status = Open3.capture2e(RbConfig.ruby, File.join(guest_image, "build-image.rb"), "--arch", "arm64",
                                     "--overlay", root, "--out", File.join(root, "never-made"))
    failures += 1 unless expect("build-image.rb refuses a recipe that pins main",
                                !status.success? && output.include?("not a vX.Y.Z release") &&
                                !File.exist?(File.join(root, "never-made")), output)
end

exit(failures.zero? ? 0 : 1)
