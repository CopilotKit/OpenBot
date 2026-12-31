# take-native-part.rb, run as the script itself through scripts/gh.sh, with a `gh` that answers from
# files as GitHub's API does. A run with one part for the target is taken; two targets, another
# target, none, another commit and a run that is not green are refused. So is either part when its run
# is of another workflow, branch or event, or doesn't say, and the server part when its run is at
# another commit. The Intelligence part's run may be at a later commit: its checksums must name the
# commit asked for, and GitHub must say that commit is on main. No output, passing or refused, holds
# an artifact's name, the repository or the commit.
#
#   ruby desktop/scripts/take-native-part.test.rb   (needs bash, zip and unzip)
require "digest"
require "fileutils"
require "json"
require "open3"
require "rbconfig"
require "tmpdir"

TAKE = File.join(__dir__, "take-native-part.rb")
MAC = "aarch64-apple-darwin"
WINDOWS = "x86_64-pc-windows-msvc"
COMMIT = "c0ffee" * 6 + "beef"
PRIVATE = ["example-owner", "example-private", "example-secret", COMMIT[0, 12]].freeze
$failures = 0

def check(name, ok, detail = "")
    puts "#{ok ? 'PASS' : 'FAIL'} #{name}#{ok ? '' : " -- #{detail.to_s.lines.last(4).join.strip}"}"
    $failures += 1 unless ok
end

# The artifacts one build of a part leaves: the part, and the Intelligence part's checksums.
def built(target, commit: COMMIT, sums: true, first: "# commit #{commit} #{target}\n")
    files = { "part.json" => JSON.generate("target" => target, "commit" => commit), "part.tar.zst" => "archive of #{target}" }
    lines = files.map { |name, text| "#{Digest::SHA256.hexdigest(text)}  #{name}\n" }.join
    artifacts = [["example-secret-part-#{target}-7", files]]
    artifacts << ["example-secret-part-sha256-#{target}-7", { "part.sha256" => "#{first}#{lines}" }] if sums
    artifacts
end

# What GitHub says of a good run of each part's workflow.
RUNS = %w[intelligence backend].to_h do |part|
    [part, { "event" => "workflow_dispatch", "head_branch" => "main", "conclusion" => "success", "head_sha" => COMMIT,
             "path" => ".github/workflows/native-#{part}-part.yml" }.freeze]
end.freeze
# What GitHub says when it compares a commit of main with main.
ON_MAIN = { "status" => "ahead", "ahead_by" => 7, "behind_by" => 0, "merge_base_commit" => { "sha" => COMMIT } }.freeze

# `compare` is GitHub's answer to the comparison, as text when it isn't JSON; nil: it doesn't answer.
def take(root, artifacts, part: "intelligence", record: RUNS.fetch(part), compare: ON_MAIN)
    dir = Dir.mktmpdir("run-", root)
    answers = FileUtils.mkdir_p(File.join(dir, "answers")).first
    listed = artifacts.each_with_index.map do |(name, files), id|
        folder = FileUtils.mkdir_p(File.join(dir, id.to_s)).first
        files.each { |file, text| File.write(File.join(folder, file), text) }
        zip = File.join(answers, "zip-#{id}")
        system("zip", "-q", "-j", "#{zip}.zip", *files.keys.map { |file| File.join(folder, file) }, exception: true)
        File.rename("#{zip}.zip", zip)
        { "id" => id, "name" => name, "digest" => "sha256:#{Digest::SHA256.file(zip).hexdigest}" }
    end
    File.write(File.join(answers, "run"), JSON.generate(record))
    File.write(File.join(answers, "artifacts"), JSON.generate("artifacts" => listed))
    File.write(File.join(answers, "compare"), compare.is_a?(String) ? compare : JSON.generate(compare)) if compare
    gh = File.join(dir, "gh")
    File.write(gh, <<~SH)
        #!/bin/bash
        case "$2" in
          repos/example-owner/example-private/actions/runs/7) cat "#{answers}/run" ;;
          repos/example-owner/example-private/actions/runs/7/artifacts*) cat "#{answers}/artifacts" ;;
          repos/example-owner/example-private/actions/artifacts/*/zip) id="${2%/zip}"; cat "#{answers}/zip-${id##*/}" ;;
          repos/example-owner/example-private/compare/#{COMMIT}...refs/heads/main)
            if [ -f "#{answers}/compare" ]; then cat "#{answers}/compare"; else echo "gh: Not Found ($2) (HTTP 404)" >&2; exit 1; fi ;;
          *) echo "gh: Not Found ($2) (HTTP 404)" >&2; exit 1 ;;
        esac
    SH
    File.chmod(0o755, gh)
    out = File.join(dir, "out")
    env = { "GH_REAL_BIN" => gh, "RUNNER_TEMP" => dir, "GH_TOKEN" => "none", "PART_REPOSITORY" => "example-owner/example-private",
            "PART_RUN" => "7", "PART_COMMIT" => COMMIT, "TARGET" => MAC }
    env = yield(env) if block_given?
    output, status = Open3.capture2e(env, RbConfig.ruby, TAKE, part, out)
    shown = PRIVATE.select { |name| output.include?(name) }
    check("  and its output names nothing private", shown.empty?, shown.join(", "))
    [status.success?, output, File.directory?(out) ? Dir.children(out).sort : []]
end

Dir.mktmpdir("take-native-part-") do |root|
    ok, output, files = take(root, built(MAC))
    check("one Intelligence part for the target is taken", ok && files == %w[part.json part.tar.zst], output)
    ok, output, files = take(root, built(MAC, sums: false), part: "backend")
    check("one server part for the target is taken", ok && files == %w[part.json part.tar.zst], output)
    later = RUNS["intelligence"].merge("head_sha" => "d" * 40)
    ok, output, files = take(root, built(MAC), record: later)
    check("an Intelligence part of the commit asked for, from a run at a later commit, is taken",
          ok && files == %w[part.json part.tar.zst], output)
    wrong_line = ".sha256 does not name #{MAC} and the commit asked for on its first line"
    {
        "name another commit" => "# commit #{'d' * 40} #{MAC}\n",
        "name another target" => "# commit #{COMMIT} #{WINDOWS}\n",
        "say more on their first line" => "# commit #{COMMIT} #{MAC} #{WINDOWS}\n",
        "have no such first line" => "",
    }.each do |what, first|
        ok, output, files = take(root, built(MAC, first: first))
        check("an Intelligence part is refused when its checksums #{what}", !ok && output.include?(wrong_line) && files.empty?, output)
    end
    unclear = "GitHub does not say whether its commit is on main"
    {
        "is only on another branch" => [ON_MAIN.merge("status" => "diverged", "behind_by" => 240, "merge_base_commit" => { "sha" => "e" * 40 }),
                                        "its commit is not on main"],
        "cannot be compared with main" => [nil, "did not answer"],
        "is compared without a status" => [ON_MAIN.except("status"), unclear],
        "is compared without a count" => [ON_MAIN.except("behind_by"), unclear],
        "is compared with another base" => [ON_MAIN.merge("merge_base_commit" => { "sha" => "e" * 40 }), unclear],
        "is compared without a base" => [ON_MAIN.except("merge_base_commit"), unclear],
        "is compared in a list" => [[], unclear],
        "is compared in words, not JSON" => ["example-private is busy", unclear],
    }.each do |what, (compare, words)|
        ok, output, files = take(root, built(MAC), compare: compare)
        check("an Intelligence part is refused when its commit #{what}", !ok && output.include?(words) && files.empty?, output)
    end
    {
        "a run with the parts of two targets is refused" => [built(MAC) + built(WINDOWS), "2 part.json files, not one"],
        "a part for another target is refused" => [built(WINDOWS), "does not name #{MAC}"],
        "a run with no part is refused" => [[], "0 part.json files, not one"],
        "a part of another commit is refused" => [built(MAC, commit: "d" * 40), "the commit asked for"],
        "an Intelligence part without its checksums is refused" => [built(MAC, sums: false), "0 .sha256 files, not 1"],
        "checksums of another target are refused" => [[built(MAC).first, built(WINDOWS).last], ".sha256 does not name #{MAC}"],
    }.each do |name, (artifacts, words)|
        ok, output, files = take(root, artifacts)
        check(name, !ok && output.include?(words) && files.empty?, output)
    end
    ok, output, = take(root, built(MAC), record: RUNS["intelligence"].merge("conclusion" => "failure"))
    check("a run that is not green is refused", !ok && output.include?("not a green run"), output)
    RUNS.each do |part, run|
        {
            "head_sha" => ["d" * 40, "not at the commit asked for"],
            "path" => [RUNS.except(part).values.first["path"], "its run is not of the"],
            "head_branch" => ["other", "not a green run of main started by hand"],
            "event" => ["push", "not a green run of main started by hand"],
        }.each do |field, (other, words)|
            next if part == "intelligence" && field == "head_sha"

            { "another #{field}" => run.merge(field => other), "no #{field}" => run.except(field) }.each do |what, record|
                ok, output, files = take(root, built(MAC, sums: part == "intelligence"), part: part, record: record)
                check("the #{part} part is refused when its run has #{what}", !ok && output.include?(words) && files.empty?, output)
            end
        end
    end
    ok, output, = take(root, built(MAC)) { |env| env.merge("PART_RUN" => "8") }
    check("a run GitHub does not have is refused", !ok && output.include?("did not answer"), output)
end

abort "#{$failures} native part test(s) FAILED" unless $failures.zero?
puts "Native part tests passed"
