# What release-guest-test.rb refuses before it tests anything, through the script itself, with
# --image, --pins and --recipe (the last two refused when CI is set): a guest that is not the pinned image byte
# for byte, a pin whose Computer is not recipe.json's release, a Computer newer than the server, a
# server that is not a vX.Y.Z release. The pinned image goes on to the tests, which need root.
# Usage: ruby desktop/native-vnext/guest-image/release-guest-test.test.rb
require "digest"
require "json"
require "open3"
require "rbconfig"
require "tmpdir"

SCRIPT = File.join(__dir__, "release-guest-test.rb")
RECIPE = JSON.parse(File.read(File.join(__dir__, "recipe.json")))
REPOSITORY_RELEASE = RECIPE["stockComputer"]["release"]
failures = 0

Dir.mktmpdir("release-guest") do |root|
    image = File.join(root, "guest-amd64.qcow2")
    File.binwrite(image, "the pinned guest")
    other = File.join(root, "other.qcow2")
    File.binwrite(other, "another guest")
    pins = File.join(root, "pinned.json")
    recipe = File.join(root, "recipe.json")
    write = lambda do |computer, release|
        File.write(pins, JSON.generate("amd64" => { "sha256" => Digest::SHA256.file(image).hexdigest,
            "stockComputerRelease" => computer }))
        RECIPE["stockComputer"]["release"] = release
        File.write(recipe, JSON.generate(RECIPE))
    end
    run = lambda do |server, guest: image, computer: "v1.3.3", release: "v1.3.3", ci: nil, local: true|
        write.(computer, release)
        out, status = Open3.capture2e({ "CI" => ci }, RbConfig.ruby, SCRIPT, "--arch", "amd64", "--server", server,
            "--image", guest, *(local ? ["--pins", pins, "--recipe", recipe] : []))
        [out, status.success?]
    end
    expect = lambda do |name, result, pattern|
        out, = result
        ok = pattern.match?(out)
        failures += 1 unless ok
        puts "#{ok ? 'PASS' : 'FAIL'} #{name}"
        puts out.gsub(/^/, "    ") unless ok
    end

    expect.("a guest whose bytes are not the pinned image is refused", run.("v1.3.4", guest: other),
        /FAIL the guest \h{64} is not the amd64 image pinned\.json pins/)
    expect.("a pin whose Computer is not the recipe's release is refused", run.("v1.3.4", computer: "v1.3.2"),
        /FAIL the pinned amd64 guest carries Computer "v1\.3\.2", not the v1\.3\.3 recipe\.json names/)
    expect.("a Computer newer than the server is refused", run.("v1.3.2"),
        /FAIL the guest's Computer v1\.3\.3 is newer than the server v1\.3\.2/)
    expect.("a server that is not a vX.Y.Z release is refused", run.("main"),
        /FAIL the server "main" is not a vX\.Y\.Z release/)
    expect.("a recipe Computer that is not a vX.Y.Z release is refused", run.("v1.3.4", computer: "main", release: "main"),
        /FAIL recipe\.json's Computer "main" is not a vX\.Y\.Z release/)
    expect.("--pins and --recipe are refused when CI is set", run.("v1.3.4", ci: "true"),
        /FAIL --pins and --recipe are for local tests only/)
    # The repository's own pin and recipe, with a server of the recipe's release: this image is not the
    # pinned one (and until a Guest image run replaces them, the pin's Computer may not be the recipe's
    # either), so it never reaches the tests.
    expect.("when CI is set, an --image is still held to the repository's pinned.json", run.(REPOSITORY_RELEASE, ci: "true", local: false),
        /\AFAIL the (guest \h{64} is not the amd64 image pinned\.json pins|pinned amd64 guest carries Computer)/)
    green = run.("v1.3.4")
    expect.("the pinned guest, with the recipe's Computer and an older server's, goes on to the tests", green,
        /PASS the guest is the amd64 image pinned\.json pins \(\h{64}\), with Computer v1\.3\.3, for server v1\.3\.4/)
    expect.("the same Computer as the server's goes on to the tests", run.("v1.3.3"), /PASS the guest is the amd64 image/)
end

puts failures.zero? ? "release-guest-test tests passed" : "#{failures} release-guest-test tests failed"
exit(failures.zero? ? 0 : 1)
