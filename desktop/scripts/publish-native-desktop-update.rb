# Writes the native Desktop's own update feed (spec §7.5): the signed updater archive and a latest.json
# that names only it, on a path stock builds never read, so stock and native never update into each
# other. Native builds read it at the feed signed-build.ts nativeFeed() gives them:
#
#   native/desktop/<host_target>/<version>/<archive>      immutable, the updater archive
#   native/desktop/<host_target>/latest/latest.json       the feed, short-cached, written last
#
# Usage:
#   ruby publish-native-desktop-update.rb --host-target TARGET --archive FILE --version X.Y.Z
#       --origin https://HOST --output EMPTY_DIRECTORY [--notes TEXT] [--published-feed latest.json]
#
# FILE.sig beside the archive is the updater signature Tauri made with the updater key (the stock
# key: native and stock share it, only the feed differs). It must verify here against the public key
# the signing builds commit (src-tauri/tauri.<os>-signing.conf.json); latest.json carries it as is.
#
# --published-feed is the feed served now: the new version must be higher, so a re-run of an older
# run never moves every native Desktop's offer back. Without it, this is the host target's first feed.
#
# Writes the layout and receipt.json (paths, digests, version) for the upload workflow
# (.github/workflows/native-part-publish.yml, part `desktop`), which uploads the archive, checks it is
# served, and only then uploads latest.json.
require "base64"
require "digest"
require "fileutils"
require "json"
require "openssl"
require "optparse"
require "rubygems"
require "time"

PLATFORMS = {
    "aarch64-apple-darwin" => { "key" => "darwin-aarch64", "suffix" => ".app.tar.gz", "signing_config" => "tauri.macos-signing.conf.json" },
    "x86_64-pc-windows-msvc" => { "key" => "windows-x86_64", "suffix" => "-setup.exe", "signing_config" => "tauri.windows-signing.conf.json" },
}.freeze
VERSION = /\A(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)(?:-[0-9A-Za-z.-]+)?\z/
ORIGIN = %r{\Ahttps://[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?::[1-9][0-9]{0,4})?\z}
ARCHIVE_NAME = /\A[A-Za-z0-9._-]+\z/

options = {}
parser = OptionParser.new do |opts|
    opts.banner = "Usage: ruby publish-native-desktop-update.rb --host-target TARGET --archive FILE " \
        "--version X.Y.Z --origin https://HOST --output EMPTY_DIRECTORY [--notes TEXT] [--published-feed JSON]"
    opts.on("--host-target TARGET") { |value| options[:host_target] = value }
    opts.on("--archive PATH") { |value| options[:archive] = value }
    opts.on("--version VERSION") { |value| options[:version] = value }
    opts.on("--origin URL") { |value| options[:origin] = value }
    opts.on("--output PATH") { |value| options[:output] = value }
    opts.on("--notes TEXT") { |value| options[:notes] = value }
    opts.on("--published-feed PATH") { |value| options[:published_feed] = value }
    # Tests only: the workflow never passes it, so the committed key is the one checked.
    opts.on("--public-key BASE64") { |value| options[:public_key] = value }
end
begin
    parser.parse!(ARGV)
rescue OptionParser::ParseError => error
    abort "#{error.message}\n#{parser.banner}"
end
abort "Unexpected arguments: #{ARGV.join(' ')}\n#{parser.banner}" unless ARGV.empty?
missing = %i[host_target archive version origin output].reject { |key| options[key] }
abort "Missing #{missing.map { |key| "--#{key.to_s.tr('_', '-')}" }.join(', ')}\n#{parser.banner}" unless missing.empty?

host_target = options[:host_target]
platform = PLATFORMS.fetch(host_target) { abort "Unsupported host target #{host_target.inspect}" }
version = options[:version]
abort "--version must be X.Y.Z or X.Y.Z-PRERELEASE, not #{version.inspect}" unless VERSION.match?(version)
origin = options[:origin]
abort "--origin must be an exact HTTPS origin such as https://downloads.copilotkit.ai" unless ORIGIN.match?(origin)

archive = File.expand_path(options[:archive])
abort "The archive must be a regular file: #{archive}" unless File.file?(archive) && !File.symlink?(archive)
name = File.basename(archive)
unless ARCHIVE_NAME.match?(name) && name.end_with?(platform.fetch("suffix"))
    abort "The #{host_target} updater archive must be named *#{platform['suffix']}, not #{name}"
end
signature = begin
    File.read("#{archive}.sig").strip
rescue SystemCallError
    abort "The updater signature #{name}.sig must be beside the archive"
end
# A minisign signature is four lines: "untrusted comment: ...", base64 of the algorithm ("Ed", or
# "ED" prehashed), the 8-byte key id and the 64-byte signature, "trusted comment: ...", and base64 of
# the 64-byte global signature. Desktop refuses anything else ("Invalid encoding in minisign data"),
# so publishing it would offer an update every client then fails to install.
def minisign_trusted_comment(signature)
    lines = Base64.strict_decode64(signature).split("\n", -1)
    lines.pop if lines.last == ""
    return nil unless lines.size == 4 && lines[0].start_with?("untrusted comment: ") &&
        lines[2].start_with?("trusted comment: ")
    signature_bytes = Base64.strict_decode64(lines[1])
    global_bytes = Base64.strict_decode64(lines[3])
    return nil unless signature_bytes.bytesize == 74 && %w[Ed ED].include?(signature_bytes.byteslice(0, 2)) &&
        global_bytes.bytesize == 64
    lines[2].delete_prefix("trusted comment: ")
rescue ArgumentError
    nil
end
trusted_comment = minisign_trusted_comment(signature)
abort "#{name}.sig is not a Tauri updater signature (base64 of a minisign signature)" unless trusted_comment

# The signature must verify, here, against the updater public key the signing builds commit
# (plugins.updater.pubkey: base64 of minisign's public key text). Desktop would refuse anything else
# at install, but by then the archive is served at a permanent address and the version is used up.
def minisign_public_key(text)
    lines = Base64.strict_decode64(text).split("\n")
    raw = Base64.strict_decode64(lines.fetch(1).strip)
    return nil unless raw.bytesize == 42 && raw.byteslice(0, 2) == "Ed"
    # The key as SubjectPublicKeyInfo DER (RFC 8410): Ruby 3.2's openssl has no new_raw_public_key.
    der = ["302a300506032b6570032100"].pack("H*") + raw.byteslice(10, 32)
    [raw.byteslice(2, 8), OpenSSL::PKey.read(der)]
rescue ArgumentError, IndexError, KeyError, OpenSSL::PKey::PKeyError
    nil
end
public_key_text = options[:public_key] || begin
    config = File.expand_path("../src-tauri/#{platform.fetch('signing_config')}", __dir__)
    JSON.parse(File.read(config)).dig("plugins", "updater", "pubkey")
rescue SystemCallError, JSON::ParserError
    nil
end
key_id, public_key = minisign_public_key(public_key_text.to_s)
abort "No updater public key to check #{name}.sig against" unless public_key
signature_lines = Base64.strict_decode64(signature).split("\n")
signature_bytes = Base64.strict_decode64(signature_lines[1])
global_bytes = Base64.strict_decode64(signature_lines[3])
signed = signature_bytes.byteslice(0, 2) == "ED" ? OpenSSL::Digest.new("BLAKE2b512").digest(File.binread(archive)) : File.binread(archive)
verified = signature_bytes.byteslice(2, 8) == key_id &&
    public_key.verify(nil, signature_bytes.byteslice(10, 64), signed) &&
    public_key.verify(nil, global_bytes, signature_bytes.byteslice(10, 64) + trusted_comment.b)
abort "#{name}.sig does not verify against the updater public key for #{name}" unless verified
# The trusted comment is tab-separated key:value fields (timestamp, file, version). The native Desktop
# is built with requireSignedVersion: it refuses an update whose signature names no version, or
# another one than the feed announces. latest.json itself is not signed, so the version under the
# signature is what stops an older signed archive being offered as a newer release. The file name is
# not checked, because the signing run renames the archive after it is signed.
signed_version = trusted_comment.split("\t").filter_map { |field| field.delete_prefix("version:") if field.start_with?("version:") }
abort "#{name}.sig carries no signed version: sign it with sign-update-archive.sh" if signed_version.empty?
abort "#{name}.sig carries more than one signed version" if signed_version.size > 1
unless signed_version.first == version
    abort "#{name}.sig was signed for version #{signed_version.first}, not --version #{version}"
end

if options[:published_feed]
    live = begin
        JSON.parse(File.binread(options[:published_feed]))
    rescue SystemCallError, JSON::ParserError => error
        abort "The published feed cannot be read: #{error.message.lines.first.strip}"
    end
    live_version = live.is_a?(Hash) ? live["version"] : nil
    abort "The published feed names no version" unless live_version.is_a?(String) && VERSION.match?(live_version)
    unless Gem::Version.new(version) > Gem::Version.new(live_version)
        abort "The version #{version} is not higher than the published #{live_version}"
    end
end

root = File.expand_path(options[:output])
FileUtils.mkdir_p(root, mode: 0o700)
abort "The output directory must be empty: #{root}" unless Dir.empty?(root)

archive_relative = "native/desktop/#{host_target}/#{version}/#{name}"
feed_relative = "native/desktop/#{host_target}/latest/latest.json"
File.umask(0o022)
FileUtils.mkdir_p(File.join(root, File.dirname(archive_relative)))
FileUtils.cp(archive, File.join(root, archive_relative))
sha256 = Digest::SHA256.file(File.join(root, archive_relative)).hexdigest
abort "The archive changed while it was copied" unless File.size(File.join(root, archive_relative)) == File.size(archive)

feed = {
    "version" => version,
    "notes" => options[:notes].to_s,
    "pub_date" => Time.now.iso8601,
    "platforms" => {
        platform.fetch("key") => { "signature" => signature, "url" => "#{origin}/#{archive_relative}" },
    },
}
feed_bytes = JSON.pretty_generate(feed) + "\n"
FileUtils.mkdir_p(File.join(root, File.dirname(feed_relative)))
File.binwrite(File.join(root, feed_relative), feed_bytes)

receipt = {
    "time_local" => Time.now.strftime("%Y-%m-%d %I:%M:%S %p %Z"),
    "host_target" => host_target,
    "platform" => platform.fetch("key"),
    "version" => version,
    "archive" => { "path" => archive_relative, "sha256" => sha256, "byte_length" => File.size(archive) },
    "feed" => { "path" => feed_relative, "sha256" => Digest::SHA256.hexdigest(feed_bytes),
                "uri" => "#{origin}/#{feed_relative}" },
}
receipt_bytes = JSON.pretty_generate(receipt) + "\n"
File.binwrite(File.join(root, "receipt.json"), receipt_bytes)
puts receipt_bytes
