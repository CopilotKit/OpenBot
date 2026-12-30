# Tests that an approved Apple Silicon native input is used only when the network carrier its
# computer-vm/provenance.json records was built from the same qemu-egress source as the release
# commit (check-mac-input-carrier.rb), on a real git repository, and that runtime-mac in
# native-part-publish.yml runs it.
#
#   ruby desktop/scripts/check-mac-input-carrier.test.rb   (needs git)
require "digest"
require "fileutils"
require "json"
require "open3"
require "rbconfig"
require "tmpdir"
require "yaml"

CHECK = File.join(__dir__, "check-mac-input-carrier.rb")
WORKFLOW = File.expand_path("../../.github/workflows/native-part-publish.yml", __dir__)
CARRIER = "desktop/native-vnext/qemu-egress"
HELPER = "desktop/native-vnext/operator-license.ts"
HELPER_BUILD = "desktop/scripts/build-native-operator-license.rb"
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

NEW_HELPER_BYTES = "// operator-license.mjs, accepts local_evaluation\n"
OLD_HELPER_BYTES = "// operator-license.mjs, accepts no purpose\n"
MARKERS = {
    "computer-vm/guest-policy-runtime" => "stock-qemu-egress-v1\n",
    "computer-vm/recorder-runtime" => "recorder-vnext-trajectory-v1\n",
}.freeze
require_relative "native_input_sources"
INTELLIGENCE = "a1" * 20
OLD_INTELLIGENCE = "be3497456c" + "0" * 30
BACKEND_RECORD = { "commit" => "b1fe7c9643" + "0" * 30, "contains" => NativeInputSources::BACKEND.keys }.freeze
FINGERPRINTS = "6d3111dcbd850650a678fbe8de5502647c419986"

# A Mac input as the workflow unpacks it: stage-spec.json naming `source_sha` beside the resource
# tree, whose provenance records `carrier_commit` (nil: no record of it) and the licence helper's
# build (`helper_commit`, nil: no record; `recorded` the sha256 it records, by default the shipped
# helper's). `helper` is the shipped helper's bytes; `markers` the policy markers it carries.
# `intelligence` is the Intelligence commit manifest.json records for the Intelligence-built
# programs (nil: no record of it). `backend` is the server's record in provenance.json (nil: no
# record of it).
$inputs = 0
def input_with(root, carrier_commit, helper_commit = carrier_commit, helper: NEW_HELPER_BYTES, recorded: nil,
               source_sha: helper_commit, markers: MARKERS, intelligence: INTELLIGENCE,
               backend: BACKEND_RECORD)
    unpacked = File.join(root, "input-#{$inputs += 1}")
    input = File.join(unpacked, "openbot-native")
    FileUtils.mkdir_p(File.join(input, "computer-vm"))
    FileUtils.mkdir_p(File.join(input, "intelligence/bin"))
    File.write(File.join(input, "intelligence/bin/operator-license.mjs"), helper)
    markers.each { |path, bytes| File.write(File.join(input, path), bytes) }
    manifest = { "version" => 1, "target" => "aarch64-apple-darwin", "provider" => "embedded-postgres",
                 "files" => { "intelligence/bin/intelligence-api" => { "executable" => true, "sha256" => "0" * 64 } } }
    manifest["intelligence_commit"] = intelligence if intelligence
    File.write(File.join(input, "manifest.json"), JSON.generate(manifest))
    record = { "qemu" => "10.0.0" }
    record["qemu_egress"] = { "commit" => carrier_commit } if carrier_commit
    record["backend"] = backend if backend
    if helper_commit
        record["operator_license"] = { "path" => "intelligence/bin/operator-license.mjs", "commit" => helper_commit,
                                       "intelligence_commit" => INTELLIGENCE,
                                       "sha256" => recorded || Digest::SHA256.hexdigest(helper) }
    end
    File.write(File.join(input, "computer-vm/provenance.json"), JSON.generate(record))
    spec = { "target" => "aarch64-apple-darwin", "bundled_resources" => "openbot-native" }
    spec["source_sha"] = source_sha if source_sha
    File.write(File.join(unpacked, "stage-spec.json"), JSON.generate(spec))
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
    input_commit = commit(repo, { "#{CARRIER}/addresses.go" => "package main // ranges v1\n", "README" => "a\n",
                                  HELPER => "// accepts no purpose\n", HELPER_BUILD => "PIN = \"a\"\n" }, "input")
    same_carrier = commit(repo, { "README" => "b\n" }, "release, carrier unchanged")
    new_carrier = commit(repo, { "#{CARRIER}/addresses.go" => "package main // ranges v2\n" }, "release, carrier changed")
    new_helper = commit(repo, { HELPER => "// accepts local_evaluation\n" }, "release, licence helper changed")
    new_pin = commit(repo, { HELPER_BUILD => "PIN = \"b\"\n" }, "release, helper's verifier pin changed")

    ok, out = run_check(repo, input_with(root, input_commit), same_carrier)
    check("an input whose recorded carrier source is the release commit's passes", ok && out.include?("same"), out)
    ok, out = run_check(repo, input_with(root, input_commit), new_carrier)
    check("an input whose recorded carrier was built before the carrier changed is refused",
          !ok && out.include?("not the release commit's"), out)
    ok, out = run_check(repo, input_with(root, "f" * 40), new_carrier)
    check("an input recording a commit this checkout does not have is refused", !ok && out.include?("not in this checkout"), out)
    ok, out = run_check(repo, input_with(root, nil), new_carrier)
    check("an input with no recorded carrier commit is refused", !ok && out.include?("records no qemu_egress commit"), out)

    # The licence helper (intelligence/bin/operator-license.mjs): the shipped bytes are the ones
    # provenance.json records, built at a commit whose helper source is the release commit's.
    ok, out = run_check(repo, input_with(root, new_carrier, new_carrier), new_carrier)
    check("an input whose every part was built from the release commit's sources passes",
          ok && out.include?("built from the release commit's sources"), out)
    ok, out = run_check(repo, input_with(root, new_carrier, nil, helper: OLD_HELPER_BYTES, source_sha: new_carrier), new_carrier)
    check("an old helper with a stage-spec.json naming the release commit, and no helper record, is refused",
          !ok && out.include?("records no operator_license"), out)
    ok, out = run_check(repo, input_with(root, new_carrier, new_carrier, helper: OLD_HELPER_BYTES,
                                         recorded: Digest::SHA256.hexdigest(NEW_HELPER_BYTES)), new_carrier)
    check("an old helper under a record of the release commit's build is refused",
          !ok && out.include?("not the helper its provenance records"), out)
    ok, out = run_check(repo, input_with(root, new_carrier, input_commit, source_sha: new_helper), new_helper)
    check("a helper recorded as built from an older helper source is refused",
          !ok && out.include?(HELPER) && out.include?("not the release commit's"), out)
    ok, out = run_check(repo, input_with(root, new_helper, new_helper), new_pin)
    check("a helper recorded as built against another verifier pin is refused",
          !ok && out.include?(HELPER_BUILD), out)

    # The Intelligence-built programs: recorded at the commit the licence helper was built with,
    # never another one and never unrecorded.
    ok, out = run_check(repo, input_with(root, new_carrier, new_carrier, intelligence: OLD_INTELLIGENCE), new_carrier)
    check("an input whose intelligence-api is recorded from an older Intelligence commit is refused",
          !ok && out.include?("manifest.json") && out.include?(OLD_INTELLIGENCE[0, 12]), out)
    ok, out = run_check(repo, input_with(root, new_carrier, new_carrier, intelligence: nil), new_carrier)
    check("an input whose manifest records no Intelligence commit is refused",
          !ok && out.include?("manifest.json"), out)
    ok, out = run_check(repo, input_with(root, new_carrier, new_carrier), new_carrier)
    check("an input whose every Intelligence part is from one commit passes",
          ok && out.include?("one Intelligence commit"), out)

    # The server (openbot/bin/openbot): provenance.json records its backend commit and that it
    # contains every commit NativeInputSources::BACKEND lists.
    ok, out = run_check(repo, input_with(root, new_carrier, new_carrier, backend: nil), new_carrier)
    check("an input whose provenance records no backend commit is refused",
          !ok && out.include?("records no backend commit"), out)
    ok, out = run_check(repo, input_with(root, new_carrier, new_carrier,
                                         backend: BACKEND_RECORD.merge("contains" => BACKEND_RECORD["contains"] - [FINGERPRINTS])), new_carrier)
    check("an input whose backend record lacks the fingerprint commit is refused",
          !ok && out.include?(FINGERPRINTS[0, 12]), out)
    ok, out = run_check(repo, input_with(root, new_carrier, new_carrier), new_carrier)
    check("an input whose backend record contains every required commit passes",
          ok && out.include?("server's backend commit"), out)

    # The policy markers are the release commit's (native_runtime_shipping.rb), never an old input's.
    ok, out = run_check(repo, input_with(root, new_carrier, new_carrier,
                                         markers: MARKERS.merge("computer-vm/guest-policy-runtime" => "stock-qemu-egress-v0\n")), new_carrier)
    check("an input with another guest policy marker is refused", !ok && out.include?("guest-policy-runtime"), out)
    ok, out = run_check(repo, input_with(root, new_carrier, new_carrier,
                                         markers: MARKERS.reject { |path, _| path.end_with?("recorder-runtime") }), new_carrier)
    check("an input without the Recorder marker is refused", !ok && out.include?("recorder-runtime"), out)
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
