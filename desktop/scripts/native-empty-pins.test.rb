# Tests that an empty pin refuses to publish, running native-part-publish.yml's own step "The guest
# is the build's own, and the one the repository pins" with a guest/pinned.json entry naming no Guest
# image run (workflowRun null, as the checked-in file has today), another run, or no sha256.
# The step runs under bash in a scratch directory, with no network.
#
#   ruby desktop/scripts/native-empty-pins.test.rb
require "digest"
require "fileutils"
require "json"
require "open3"
require "tmpdir"
require "yaml"

WORKFLOW = ENV["NATIVE_PART_PUBLISH_WORKFLOW"] || File.expand_path("../../.github/workflows/native-part-publish.yml", __dir__)
$failures = 0

def check(name, ok, detail = "")
    puts "#{ok ? 'PASS' : 'FAIL'} #{name}#{ok ? '' : " -- #{detail.to_s.lines.last(3).join.strip}"}"
    $failures += 1 unless ok
end

steps = YAML.safe_load(File.read(WORKFLOW), aliases: true).fetch("jobs").values.flat_map { |job| Array(job["steps"]) }
guest = steps.find { |step| step["name"] == "The guest is the build's own, and the one the repository pins" }

def in_tree(files)
    Dir.mktmpdir("native-empty-pins-") do |dir|
        files.each do |path, text|
            FileUtils.mkdir_p(File.dirname(File.join(dir, path)))
            File.binwrite(File.join(dir, path), text)
        end
        FileUtils.mkdir_p(File.join(dir, "tmp"))
        yield dir
    end
end

RUN_ID = 4242
IMAGE = "guest image bytes"
SHA = Digest::SHA256.hexdigest(IMAGE)
guest_run = lambda do |pin|
    receipt = { "sha256" => SHA, "manifestSha256" => "m" * 64, "workflowRun" => { "runId" => RUN_ID } }
    files = {
        "tmp/guest-run/guest-arm64.qcow2" => IMAGE,
        "tmp/guest-run/guest-arm64.receipt.json" => JSON.generate(receipt),
        "tmp/guest-run/SHA256SUMS" => "#{SHA}  guest-arm64.qcow2\n",
        "desktop/native-vnext/guest-image/pinned.json" => JSON.generate({ "arm64" => pin }),
    }
    in_tree(files) do |dir|
        env = { "RUNNER_TEMP" => File.join(dir, "tmp"), "GUEST_ARCH" => "arm64", "GUEST_RUN_ID" => RUN_ID.to_s,
                "PATH" => ENV.fetch("PATH") }
        out, = Open3.capture2e(env, "bash", "--noprofile", "--norc", "-eo", "pipefail", "-c", guest.fetch("run"), chdir: dir)
        out
    end
end

AGREE = "receipt and pinned.json agree"
good = { "sha256" => SHA, "manifestSha256" => "m" * 64, "workflowRun" => { "runId" => RUN_ID } }
out = guest_run.call(good)
check("a guest pin naming this run and image passes the pin check", out.include?(AGREE), out)
out = guest_run.call(good.merge("workflowRun" => nil))
check("a guest pin naming no run refuses", !out.include?(AGREE) && out.include?("names no Guest image run"), out)
out = guest_run.call(good.merge("workflowRun" => { "runId" => RUN_ID + 1 }))
check("a guest pin naming another run refuses", !out.include?(AGREE) && out.include?("pins run #{RUN_ID + 1}"), out)
out = guest_run.call(good.merge("sha256" => ""))
check("a guest pin with an empty sha256 refuses", !out.include?(AGREE) && out.include?("pins no sha256"), out)
checked_in = JSON.parse(File.read(File.expand_path("../native-vnext/guest-image/pinned.json", __dir__)))
if checked_in.fetch("arm64")["workflowRun"].nil?
    out = guest_run.call(checked_in.fetch("arm64").merge("sha256" => SHA))
    check("the checked-in guest pin, naming no run, refuses", !out.include?(AGREE), out)
end

abort "#{$failures} empty pin test(s) FAILED" unless $failures.zero?
puts "Empty pin tests passed"
