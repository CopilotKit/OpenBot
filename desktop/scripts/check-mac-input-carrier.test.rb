# Tests that an approved Apple Silicon native input is used only when the network carrier its
# computer-vm/provenance.json records was built from the same qemu-egress source as the release
# commit (check-mac-input-carrier.rb), on a real git repository, and that runtime-mac in
# native-part-publish.yml runs it.
#
#   ruby desktop/scripts/check-mac-input-carrier.test.rb   (needs git)
require "fileutils"
require "json"
require "open3"
require "rbconfig"
require "tmpdir"
require "yaml"

CHECK = File.join(__dir__, "check-mac-input-carrier.rb")
WORKFLOW = File.expand_path("../../.github/workflows/native-part-publish.yml", __dir__)
CARRIER = "desktop/native-vnext/qemu-egress"
$failures = 0

def check(name, ok, detail = "")
    puts "#{ok ? 'PASS' : 'FAIL'} #{name}#{ok ? '' : " -- #{detail.to_s.lines.last(4).join.strip}"}"
    $failures += 1 unless ok
end

def git(repo, *args)
    out, status = Open3.capture2e("git", "-C", repo, *args)
    raise "git #{args.join(' ')}: #{out}" unless status.success?
    out.strip
end

def commit(repo, files, message)
    files.each do |path, text|
        FileUtils.mkdir_p(File.dirname(File.join(repo, path)))
        File.write(File.join(repo, path), text)
    end
    git(repo, "add", "-A")
    git(repo, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "commit", "-q", "-m", message)
    git(repo, "rev-parse", "HEAD")
end

# A Mac input whose provenance records `carrier_commit` (nil: no record of it).
def input_with(root, carrier_commit)
    input = File.join(root, "input-#{carrier_commit || 'none'}")
    FileUtils.mkdir_p(File.join(input, "computer-vm"))
    record = { "qemu" => "10.0.0" }
    record["qemu_egress"] = { "commit" => carrier_commit } if carrier_commit
    File.write(File.join(input, "computer-vm/provenance.json"), JSON.generate(record))
    input
end

def run_check(repo, input, release)
    out, status = Open3.capture2e(RbConfig.ruby, CHECK, "--repo", repo, "--input", input, "--release-commit", release)
    [status.success?, out]
end

Dir.mktmpdir("mac-input-carrier-") do |root|
    repo = File.join(root, "repo")
    FileUtils.mkdir_p(repo)
    git(repo, "init", "-q")
    input_commit = commit(repo, { "#{CARRIER}/addresses.go" => "package main // ranges v1\n", "README" => "a\n" }, "input")
    same_carrier = commit(repo, { "README" => "b\n" }, "release, carrier unchanged")
    new_carrier = commit(repo, { "#{CARRIER}/addresses.go" => "package main // ranges v2\n" }, "release, carrier changed")

    ok, out = run_check(repo, input_with(root, input_commit), same_carrier)
    check("an input whose recorded carrier source is the release commit's passes", ok && out.include?("same"), out)
    ok, out = run_check(repo, input_with(root, input_commit), new_carrier)
    check("an input whose recorded carrier was built before the carrier changed is refused",
          !ok && out.include?("not the release commit's"), out)
    ok, out = run_check(repo, input_with(root, "f" * 40), new_carrier)
    check("an input recording a commit this checkout does not have is refused", !ok && out.include?("not in this checkout"), out)
    ok, out = run_check(repo, input_with(root, nil), new_carrier)
    check("an input with no recorded carrier commit is refused", !ok && out.include?("records no qemu_egress commit"), out)
end

steps = Array(YAML.safe_load(File.read(WORKFLOW), aliases: true).dig("jobs", "runtime-mac", "steps"))
input = steps.index { |step| step["id"] == "native_input" }
carrier = steps.index { |step| step["run"].to_s.include?("check-mac-input-carrier.rb") }
build = steps.index { |step| step["run"].to_s.include?("build-native-runtime.rb") }
checkout = steps.find { |step| step["uses"].to_s.start_with?("actions/checkout@") }
check("runtime-mac checks the input's recorded carrier after preparing the input and before the build",
      input && carrier && build && input < carrier && carrier < build, [input, carrier, build].inspect)
check("runtime-mac checks out the history the carrier check reads", checkout&.dig("with", "fetch-depth") == 0, checkout.inspect)

abort "#{$failures} Mac input carrier test(s) FAILED" unless $failures.zero?
puts "Mac input carrier tests passed"
