# What Native part publish's republish mode may sign again: a descriptor and its object that were
# published from our own origin, under a retired key committed in
# desktop/src-tauri/native-parts-republish-keys.json. Anything else (another host, another part's or
# target's path, a key nobody committed) is refused before anything is downloaded or signed.
#
#   ruby desktop/scripts/check-republish-source.rb --origin ORIGIN --part PART --host-target TARGET \
#       --public-key KEY (--descriptor-url URL | --descriptor FILE)
#
# With --descriptor-url: the URL must be a descriptor of PART and TARGET on ORIGIN, and KEY one of the
# committed keys. With --descriptor FILE (the downloaded descriptor): its asset must be PART and
# TARGET's object path on ORIGIN; the object's URL is printed.
#
# Exit 0: allowed. Exit 1: refused, with the reason.
require "base64"
require "json"
require "optparse"
require "uri"
require_relative "native_parts_format"

KEYS_FILE = File.expand_path("../src-tauri/native-parts-republish-keys.json", __dir__)

options = {}
parser = OptionParser.new do |opts|
    opts.banner = "Usage: ruby check-republish-source.rb --origin ORIGIN --part PART --host-target TARGET " \
        "--public-key KEY (--descriptor-url URL | --descriptor FILE)"
    opts.on("--origin ORIGIN") { |value| options[:origin] = value }
    opts.on("--part PART") { |value| options[:part] = value }
    opts.on("--host-target TARGET") { |value| options[:host_target] = value }
    opts.on("--public-key KEY") { |value| options[:public_key] = value }
    opts.on("--descriptor-url URL") { |value| options[:descriptor_url] = value }
    opts.on("--descriptor FILE") { |value| options[:descriptor] = value }
    opts.on("--keys-file FILE") { |value| options[:keys_file] = value }
end
begin
    parser.parse!(ARGV)
rescue OptionParser::ParseError => error
    abort "#{error.message}\n#{parser.banner}"
end
abort "Unexpected arguments: #{ARGV.join(' ')}\n#{parser.banner}" unless ARGV.empty?
%i[origin part host_target public_key].each { |name| abort parser.banner unless options[name] }
abort parser.banner unless options.key?(:descriptor_url) ^ options.key?(:descriptor)
abort "--keys-file is for local tests only; it is refused when CI is set" if options[:keys_file] && ENV["CI"].to_s != ""
keys_file = options[:keys_file] || KEYS_FILE

origin = options[:origin]
part = options[:part]
host_target = options[:host_target]
abort "--origin must be an HTTPS origin, not #{origin.inspect}" unless %r{\Ahttps://[a-z0-9.-]+\z}.match?(origin)
abort "Unknown part #{part.inspect}" unless NativePartsFormat::PARTS.include?(part)
abort "Unknown host target #{host_target.inspect}" unless NativePartsFormat::HOST_TARGETS.include?(host_target)

committed = begin
    JSON.parse(File.read(keys_file)).fetch("keys")
rescue SystemCallError, JSON::ParserError, KeyError => error
    abort "The committed republish keys cannot be read: #{error.message.lines.first.strip}"
end
unless committed.include?(options[:public_key])
    abort "republish_public_key is not a retired key committed in #{File.basename(KEYS_FILE)}: " \
        "only objects signed under a committed key are signed again"
end
unless committed.is_a?(Array) && committed.all? { |key| key.is_a?(String) && (Base64.strict_decode64(key) rescue "").bytesize == 32 }
    abort "#{File.basename(keys_file)} holds a key that is not 32 bytes of base64"
end

prefix = "#{origin}/native/#{part}/#{host_target}/"
if options[:descriptor_url]
    url = options[:descriptor_url]
    path = url.delete_prefix(prefix)
    unless url.start_with?(prefix) && %r{\A[a-z0-9-]+/(descriptor|descriptors/[1-9][0-9]*)\.json\z}.match?(path)
        abort "republish_from #{url.inspect} is not a #{part} #{host_target} descriptor on #{origin}"
    end
    puts "Republish from #{url}"
    exit 0
end

asset = begin
    payload = JSON.parse(Base64.strict_decode64(JSON.parse(File.read(options[:descriptor])).fetch("payload")))
    payload.fetch("asset").fetch("uri")
rescue SystemCallError, JSON::ParserError, ArgumentError, KeyError, NoMethodError, TypeError => error
    abort "The descriptor to republish cannot be read: #{error.message.lines.first.strip}"
end
object = %r{\A#{Regexp.escape(prefix)}objects/[0-9a-f]{64}\.#{Regexp.escape(NativePartsFormat::ASSET_FORMATS.fetch(part))}\z}
abort "The descriptor's asset #{asset.inspect} is not a #{part} #{host_target} object on #{origin}" unless
    asset.is_a?(String) && object.match?(asset)
puts asset
