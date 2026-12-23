#!/usr/bin/env ruby
# Fail unless the guest's Computer root is the release Regular Self-Contained runs: recipe.json's (or a
# build receipt's) stockComputer.release is the OPENBOT_BACKEND_TAG in backend-images.env, the tag
# Regular's `server` and `agent-computer` both run, and its commit and indexDigest are what that tag
# names on GitHub and in the registry now. The publishing steps run this, so a guest is never
# published with a Computer other than the one Regular runs beside the same server.
#
# usage: ruby check-release-pin.rb [RECEIPT.json]   (default: recipe.json beside this file)
#        GH_TOKEN, when set, is used for the GitHub API.
require "json"
require "net/http"
require "uri"

source = ARGV[0] || File.join(__dir__, "recipe.json")
stock = JSON.parse(File.read(source)).fetch("stockComputer")
image = stock.fetch("image")
abort "Unexpected stock image #{image}" unless image == "ghcr.io/copilotkit/openbot"

images = File.expand_path("../../../backend-images.env", __dir__)
tag = File.readlines(images).map(&:strip).grep(/\AOPENBOT_BACKEND_TAG=/).last.to_s.delete_prefix("OPENBOT_BACKEND_TAG=")
abort "#{images} names no OPENBOT_BACKEND_TAG" unless tag.match?(/\Av\d+\.\d+\.\d+\z/)

# The overlay's own pin (qemu-guest/build.rb) is the same executable, or the guest refuses to start it.
overlay = File.read(File.join(__dir__, "../qemu-guest/build.rb"))
stock.fetch("platforms", {}).each do |arch, platform|
    pinned = overlay[/"#{arch}" => \{ stock: "(\h{64})"/, 1]
    abort "qemu-guest/build.rb pins #{arch} #{pinned.inspect}, recipe #{platform['computerSha256']}" unless pinned == platform["computerSha256"]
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
commit = JSON.parse(get("https://api.github.com/repos/CopilotKit/OpenBot/commits/#{tag}", api).body).fetch("sha")
token = JSON.parse(get("https://ghcr.io/token?scope=repository:copilotkit/openbot:pull").body).fetch("token")
accept = "application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json"
digest = get("https://ghcr.io/v2/copilotkit/openbot/manifests/#{tag}",
             { "Authorization" => "Bearer #{token}", "Accept" => accept }, method: Net::HTTP::Head)["docker-content-digest"]
problems = []
problems << "pins #{stock['release']}, Regular runs #{tag} (backend-images.env)" unless stock["release"] == tag
problems << "pins commit #{stock['commit']}, #{tag} is #{commit}" unless stock["commit"] == commit
problems << "pins #{stock['indexDigest']}, #{image}:#{tag} is #{digest}" unless stock["indexDigest"] == digest
if problems.empty?
    puts "The Computer root is #{tag} (#{commit[0, 12]}), the release Regular runs, #{image}@#{digest}"
else
    abort "The guest's Computer root is not the release Regular runs: #{problems.join('; ')}. " \
          "Pin #{tag} in recipe.json (version, commit, index and per-architecture digests, openbot-computer sha256), " \
          "and the same sha256 in qemu-guest/build.rb, and build again."
end
