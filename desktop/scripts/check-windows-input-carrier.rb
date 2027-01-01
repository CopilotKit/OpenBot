#!/usr/bin/env ruby
# A prebuilt Windows native input carries the network carrier (computer-vm/bin/qemu-egress.exe) as
# it was built at the input's source commit. It is used only when that commit's qemu-egress source
# is the release commit's, tree for tree; otherwise the input must be built again from the release.
# The same holds for every other part the input is built from in this repository, the licence
# helper (intelligence/bin/operator-license.mjs) included (native_input_sources.rb).
#
#   ruby check-windows-input-carrier.rb --repo DIR --source-sha SHA --release-commit SHA
require "open3"
require "optparse"
require_relative "native_input_sources"

CARRIER = "desktop/native-vnext/qemu-egress"

options = {}
OptionParser.new do |opts|
    opts.on("--repo DIR") { |value| options[:repo] = value }
    opts.on("--source-sha SHA") { |value| options[:source] = value }
    opts.on("--release-commit SHA") { |value| options[:release] = value }
end.parse!
repo, source, release = options.values_at(:repo, :source, :release)
abort "Usage: check-windows-input-carrier.rb --repo DIR --source-sha SHA --release-commit SHA" unless repo && source && release
[source, release].each { |sha| abort "#{sha.inspect} is not a 40-hex commit" unless /\A[0-9a-f]{40}\z/.match?(sha) }

tree = lambda do |commit|
    out, status = Open3.capture2e("git", "-C", repo, "rev-parse", "--verify", "--quiet", "#{commit}^{commit}")
    abort "The input's source commit #{commit} is not in this checkout: refused" unless status.success? && out.strip == commit
    out, status = Open3.capture2e("git", "-C", repo, "rev-parse", "--verify", "--quiet", "#{commit}:#{CARRIER}")
    abort "#{commit} has no #{CARRIER}: refused" unless status.success?
    out.strip
end
built = tree.call(source)
wanted = tree.call(release)
unless built == wanted
    abort "The Windows input's carrier was built at #{source[0, 12]}, whose #{CARRIER} (#{built[0, 12]}) is not the " \
          "release commit's (#{wanted[0, 12]}): build the Windows input again from #{release[0, 12]}"
end
puts "The Windows input's carrier source is the same as the release commit's (#{CARRIER} #{wanted[0, 12]})"

# Every other part, the licence helper included, was built at the same source commit.
NativeInputSources.check(repo, source, release, NativeInputSources::WINDOWS, "Windows input")
