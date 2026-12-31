# Writes the git archives build-native-windows-input.rb builds the Windows x64 native input from,
# on a machine that holds the three clones with their history:
#
#   ruby archive-native-windows-sources.rb --openbot REPO --openbot-commit SHA \
#       --backend REPO --backend-commit SHA --intelligence REPO --intelligence-commit SHA \
#       --intelligence-contains SHA --out DIR
#
# Before it writes anything it checks, by git ancestry, that the backend commit contains every
# commit the native server needs (NativeInputSources::BACKEND) and the Intelligence commit the one
# --intelligence-contains names, and that the Intelligence licence verifier is the revision
# OpenBot's helper was approved with. The backend's `openbot` submodule is archived at the commit
# the backend commit pins.
#
# Each archive is `git archive` of the exact commit (its commit id is in the archive, which the
# build reads back with `git get-tar-commit-id`), without what never builds anything: environment
# files, build output, node_modules, source maps, keys, logs, plans, prompt.txt, agent skills,
# infrastructure, runbooks and notes. Prints each archive's file count and SHA-256.
require "digest"
require "fileutils"
require "json"
require "open3"
require "optparse"
require "rubygems/package"
require_relative "native_input_sources"

VERIFIER_PIN = "b58cfc866865b4a4f4675fd016b7a4cb15f8a086"
VERIFIER_INPUTS = %w[packages/license-verifier libs/license-catalog].freeze
EXCLUDE = %w[
    **/.env* **/target*/** **/node_modules/** **/*.map **/*.pem **/*.key **/*.log **/plans/**
    **/prompt.txt **/.claude/** **/infra/** **/runbooks/** **/notes/**
].freeze

def git(repo, *args)
    output, status = Open3.capture2e("git", "-C", repo, *args)
    abort "git #{args.first(3).join(' ')} in #{repo} failed: #{output.strip}" unless status.success?
    output
end

options = {}
OptionParser.new do |opts|
    %w[openbot backend intelligence].each do |name|
        opts.on("--#{name} REPO") { |value| options[name] = value }
        opts.on("--#{name}-commit SHA") { |value| options["#{name}_commit"] = value }
    end
    opts.on("--intelligence-contains SHA") { |value| options["intelligence_contains"] = value }
    opts.on("--out DIR") { |value| options["out"] = value }
end.parse!
missing = %w[openbot openbot_commit backend backend_commit intelligence intelligence_commit intelligence_contains out].reject { |key| options[key] }
abort "Missing #{missing.map { |key| "--#{key.tr('_', '-')}" }.join(', ')}" unless missing.empty?
out = File.expand_path(options["out"])
abort "The output must be an empty directory: #{out}" if File.exist?(out) && !(File.directory?(out) && Dir.empty?(out))

commits = {}
%w[openbot backend intelligence].each do |name|
    commit = git(options[name], "rev-parse", "--verify", "#{options["#{name}_commit"]}^{commit}").strip
    commits[name] = commit
end
NativeInputSources.check_backend(options["backend"], commits["backend"])
NativeInputSources.check_intelligence(options["intelligence"], commits["intelligence"], options["intelligence_contains"])
abort "The Intelligence licence verifier differs from #{VERIFIER_PIN}" unless
    system("git", "-C", options["intelligence"], "diff", "--quiet", VERIFIER_PIN, commits["intelligence"], "--", *VERIFIER_INPUTS)
gitlink = git(options["backend"], "ls-tree", commits["backend"], "openbot").split
abort "The backend commit has no openbot submodule" unless gitlink[1] == "commit"
commits["backend-openbot"] = gitlink[2]
git(options["openbot"], "cat-file", "-e", "#{commits['backend-openbot']}^{commit}")

FileUtils.mkdir_p(out)
record = {}
{ "openbot" => "openbot", "backend" => "backend", "backend-openbot" => "openbot", "intelligence" => "intelligence" }.each do |name, repo|
    archive = File.join(out, "#{name}.tar")
    pathspec = [".", *EXCLUDE.map { |pattern| ":(exclude,glob)#{pattern}" }]
    git(options[repo], "archive", "--format=tar", "--output", archive, commits[name], "--", *pathspec)
    listed = File.open(archive, "rb") { |io| Gem::Package::TarReader.new(io).count { |entry| entry.file? || entry.symlink? } }
    record[name] = { "commit" => commits[name], "tree" => git(options[repo], "rev-parse", "#{commits[name]}^{tree}").strip,
                     "files" => listed, "sha256" => Digest::SHA256.file(archive).hexdigest, "bytes" => File.size(archive) }
    puts "#{name}.tar #{commits[name]} #{listed} files sha256 #{record[name]['sha256']}"
end
record["excluded"] = EXCLUDE
File.write(File.join(out, "sources.json"), JSON.pretty_generate(record) + "\n")
