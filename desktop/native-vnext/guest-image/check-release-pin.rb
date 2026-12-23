#!/usr/bin/env ruby
# Fail unless the guest's Computer root is the CURRENT OpenBot release: recipe.json's (or a build
# receipt's) stockComputer.release is the latest published release of CopilotKit/OpenBot, and its
# indexDigest is the digest that release's tag names in the registry now. The publishing steps run this,
# so a guest is never published with an older Computer than the release people install.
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
latest = JSON.parse(get("https://api.github.com/repos/CopilotKit/OpenBot/releases/latest", api).body)
tag = latest.fetch("tag_name")
commit = JSON.parse(get("https://api.github.com/repos/CopilotKit/OpenBot/commits/#{tag}", api).body).fetch("sha")
token = JSON.parse(get("https://ghcr.io/token?scope=repository:copilotkit/openbot:pull").body).fetch("token")
accept = "application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json"
digest = get("https://ghcr.io/v2/copilotkit/openbot/manifests/#{tag}",
             { "Authorization" => "Bearer #{token}", "Accept" => accept }, method: Net::HTTP::Head)["docker-content-digest"]
problems = []
problems << "pins #{stock['release']}, the current OpenBot release is #{tag}" unless stock["release"] == tag
problems << "pins commit #{stock['commit']}, #{tag} is #{commit}" unless stock["commit"] == commit
problems << "pins #{stock['indexDigest']}, #{image}:#{tag} is #{digest}" unless stock["indexDigest"] == digest
if problems.empty?
    puts "The Computer root is the current OpenBot release #{tag} (#{commit[0, 12]}), #{image}@#{digest}"
else
    abort "The guest's Computer root is not the current OpenBot release: #{problems.join('; ')}. " \
          "Pin #{tag} in recipe.json (version, commit, index and per-architecture digests, openbot-computer sha256) and build again."
end
