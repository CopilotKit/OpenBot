# Downloads one part of the Mac input from the run that built it, for native-input-build.yml:
#
#   ruby take-native-part.rb intelligence|backend OUT_DIR
#
# From the environment: GH_TOKEN, PART_REPOSITORY (OWNER/NAME), PART_RUN, PART_COMMIT and TARGET.
#
# The run must be a green run of main started by hand, of the part's own workflow (WORKFLOWS), by
# GitHub's own record. Its part artifacts must hold exactly one part.json, for TARGET and PART_COMMIT,
# beside its part.tar.zst. Anything else is refused.
# - The server part's run must also be at PART_COMMIT.
# - The Intelligence part's workflow can build an earlier commit than its run's own. So PART_COMMIT
#   must be on main, by GitHub's compare, and there must be exactly one .sha256, written by the run's
#   check of the part: its first line names PART_COMMIT and TARGET, and the rest matches both files.
#
# The log is public and the run may not be: no artifact's name, no file's path and none of GitHub's
# answers is printed. scripts/gh.sh makes the calls.
require "digest"
require "fileutils"
require "find"
require "json"
require "open3"
require "tmpdir"

GH = File.expand_path("../../scripts/gh.sh", __dir__)
WORKFLOWS = {
    "intelligence" => ".github/workflows/native-intelligence-part.yml",
    "backend" => ".github/workflows/native-backend-part.yml",
}.freeze

def github(path)
    output, _error, status = Open3.capture3("bash", GH, "api", path, binmode: true)
    abort "::error::GitHub did not answer a request for the #{PART} part (status #{status.exitstatus})" unless status.success?
    output
end

def refuse(reason) = abort("::error::The #{PART} part is refused: #{reason}")

# Refuses COMMIT unless GitHub's compare says clearly that main has it.
def on_main!(repository, commit)
    compared = begin
        JSON.parse(github("repos/#{repository}/compare/#{commit}...refs/heads/main"))
    rescue JSON::ParserError
        nil
    end
    compared = {} unless compared.is_a?(Hash)
    status, behind, base = compared.values_at("status", "behind_by", "merge_base_commit")
    refuse("its commit is not on main") if %w[behind diverged].include?(status)
    refuse("GitHub does not say whether its commit is on main") unless
        %w[ahead identical].include?(status) && behind == 0 && base.is_a?(Hash) && base["sha"] == commit
end

PART = ARGV.fetch(0)
out = File.expand_path(ARGV.fetch(1))
abort "The part is intelligence or backend" unless WORKFLOWS.key?(PART)
repository, run, commit, target = %w[PART_REPOSITORY PART_RUN PART_COMMIT TARGET].map { |name| ENV.fetch(name) }
refuse("its run's id is not a number") unless run.match?(/\A\d+\z/)
refuse("there is something at its destination") if File.exist?(out)

record = JSON.parse(github("repos/#{repository}/actions/runs/#{run}"))
refuse("its run is not a green run of main started by hand") unless
    record.values_at("event", "head_branch", "conclusion") == %w[workflow_dispatch main success]
refuse("its run is not of the part's own workflow") unless record["path"] == WORKFLOWS.fetch(PART)
if PART == "intelligence"
    on_main!(repository, commit)
else
    refuse("its run is not at the commit asked for") unless record["head_sha"] == commit
end
artifacts = JSON.parse(github("repos/#{repository}/actions/runs/#{run}/artifacts?per_page=100")).fetch("artifacts")
artifacts = artifacts.select { |artifact| artifact.fetch("name").include?("-part-") }

Dir.mktmpdir("native-part-") do |work|
    artifacts.each_with_index do |artifact, index|
        zip = File.join(work, "#{index}.zip")
        File.binwrite(zip, github("repos/#{repository}/actions/artifacts/#{artifact.fetch('id')}/zip"))
        refuse("an artifact is not the one GitHub recorded") unless
            artifact["digest"] == "sha256:#{Digest::SHA256.file(zip).hexdigest}"
        _output, status = Open3.capture2e("unzip", "-q", zip, "-d", File.join(work, index.to_s))
        refuse("an artifact could not be unpacked") unless status.success?
    end
    files = Find.find(work).select { |path| File.file?(path) && File.dirname(path) != work }
    lists = files.select { |path| File.basename(path) == "part.json" }
    refuse("it has #{lists.size} part.json files, not one") unless lists.size == 1
    sums = files.select { |path| path.end_with?(".sha256") }
    wanted = PART == "intelligence" ? 1 : 0
    refuse("it has #{sums.size} .sha256 files, not #{wanted}") unless sums.size == wanted

    list = JSON.parse(File.read(lists.first))
    refuse("part.json does not name #{target}") unless list["target"] == target
    refuse("part.json does not name the commit asked for") unless list["commit"] == commit
    archives = files.select { |path| File.basename(path) == "part.tar.zst" }
    refuse("it has #{archives.size} archives, not one") unless archives.size == 1
    taken = { "part.json" => lists.first, "part.tar.zst" => archives.first }
    unless sums.empty?
        first, *lines = File.readlines(sums.first, chomp: true)
        refuse("its .sha256 does not name #{target} and the commit asked for on its first line") unless
            first == "# commit #{commit} #{target}"
        named = lines.to_h { |line| line.split(/\s+\*?/, 2).reverse }
        refuse("its .sha256 is not of these files") unless
            named == taken.transform_values { |path| Digest::SHA256.file(path).hexdigest }
    end
    FileUtils.mkdir_p(out)
    taken.each { |name, path| FileUtils.mv(path, File.join(out, name)) }
end
puts "The #{PART} part: one, for #{target}, from a green run of main"
