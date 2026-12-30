#!/usr/bin/env ruby
# An approved Apple Silicon native input carries the network carrier (computer-vm/bin/qemu-egress),
# built by rebuild-native-mac-input.rb at the commit its computer-vm/provenance.json records. It is
# used only when that commit's qemu-egress source is the release commit's, tree for tree; otherwise
# the input must be rebuilt from the release commit. As check-windows-input-carrier.rb for Windows.
# The licence helper (intelligence/bin/operator-license.mjs) is held the same way: its sha256 must be
# the one provenance.json records for rebuild-native-mac-input.rb's build of it, and its source at the
# recorded commit the release commit's (native_input_sources.rb). The policy markers
# (guest-policy-runtime, recorder-runtime) must be the release commit's bytes. provenance.json must
# record the server's backend commit as containing every NativeInputSources::BACKEND commit.
#
# Not checked here: base.qcow2. build-native-runtime.rb takes it out of the runtime; the guest that
# ships is built by guest-image.yml on main and published only when its receipt matches
# desktop/native-vnext/guest-image/pinned.json (native-part-publish.yml). The Intelligence-built
# programs are pinned by the approved input's manifest sha256 (native-runtime-inputs.json); the
# Intelligence commit that manifest records must be the one the licence helper was built with.
#
#   ruby check-mac-input-carrier.rb --repo DIR --input DIR --release-commit SHA
require "digest"
require "json"
require "open3"
require "optparse"
require_relative "native_input_sources"
require_relative "native_runtime_shipping"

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

# The licence helper: the shipped bytes are the ones rebuild-native-mac-input.rb built and recorded,
# and it built them at a commit whose helper source and verifier pin are the release commit's. The
# stage spec's source_sha is not evidence: an old helper can sit under a spec naming any commit.
helper = JSON.parse(File.read(record))["operator_license"]
unless helper.is_a?(Hash) && helper["commit"].is_a?(String) && helper["sha256"].is_a?(String)
    abort "The Mac input's #{RECORD} records no operator_license build: rebuild it with rebuild-native-mac-input.rb"
end
shipped = File.join(input, NativeInputSources::HELPER_FILE)
abort "The Mac input has no #{NativeInputSources::HELPER_FILE}: refused" unless File.file?(shipped)
unless Digest::SHA256.file(shipped).hexdigest == helper["sha256"]
    abort "The Mac input's #{NativeInputSources::HELPER_FILE} is not the helper its provenance records: " \
          "rebuild it with rebuild-native-mac-input.rb"
end
NativeInputSources.check(repo, helper["commit"], release, NativeInputSources::MAC, "Mac input")

# The Intelligence-built programs manifest.json records (intelligence-api, the gateway, the
# migrations, the web files): recorded, and at the Intelligence commit rebuild-native-mac-input.rb
# built the licence helper with.
manifest = begin
    JSON.parse(File.read(File.join(input, "manifest.json")))
rescue Errno::ENOENT, JSON::ParserError
    nil
end
built_from = manifest.is_a?(Hash) ? manifest["intelligence_commit"] : nil
unless /\A[0-9a-f]{40}\z/.match?(built_from.to_s) && built_from == helper["intelligence_commit"]
    abort "The Mac input's manifest.json intelligence_commit is #{built_from.nil? ? 'missing' : built_from.to_s[0, 12]}, " \
          "not the one its licence helper was built with (#{helper['intelligence_commit'].to_s[0, 12]}): build the Mac input again"
end
puts "The Mac input's Intelligence programs and licence helper are from one Intelligence commit (#{built_from[0, 12]})"

# The server (openbot/bin/openbot): provenance.json records the backend commit
# rebuild-native-mac-input.rb was given and the required commits it found in that commit's history.
# This checkout has no backend history, so the recorded list is what is checked: it must name every
# commit in the release commit's NativeInputSources::BACKEND.
backend = JSON.parse(File.read(record))["backend"]
unless backend.is_a?(Hash) && backend["commit"].is_a?(String) && /\A[0-9a-f]{40}\z/.match?(backend["commit"])
    abort "The Mac input's #{RECORD} records no backend commit: rebuild it with rebuild-native-mac-input.rb"
end
contains = backend["contains"].is_a?(Array) ? backend["contains"] : []
NativeInputSources::BACKEND.each do |commit, why|
    abort "The Mac input's backend #{backend['commit'][0, 12]} is not recorded as containing #{commit[0, 12]} (#{why}): " \
          "rebuild it with rebuild-native-mac-input.rb" unless contains.include?(commit)
end
puts "The Mac input's server's backend commit #{backend['commit'][0, 12]} contains every required commit " \
     "(#{NativeInputSources::BACKEND.size})"

# The policy markers Desktop starts the governed Computer and the Recorder by: exactly the release
# commit's (this checkout's native_runtime_shipping.rb), never an old input's.
{ NativeRuntimeShipping::GUEST_POLICY => NativeRuntimeShipping::GUEST_POLICY_VERSION,
  NativeRuntimeShipping::RECORDER => NativeRuntimeShipping::RECORDER_PROFILE }.each do |name, expected|
    path = File.join(input, name)
    abort "The Mac input's #{name} is not the release commit's #{expected.strip.inspect}: refused" unless
        File.file?(path) && File.binread(path) == expected
end
puts "The Mac input's policy markers are the release commit's"
