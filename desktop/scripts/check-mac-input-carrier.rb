#!/usr/bin/env ruby
# An approved Apple Silicon native input carries the network carrier (computer-vm/bin/qemu-egress),
# built by rebuild-native-mac-input.rb at the commit its computer-vm/provenance.json records. It is
# used only when that commit's qemu-egress source is the release commit's, tree for tree; otherwise
# the input must be rebuilt from the release commit. As check-windows-input-carrier.rb for Windows.
#
#   ruby check-mac-input-carrier.rb --repo DIR --input DIR --release-commit SHA
require "json"
require "open3"
require "optparse"

CARRIER = "desktop/native-vnext/qemu-egress"
RECORD = "computer-vm/provenance.json"

options = {}
OptionParser.new do |opts|
    opts.on("--repo DIR") { |value| options[:repo] = value }
    opts.on("--input DIR") { |value| options[:input] = value }
    opts.on("--release-commit SHA") { |value| options[:release] = value }
end.parse!
repo, input, release = options.values_at(:repo, :input, :release)
abort "Usage: check-mac-input-carrier.rb --repo DIR --input DIR --release-commit SHA" unless repo && input && release

record = File.join(input, RECORD)
abort "The Mac input has no #{RECORD}: rebuild it with rebuild-native-mac-input.rb" unless File.file?(record)
source = begin
    JSON.parse(File.read(record)).dig("qemu_egress", "commit")
rescue JSON::ParserError
    nil
end
abort "The Mac input's #{RECORD} records no qemu_egress commit: rebuild it with rebuild-native-mac-input.rb" unless source
[source, release].each { |sha| abort "#{sha.inspect} is not a 40-hex commit" unless /\A[0-9a-f]{40}\z/.match?(sha) }

tree = lambda do |commit|
    out, status = Open3.capture2e("git", "-C", repo, "rev-parse", "--verify", "--quiet", "#{commit}^{commit}")
    abort "The input's carrier commit #{commit} is not in this checkout: refused" unless status.success? && out.strip == commit
    out, status = Open3.capture2e("git", "-C", repo, "rev-parse", "--verify", "--quiet", "#{commit}:#{CARRIER}")
    abort "#{commit} has no #{CARRIER}: refused" unless status.success?
    out.strip
end
built = tree.call(source)
wanted = tree.call(release)
unless built == wanted
    abort "The Mac input's carrier was built at #{source[0, 12]}, whose #{CARRIER} (#{built[0, 12]}) is not the " \
          "release commit's (#{wanted[0, 12]}): rebuild the Mac input from #{release[0, 12]}"
end
puts "The Mac input's carrier source is the same as the release commit's (#{CARRIER} #{wanted[0, 12]})"
