# Refuses a first_on_channel publish (native-part-publish.yml) that is not the first, so a missing or
# unreadable channel descriptor or feed can never reset what Desktop keeps to (a part's floor, the
# feed's version). A public read never decides it: a 200 means published, and a 403 or 404 from the
# public address does not say a key is absent. Only the bucket, through the S3 API, does.
#   - a part (runtime, guest) or the Desktop feed (desktop), target and channel named in the
#     committed record of first publishes (desktop/src-tauri/native-parts-first-published.json)
#     has been published: refused;
#   - with --published-keys FILE (the bucket's keys under the channel, as
#     `aws s3api list-objects-v2 --query 'Contents[].Key' --output json` prints them), any key that
#     --allow or --allow-prefix does not name (this run's own, on a re-run) means it has been
#     published: refused.
#
#   ruby check-first-publish.rb --part P --host-target T --channel C
#       [--published-keys FILE (--allow KEY | --allow-prefix PREFIX)]
#
# The channel's keys are native/<part>/<target>/<channel>/ for a part, and native/desktop/<target>/
# for the feed (its channel is latest; each version's archive sits beside it). --record FILE (another
# record) is for tests only, and refused under CI.
require "json"
require "optparse"
require_relative "native_parts_format"

RECORD = File.join(__dir__, "..", "src-tauri", "native-parts-first-published.json")
WHAT = NativePartsFormat::PARTS + ["desktop"]

options = {}
OptionParser.new do |opts|
    opts.on("--part PART") { |value| options[:part] = value }
    opts.on("--host-target TARGET") { |value| options[:host_target] = value }
    opts.on("--channel CHANNEL") { |value| options[:channel] = value }
    opts.on("--published-keys FILE") { |value| options[:published_keys] = value }
    opts.on("--allow KEY") { |value| options[:allow] = value }
    opts.on("--allow-prefix PREFIX") { |value| options[:allow_prefix] = value }
    opts.on("--record FILE") { |value| options[:record] = value }
end.parse!(ARGV)

part, host_target, channel = options.values_at(:part, :host_target, :channel)
abort "Usage: ruby check-first-publish.rb --part P --host-target T --channel C " \
    "[--published-keys FILE (--allow KEY | --allow-prefix PREFIX)]" unless part && host_target && channel && ARGV.empty?
abort "--part must be one of #{WHAT.join(', ')}" unless WHAT.include?(part)
abort "--host-target must be one of #{NativePartsFormat::HOST_TARGETS.join(', ')}" unless
    NativePartsFormat::HOST_TARGETS.include?(host_target)
abort "--channel must be lowercase letters, digits and dashes" unless /\A[a-z0-9][a-z0-9-]{0,63}\z/.match?(channel)
abort "The Desktop feed's channel is latest" if part == "desktop" && channel != "latest"
abort "--record is for tests only: it is refused when CI is set" if options[:record] && !ENV["CI"].to_s.empty?
allowances = options.values_at(:allow, :allow_prefix).compact
abort "--published-keys needs exactly one of --allow or --allow-prefix" if options[:published_keys] && allowances.size != 1
abort "--allow and --allow-prefix go with --published-keys" if !options[:published_keys] && !allowances.empty?

record = JSON.parse(File.read(options[:record] || RECORD))
entries = record.fetch("published")
abort "The first-publish record must list objects with part, host_target and channel" unless
    entries.is_a?(Array) && entries.all? { |entry| entry.is_a?(Hash) && entry.keys.sort == %w[channel host_target part] }
if entries.include?({ "part" => part, "host_target" => host_target, "channel" => channel })
    abort "#{part} #{host_target} #{channel} is in the committed first-publish record " \
        "(desktop/src-tauri/native-parts-first-published.json): it has been published, so this is not its " \
        "first publish. Dispatch without first_on_channel."
end

if options[:published_keys]
    prefix = part == "desktop" ? "native/desktop/#{host_target}/" : "native/#{part}/#{host_target}/#{channel}/"
    if options[:allow]
        abort "--allow #{options[:allow]} is not a numbered descriptor under #{prefix}descriptors/" unless
            part != "desktop" && %r{\A#{Regexp.escape(prefix)}descriptors/[1-9][0-9]*\.json\z}.match?(options[:allow])
        allowed = ->(key) { key == options[:allow] }
    else
        abort "--allow-prefix #{options[:allow_prefix]} is not a version's folder under #{prefix}" unless
            part == "desktop" && %r{\A#{Regexp.escape(prefix)}[0-9][0-9A-Za-z.+-]*/\z}.match?(options[:allow_prefix]) &&
            !options[:allow_prefix].start_with?("#{prefix}latest/")
        allowed = ->(key) { key.start_with?(options[:allow_prefix]) }
    end
    listed = JSON.parse(File.read(options[:published_keys]))
    listed = [] if listed.nil?
    abort "The bucket listing is not a list of keys" unless listed.is_a?(Array) && listed.all?(String)
    abort "The bucket listing names a key outside #{prefix}" unless listed.all? { |key| key.start_with?(prefix) }
    others = listed.reject(&allowed)
    unless others.empty?
        abort "#{part} #{host_target} #{channel} already has objects in the bucket (#{others.first(3).join(', ')}" \
            "#{others.size > 3 ? ', ...' : ''}): it has been published, so this is not its first publish."
    end
    puts "#{part} #{host_target} #{channel}: the bucket holds nothing for it, so this is its first publish"
else
    puts "#{part} #{host_target} #{channel}: not in the first-publish record"
end
