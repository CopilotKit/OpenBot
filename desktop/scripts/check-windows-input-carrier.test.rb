# Tests that a prebuilt Windows native input is used only when the network carrier it carries was
# built from the same qemu-egress source as the release commit (check-windows-input-carrier.rb), on a
# real git repository, and that both Windows runtime builds in native-part-publish.yml run it.
#
#   ruby desktop/scripts/check-windows-input-carrier.test.rb   (needs git)
require "fileutils"
require "open3"
require "rbconfig"
require "tmpdir"
require "yaml"

CHECK = File.join(__dir__, "check-windows-input-carrier.rb")
WORKFLOW = File.expand_path("../../.github/workflows/native-part-publish.yml", __dir__)
CARRIER = "desktop/native-vnext/qemu-egress"
HELPER = "desktop/native-vnext/operator-license.ts"
SOURCE_PINS = "desktop/scripts/archive-native-windows-sources.rb"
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

def run_check(repo, source, release)
    out, status = Open3.capture2e(RbConfig.ruby, CHECK, "--repo", repo, "--source-sha", source, "--release-commit", release)
    [status.success?, out]
end

Dir.mktmpdir("windows-input-carrier-") do |repo|
    git(repo, "init", "-q")
    input_commit = commit(repo, { "#{CARRIER}/addresses.go" => "package main // ranges v1\n", "README" => "a\n",
                                  HELPER => "// accepts no purpose\n", SOURCE_PINS => "INTELLIGENCE = \"a\"\n" }, "input")
    same_carrier = commit(repo, { "README" => "b\n" }, "release, carrier unchanged")
    new_helper = commit(repo, { HELPER => "// accepts local_evaluation\n" }, "release, licence helper changed")
    new_pins = commit(repo, { SOURCE_PINS => "INTELLIGENCE = \"b\"\n" }, "release, pinned Intelligence commit changed")

    ok, out = run_check(repo, input_commit, same_carrier)
    check("an input whose carrier source is the release commit's passes", ok && out.include?("same"), out)
    ok, out = run_check(repo, input_commit, same_carrier)
    check("an input whose every part was built from the release commit's sources passes",
          ok && out.include?("built from the release commit's sources"), out)
    ok, out = run_check(repo, input_commit, new_helper)
    check("an input whose licence helper was built from an older helper is refused",
          !ok && out.include?(HELPER) && out.include?("not the release commit's"), out)
    ok, out = run_check(repo, new_helper, new_pins)
    check("an input built from other pinned dependency commits is refused", !ok && out.include?(SOURCE_PINS), out)
    new_carrier = commit(repo, { "#{CARRIER}/addresses.go" => "package main // ranges v2\n" }, "release, carrier changed")
    ok, out = run_check(repo, input_commit, new_carrier)
    check("an input built before the carrier changed is refused", !ok && out.include?("not the release commit's"), out)
    ok, out = run_check(repo, "f" * 40, new_carrier)
    check("an input from a commit this checkout does not have is refused", !ok && out.include?("not in this checkout"), out)
    ok, out = run_check(repo, "not-a-commit", new_carrier)
    check("a source commit that is not 40 hex is refused", !ok, out)
end

jobs = YAML.safe_load(File.read(WORKFLOW), aliases: true).fetch("jobs")
%w[runtime-windows-stage runtime-windows].each do |job|
    steps = Array(jobs.dig(job, "steps"))
    input = steps.index { |step| step["id"] == "native_input" }
    carrier = steps.index { |step| step["run"].to_s.include?("check-windows-input-carrier.rb") }
    build = steps.index { |step| step["run"].to_s.include?("build-native-runtime.rb") }
    checkout = steps.find { |step| step["uses"].to_s.start_with?("actions/checkout@") }
    check("#{job} checks the input's carrier source after preparing the input and before the build",
          input && carrier && build && input < carrier && carrier < build, [input, carrier, build].inspect)
    check("#{job} checks out the history the carrier check reads", checkout&.dig("with", "fetch-depth") == 0, checkout.inspect)
end

abort "#{$failures} Windows input carrier test(s) FAILED" unless $failures.zero?
puts "Windows input carrier tests passed"
