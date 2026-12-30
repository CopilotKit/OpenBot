#!/usr/bin/env ruby
# Fail unless the guest's Computer root is a published OpenBot release: recipe.json's (or a build
# receipt's) stockComputer.release is a vX.Y.Z tag with a published GitHub release, and its commit
# and indexDigest are what that tag names on GitHub and in the registry now. build-image.rb bakes the
# Computer by that digest, never by the tag in backend-images.env.
#
# The caller says where it runs, with --branch-kind:
#   main     where a guest is built and pinned (guest-image.yml, native-part-publish.yml).
#            backend-images.env names `main` or the recipe's release, and the recipe's release is
#            not older than the latest published release at that moment.
#   release  a release build (the Desktop signing workflows). backend-images.env names the release's
#            own vX.Y.Z, and the recipe's release is not newer than it. The guest may be from an
#            earlier published release: release vN's own GitHub release is published only after its
#            signed Desktop, so its guest cannot be built from vN.
# A missing or unknown kind gets the release check.
#
# usage: ruby check-release-pin.rb --branch-kind main|release [RECEIPT.json]
#        (default: recipe.json beside this file)
#        GH_TOKEN, when set, is used for the GitHub API.
# Test only, refused when CI is set (check-release-pin.test.rb):
#        --local                 leave out the GitHub and registry lookups
#        --latest-release TAG    with --local, the latest published release to compare against
require "json"
require "net/http"
require "optparse"
require "rubygems"
require "uri"

RELEASE = /\Av\d+\.\d+\.\d+\z/
local = false
latest = nil
kind = nil
OptionParser.new do |parser|
    parser.on("--branch-kind KIND") { |value| kind = value }
    parser.on("--local") { local = true }
    parser.on("--latest-release TAG") { |value| latest = value }
end.parse!
if ENV["CI"].to_s != "" && (local || latest)
    abort "--local and --latest-release are for local tests only; they are refused when CI is set"
end
abort "--latest-release needs --local" if latest && !local
source = ARGV[0] || File.join(__dir__, "recipe.json")
stock = JSON.parse(File.read(source)).fetch("stockComputer")
image = stock.fetch("image")
abort "Unexpected stock image #{image}" unless image == "ghcr.io/copilotkit/openbot"
release = stock["release"].to_s
abort "#{source} pins stockComputer.release #{release.inspect}, not a vX.Y.Z release" unless release.match?(RELEASE)

def version(tag) = Gem::Version.new(tag.delete_prefix("v"))

images = File.expand_path("../../../backend-images.env", __dir__)
tag = File.readlines(images).map(&:strip).grep(/\AOPENBOT_BACKEND_TAG=/).last.to_s.delete_prefix("OPENBOT_BACKEND_TAG=")
abort "#{images} names no OPENBOT_BACKEND_TAG" if tag.empty?

branch = kind == "main" ? "main" : "a release (--branch-kind #{kind.inspect})"
if kind == "main"
    abort "backend-images.env names #{tag} on main, neither main nor the guest's Computer #{release}" unless tag == "main" || tag == release
else
    abort "backend-images.env names #{tag} on #{branch}: a release pins its own vX.Y.Z" unless tag.match?(RELEASE)
    abort "The guest's Computer #{release} is newer than this release, #{tag} (backend-images.env)" if version(release) > version(tag)
end

# The overlay's own pin (qemu-guest/build.rb) is the same executable, or the guest refuses to start it.
overlay = File.read(File.join(__dir__, "../qemu-guest/build.rb"))
stock.fetch("platforms", {}).each do |arch, platform|
    pinned = overlay[/"#{arch}" => \{ stock: "(\h{64})"/, 1]
    abort "qemu-guest/build.rb pins #{arch} #{pinned.inspect}, recipe #{platform['computerSha256']}" unless pinned == platform["computerSha256"]
end

fresh = lambda do |newest|
    return unless kind == "main"
    abort "The latest published release #{newest.inspect} is not a vX.Y.Z tag" unless newest.to_s.match?(RELEASE)
    if version(release) < version(newest)
        abort "The guest's Computer #{release} is older than the latest published release #{newest}: pin #{newest} in recipe.json"
    end
end

if local
    fresh.call(latest) if latest
    puts "The Computer root pins #{release}; backend-images.env names #{tag} on #{branch} (GitHub and registry not asked)"
    exit
end

def get(url, headers = {}, method: Net::HTTP::Get)
    uri = URI(url)
    request = method.new(uri)
    headers.each { |key, value| request[key] = value }
    response = Net::HTTP.start(uri.host, uri.port, use_ssl: true, open_timeout: 20, read_timeout: 60) { |http| http.request(request) }
    abort "#{url} answered HTTP #{response.code}" unless response.is_a?(Net::HTTPSuccess)
    response
end

api = { "Accept" => "application/vnd.github+json", "X-GitHub-Api-Version" => "2022-11-28" }
api["Authorization"] = "Bearer #{ENV['GH_TOKEN']}" if ENV["GH_TOKEN"].to_s != ""
# A published release, not just a tag: GitHub answers 404 for a tag with no release or a draft.
published = JSON.parse(get("https://api.github.com/repos/CopilotKit/OpenBot/releases/tags/#{release}", api).body)
abort "#{release} is not a published release" if published["draft"]
fresh.call(JSON.parse(get("https://api.github.com/repos/CopilotKit/OpenBot/releases/latest", api).body)["tag_name"])
commit = JSON.parse(get("https://api.github.com/repos/CopilotKit/OpenBot/commits/#{release}", api).body).fetch("sha")
token = JSON.parse(get("https://ghcr.io/token?scope=repository:copilotkit/openbot:pull").body).fetch("token")
accept = "application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json"
digest = get("https://ghcr.io/v2/copilotkit/openbot/manifests/#{release}",
             { "Authorization" => "Bearer #{token}", "Accept" => accept }, method: Net::HTTP::Head)["docker-content-digest"]
problems = []
problems << "pins commit #{stock['commit']}, #{release} is #{commit}" unless stock["commit"] == commit
problems << "pins #{stock['indexDigest']}, #{image}:#{release} is #{digest}" unless stock["indexDigest"] == digest
if problems.empty?
    puts "The Computer root is #{release} (#{commit[0, 12]}), #{image}@#{digest}; backend-images.env names #{tag} on #{branch}"
else
    abort "The guest's Computer root is not the release it names: #{problems.join('; ')}. " \
          "Pin #{release} in recipe.json (version, commit, index and per-architecture digests, openbot-computer sha256), " \
          "and the same sha256 in qemu-guest/build.rb, and build again."
end
