# The native release gate (spec §7.3, §9.4): run before a native Desktop is published, with the parts
# policy that build compiled in. It passes only when an installed Desktop with that policy would find
# something to download and accept it, and the policy is one for real people.
#
#   ruby desktop/scripts/check-native-parts-release.rb --policy POLICY.json --expect-public-key KEY
#
# KEY is the parts public key the release trusts, the repository variable
# OPENBOT_NATIVE_PARTS_PUBLIC_KEY. The key a Desktop trusts is the one committed in its policy, which a
# pull request review approves; the variable only has to agree with it, so changing the variable alone
# can stop a release but never swaps the key.
#
# Refused without any download, every reason listed:
#   - a policy Desktop's reader refuses (fields, kind, version, host target, provider, keys, origins,
#     descriptor URLs, capabilities), read as strictly as native_parts.rs reads it;
#   - a proof policy: `proof_root_ca`, a channel named `proof`, or an origin that is loopback, private,
#     link-local or an IP address at all (releases are served from a host name);
#   - an origin that is not the release origin, https://downloads.copilotkit.ai (another account's
#     bucket has a public host name too);
#   - a CI build's policy: `ci_no_keys`, or no keys;
#   - no release key given (the variable is empty), the key placeholder still in the policy, or keys
#     that are not exactly the release key (a proof key, a test key, or one nobody approved);
#   - a channel other than `stable`, or a `stable` policy that is not, byte for byte, the committed
#     stable policy for its host target
#     (desktop/src-tauri/native-parts-policy.stable.json, native-parts-policy.windows.stable.json);
#   - a descriptor URL that is not the hosting layout's channel descriptor on one of the origins.
#
# Then, for every part the policy names (runtime and guest, on its one host target): fetch the channel's
# descriptor over HTTPS with the system's roots and no redirects, and refuse when
#   - it is not served (no descriptor: the Desktop would find nothing to download);
#   - no key in the policy signed it, or it is not a descriptor Desktop accepts for this part, host
#     target and channel (publish-native-part.rb --check-upload makes those checks);
#   - its asset is not on one of the policy's origins at the part's object path;
#   - the policy's minimum is below the descriptor's floor (minimum_eligible_sequence), which a new
#     install, with no floor of its own, would then not keep to;
#   - its sequence is below the policy's minimum, or its compatibility is not this Desktop's: a newer
#     launcher, another database layout, another guest data layout, or a guest whose firmware and boot
#     policy are not what the runtime provides;
#   - its asset is not served at the length it names (HEAD);
#   - for the guest: its asset is not the image desktop/native-vnext/guest-image/pinned.json pins for
#     the host target's architecture, or that image's Computer (stockComputerRelease, from its build
#     receipt) is not a vX.Y.Z tag or not the release guest-image/recipe.json names. The release
#     build's check-release-pin.rb holds that release to a published one, no newer than the release.
#
# Exit 0: every check passed. Exit 1: refused; every reason is printed.
#
# Test-only flags, refused when CI is set so a workflow step can never use them:
#   --connect-to ORIGIN=BASE  send requests for ORIGIN to BASE (an HTTPS origin), same path
#   --ca-file PEM             trust this root instead of the system's
#   --committed-dir DIR       read the committed stable policies from DIR instead of src-tauri/
#   --guest-pins PATH         read the guest pins from PATH instead of guest-image/pinned.json
#   --guest-recipe PATH       read the guest recipe from PATH instead of guest-image/recipe.json
require "base64"
require "digest"
require "ipaddr"
require "json"
require "net/http"
require "open3"
require "openssl"
require "optparse"
require "rbconfig"
require "set"
require "strscan"
require "tmpdir"
require "uri"
require_relative "native_parts_format"

PUBLISHER = File.join(__dir__, "publish-native-part.rb")
POLICY_LIMIT = 64 * 1024
DOCUMENT_LIMIT = 64 * 1024
NAME = /\A[a-z0-9][a-z0-9.-]{0,63}\z/
# The committed stable policy for each host target: a stable release compiles in exactly these bytes.
COMMITTED_DIR = File.expand_path("../src-tauri", __dir__)
STABLE_POLICIES = {
    "aarch64-apple-darwin" => "native-parts-policy.stable.json",
    "x86_64-pc-windows-msvc" => "native-parts-policy.windows.stable.json",
}.freeze
KEY_PLACEHOLDER = "REPLACE_WITH_"
# The one origin a release's parts are served from (downloads-sync.yml, native-part-publish.yml).
RELEASE_ORIGIN = "https://downloads.copilotkit.ai"
# The guest images a release may ship, with the Computer release each was built from, and the
# recipe that names that release.
GUEST_PINS = File.expand_path("../native-vnext/guest-image/pinned.json", __dir__)
GUEST_RECIPE = File.expand_path("../native-vnext/guest-image/recipe.json", __dir__)
GUEST_ARCH = { "aarch64-apple-darwin" => "arm64", "x86_64-pc-windows-msvc" => "amd64" }.freeze

options = { connect_to: {} }
parser = OptionParser.new do |opts|
    opts.banner = "Usage: ruby check-native-parts-release.rb --policy POLICY.json --expect-public-key KEY"
    opts.on("--policy PATH") { |value| options[:policy] = value }
    opts.on("--expect-public-key KEY") { |value| options[:release_key] = value }
    opts.on("--committed-dir DIR") { |value| options[:committed_dir] = value }
    opts.on("--connect-to MAPPING") do |value|
        from, to = value.split("=", 2)
        abort "--connect-to takes ORIGIN=BASE, not #{value.inspect}" unless from && to
        options[:connect_to][from] = to
    end
    opts.on("--ca-file PATH") { |value| options[:ca_file] = value }
    opts.on("--guest-pins PATH") { |value| options[:guest_pins] = value }
    opts.on("--guest-recipe PATH") { |value| options[:guest_recipe] = value }
end
begin
    parser.parse!(ARGV)
rescue OptionParser::ParseError => error
    abort "#{error.message}\n#{parser.banner}"
end
abort "Unexpected arguments: #{ARGV.join(' ')}\n#{parser.banner}" unless ARGV.empty?
abort parser.banner unless options[:policy]
if ENV["CI"].to_s != "" && (!options[:connect_to].empty? || options[:ca_file] || options[:committed_dir] ||
                            options[:guest_pins] || options[:guest_recipe])
    abort "--connect-to, --ca-file, --committed-dir, --guest-pins and --guest-recipe are for local tests only; " \
          "they are refused when CI is set"
end

def say(status, text)
    puts "#{status.ljust(8)}#{text}"
end

# The first key an object of valid JSON repeats, decoded, or nil. Desktop's serde reader refuses a
# repeated key; JSON.parse keeps the last one, and json 2.11 and 2.12 merge them before any
# object_class sees them, so the text itself is read: a string followed by ":" is a key of the
# innermost open object.
def repeated_key(text)
    scanner = StringScanner.new(text)
    open = []
    until scanner.eos?
        if scanner.scan(/"(?:[^"\\]|\\.)*"/m)
            token = scanner.matched
            scanner.skip(/\s*/)
            next unless open.last && scanner.check(/:/)
            key = JSON.parse("[#{token}]").first
            return key unless open.last.add?(key)
        elsif scanner.skip(/\{/)
            open.push(Set.new)
        elsif scanner.skip(/\[/)
            open.push(nil)
        elsif scanner.skip(/[\]}]/)
            open.pop
        elsif !scanner.skip(/[^"{}\[\]\/]+/)
            # A "/" outside a string (a comment, which JSON.parse takes and serde doesn't) or a lone
            # quote: fail closed.
            raise JSON::ParserError, "it is not plain JSON"
        end
    end
    nil
end

def strict_json(bytes)
    text = bytes.dup.force_encoding(Encoding::UTF_8)
    raise JSON::ParserError, "it is not UTF-8 text" unless text.valid_encoding?
    document = JSON.parse(text, allow_nan: false)
    key = repeated_key(text)
    raise JSON::ParserError, "duplicate key #{key.inspect}" if key
    document
end

# An exact HTTPS origin as the url crate writes it back: lowercase host, a port only when not 443.
def exact_origin?(text)
    uri = URI(text)
    uri.scheme == "https" && uri.host && uri.userinfo.nil? && uri.path.to_s.empty? && uri.query.nil? &&
        uri.fragment.nil? && text == "https://#{uri.host}#{uri.port == 443 ? '' : ":#{uri.port}"}"
rescue URI::InvalidURIError
    false
end

# Releases are served from a public host name: never loopback, a private or link-local address, or
# an IP literal at all.
def release_host_problem(host)
    bare = host.delete_prefix("[").delete_suffix("]")
    return "is loopback" if bare == "localhost" || bare.end_with?(".localhost")
    address = begin
        IPAddr.new(bare)
    rescue IPAddr::InvalidAddressError, IPAddr::AddressFamilyError
        nil
    end
    return nil unless address
    return "is loopback" if address.loopback? || bare == "0.0.0.0" || bare == "::"
    return "is a private or link-local address" if address.private? || address.link_local?
    "is an IP address, not a host name"
end

refusals = []
refuse = ->(reason) { refusals << reason }

policy_path = File.expand_path(options[:policy])
bytes = begin
    File.binread(policy_path)
rescue SystemCallError => error
    abort "The policy cannot be read: #{error.message}"
end
abort "The policy is larger than Desktop reads" if bytes.bytesize > POLICY_LIMIT
policy = begin
    strict_json(bytes)
rescue JSON::ParserError => error
    abort "The policy is not one Desktop reads: #{error.message.lines.first.strip}"
end
abort "The policy is not a JSON object" unless policy.is_a?(Hash)
say("POLICY", "#{policy_path} (sha256 #{Digest::SHA256.hexdigest(bytes)})")

# Desktop's reader (native_parts.rs PartsPolicy::parse).
allowed = NativePartsFormat::POLICY_FIELDS + NativePartsFormat::POLICY_OPTIONAL_FIELDS
(policy.keys - allowed).each { |field| refuse.call("the policy has an unknown field #{field.inspect}") }
(NativePartsFormat::POLICY_FIELDS - policy.keys).each { |field| refuse.call("the policy has no #{field.inspect}") }
unless policy["kind"] == NativePartsFormat::POLICY_KIND && policy["version"] == NativePartsFormat::POLICY_VERSION
    refuse.call("the policy's kind and version are not #{NativePartsFormat::POLICY_KIND} v#{NativePartsFormat::POLICY_VERSION}")
end
host_target = policy["host_target"]
unless NativePartsFormat::HOST_TARGETS.include?(host_target)
    refuse.call("the policy's host target #{host_target.inspect} is not one Desktop ships for")
end
unless NativePartsFormat::PROVIDERS.include?(policy["provider"])
    refuse.call("the policy names an unknown provider #{policy['provider'].inspect}")
end
channel = policy["channel"]
unless channel.is_a?(String) && NativePartsFormat::CHANNEL_PATTERN.match?(channel) && channel.length <= 64
    refuse.call("the policy's channel #{channel.inspect} is not lowercase letters, digits and dashes")
end

# What makes a policy a proof or CI policy, never a release.
refuse.call("the policy carries proof_root_ca: it is a proof build's policy") if policy.key?("proof_root_ca")
refuse.call("the policy's channel is \"proof\": it is a proof build's policy") if channel == "proof"
refuse.call("the policy sets ci_no_keys: it is a CI build's policy that nothing verifies") if policy.key?("ci_no_keys")

keys = policy["keys"]
if !keys.is_a?(Array) || keys.empty?
    refuse.call("the policy has no signing keys: no descriptor could verify")
    keys = []
end
keys.each do |key|
    if key.is_a?(String) && key.start_with?(KEY_PLACEHOLDER)
        refuse.call("the policy still holds the key placeholder #{key.inspect}: commit the real parts public key")
        next
    end
    raw = key.is_a?(String) ? (Base64.strict_decode64(key) rescue "") : ""
    refuse.call("the policy key #{key.inspect} is not 32 bytes of base64") unless raw.bytesize == 32
end

# The release key: the repository variable, which must name the key the policy commits, and only it.
release_key = options[:release_key].to_s
if release_key.empty?
    refuse.call("no release key was given: OPENBOT_NATIVE_PARTS_PUBLIC_KEY is empty or unset")
elsif keys != [release_key]
    refuse.call("the policy's keys #{keys.inspect} are not exactly the release key #{release_key.inspect}: " \
        "a proof or test key, or one the repository variable does not name")
end

# A release is on stable, and its policy is the committed one for its host target, byte for byte.
if channel != "stable" && channel != "proof"
    refuse.call("a release is on channel stable, not #{channel.inspect}")
elsif channel == "stable"
    name = STABLE_POLICIES[host_target]
    committed = name && File.join(options[:committed_dir] || COMMITTED_DIR, name)
    if committed.nil? || !File.file?(committed)
        refuse.call("there is no committed stable policy for #{host_target.inspect}")
    elsif File.binread(committed) != bytes
        refuse.call("a stable policy must be the committed #{name}, and this one differs from it")
    end
end

origins = policy["origins"]
if !origins.is_a?(Array) || origins.empty?
    refuse.call("the policy has no origins")
    origins = []
end
origins.each do |origin|
    unless origin.is_a?(String) && exact_origin?(origin)
        refuse.call("the origin #{origin.inspect} is not an exact HTTPS origin")
        next
    end
    problem = release_host_problem(URI(origin).host)
    if problem
        refuse.call("the origin #{origin} #{problem}: it is a proof feed, not a release")
    elsif origin != RELEASE_ORIGIN
        # A public host name is not enough: a bucket's own address in any account is one too.
        refuse.call("the origin #{origin} is not the release origin #{RELEASE_ORIGIN}")
    end
end

descriptors = policy["descriptors"]
if descriptors.is_a?(Hash) && descriptors.keys.sort == NativePartsFormat::POLICY_DESCRIPTOR_FIELDS.sort
    NativePartsFormat::PARTS.each do |part|
        url = descriptors[part]
        expected = NativePartsFormat.current_descriptor_path(part, host_target.to_s, channel.to_s)
        unless url.is_a?(String) && origins.any? { |origin| url == "#{origin}/#{expected}" }
            refuse.call("the #{part} descriptor URL #{url.inspect} is not #{expected} on one of the policy's origins")
        end
    end
else
    refuse.call("the policy's descriptors are not exactly #{NativePartsFormat::POLICY_DESCRIPTOR_FIELDS.join(' and ')}")
end

capabilities = policy["capabilities"]
if capabilities.is_a?(Hash) && capabilities.keys.sort == NativePartsFormat::POLICY_CAPABILITY_FIELDS.sort
    launcher = capabilities["launcher"]
    refuse.call("the policy's launcher #{launcher.inspect} is not from 1 to 4294967295") unless
        launcher.is_a?(Integer) && launcher.between?(1, (1 << 32) - 1)
    %w[database_layout guest_data_layout].each do |field|
        refuse.call("the policy's #{field} #{capabilities[field].inspect} is not a short lowercase name") unless
            capabilities[field].is_a?(String) && NAME.match?(capabilities[field])
    end
else
    refuse.call("the policy's capabilities are not exactly #{NativePartsFormat::POLICY_CAPABILITY_FIELDS.join(', ')}")
end
%w[minimum_runtime_sequence minimum_guest_sequence].each do |field|
    refuse.call("the policy's #{field} is not from 0 to #{NativePartsFormat::MAX_SEQUENCE}") unless
        policy[field].is_a?(Integer) && policy[field].between?(0, NativePartsFormat::MAX_SEQUENCE)
end

unless refusals.empty?
    refusals.each { |reason| say("REFUSED", reason) }
    puts "Release gate: REFUSED (#{refusals.size} reasons; nothing was downloaded)"
    exit 1
end
say("OK", "a release policy: #{host_target}, channel #{channel}, #{keys.size} key(s), origins #{origins.join(', ')}")

# HTTPS with the system's roots (or the test-only CA), no redirects, short timeouts.
def https(method, url, connect_to, ca_file)
    uri = URI(url)
    origin = "https://#{uri.host}#{uri.port == 443 ? '' : ":#{uri.port}"}"
    target = connect_to.key?(origin) ? URI(connect_to.fetch(origin)) : uri
    http = Net::HTTP.new(target.host, target.port)
    http.use_ssl = true
    http.verify_mode = OpenSSL::SSL::VERIFY_PEER
    if ca_file
        http.ca_file = ca_file
    else
        http.cert_store = OpenSSL::X509::Store.new.tap(&:set_default_paths)
    end
    http.open_timeout = 20
    http.read_timeout = 60
    request = method == :head ? Net::HTTP::Head.new(uri.request_uri) : Net::HTTP::Get.new(uri.request_uri)
    http.start { |session| session.request(request) }
end

def verify_descriptor(body, part, host_target, channel, keys)
    reasons = []
    Dir.mktmpdir("release-gate-") do |directory|
        file = File.join(directory, "descriptor.json")
        File.binwrite(file, body)
        keys.each do |key|
            _, error, status = Open3.capture3(RbConfig.ruby, PUBLISHER, "--check-upload", file, "--part", part,
                "--host-target", host_target, "--channel", channel, "--expect-public-key", key)
            return [key, nil] if status.success?
            reasons << error.strip
        end
    end
    unsigned = reasons.all? { |reason| reason.include?("not signed by the parts key") }
    [nil, unsigned ? "no key in the policy signed it" : reasons.reject { |reason| reason.include?("not signed") }.first]
end

# The channel's guest must be the image pinned.json pins for this architecture, built from the
# Computer release recipe.json names.
def guest_release_problem(sha256, host_target, options)
    pin = JSON.parse(File.read(options[:guest_pins] || GUEST_PINS))[GUEST_ARCH.fetch(host_target, "")]
    release = JSON.parse(File.read(options[:guest_recipe] || GUEST_RECIPE)).dig("stockComputer", "release").to_s
    return ["recipe.json names the Computer #{release.inspect}, not a vX.Y.Z release"] unless release.match?(/\Av\d+\.\d+\.\d+\z/)
    return ["pinned.json pins no guest for #{host_target}"] unless pin.is_a?(Hash)
    problems = []
    problems << "the channel's guest #{sha256} is not the one pinned.json pins (#{pin['sha256']})" unless pin["sha256"] == sha256
    unless pin["stockComputerRelease"] == release
        problems << "its Computer is #{pin['stockComputerRelease'].inspect}, recipe.json names #{release}"
    end
    say("OK", "guest: #{sha256} is pinned.json's, built from Computer #{release}") if problems.empty?
    problems
rescue SystemCallError, JSON::ParserError => error
    ["the guest pins or recipe cannot be read (#{error.class}: #{error.message.lines.first.to_s.strip})"]
end

failures = []
failed = ->(text) { failures << text; say("FAIL", text) }
runtime_provides = nil
NativePartsFormat::PARTS.each do |part|
    url = descriptors.fetch(part)
    response = begin
        https(:get, url, options[:connect_to], options[:ca_file])
    rescue OpenSSL::SSL::SSLError, SystemCallError, Net::OpenTimeout, Net::ReadTimeout, SocketError, IOError => error
        failed.call("#{part}: #{url} could not be fetched (#{error.class}: #{error.message.lines.first.to_s.strip})")
        next
    end
    unless response.code == "200"
        failed.call("#{part}: #{url} answered HTTP #{response.code}: no descriptor is published on #{channel} for " \
            "#{host_target}, so this Desktop would find nothing to download")
        next
    end
    body = response.body.to_s.b
    if body.bytesize > DOCUMENT_LIMIT
        failed.call("#{part}: the descriptor is larger than Desktop reads")
        next
    end
    key, problem = verify_descriptor(body, part, host_target, channel, keys)
    unless key
        failed.call("#{part}: the descriptor at #{url} is refused: #{problem}")
        next
    end
    payload = JSON.parse(Base64.strict_decode64(JSON.parse(body).fetch("payload")))
    sequence = payload.fetch("sequence")
    asset = payload.fetch("asset")
    compatibility = payload.fetch("compatibility")
    say("OK", "#{part}: sequence #{sequence} (floor #{payload['minimum_eligible_sequence']}) signed by #{key}")

    object = NativePartsFormat.object_path(part, host_target, asset.fetch("sha256"))
    unless origins.any? { |origin| asset.fetch("uri") == "#{origin}/#{object}" }
        failed.call("#{part}: its asset #{asset['uri']} is not #{object} on one of the policy's origins")
    end
    minimum = policy.fetch("minimum_#{part}_sequence")
    failed.call("#{part}: sequence #{sequence} is below the policy's minimum #{minimum}") if sequence < minimum
    # A new install has no floor of its own: it takes anything at or above the policy's minimum. So the
    # minimum is raised with the channel's floor at every release, and a minimum below it is refused.
    floor = payload.fetch("minimum_eligible_sequence")
    if minimum < floor
        failed.call("#{part}: the policy's minimum_#{part}_sequence #{minimum} is below the published floor #{floor}: " \
            "raise it in the committed policy, or a new install takes a part the channel has retired")
    end
    if compatibility.fetch("minimum_launcher") > capabilities.fetch("launcher")
        failed.call("#{part}: it needs launcher #{compatibility['minimum_launcher']}; this Desktop has " \
            "#{capabilities['launcher']}")
    end
    if part == "runtime"
        unless compatibility.fetch("database_layout") == capabilities.fetch("database_layout")
            failed.call("runtime: its database layout #{compatibility['database_layout']} is not this Desktop's " \
                "#{capabilities['database_layout']}")
        end
        runtime_provides = payload.fetch("provides")
    else
        unless compatibility.fetch("data_layout") == capabilities.fetch("guest_data_layout")
            failed.call("guest: its data layout #{compatibility['data_layout']} is not this Desktop's " \
                "#{capabilities['guest_data_layout']}")
        end
        if runtime_provides.nil?
            failed.call("guest: no runtime was accepted, so its firmware and boot policy cannot be matched")
        elsif compatibility.values_at("firmware", "boot_policy") != runtime_provides.values_at("firmware", "boot_policy")
            failed.call("guest: it needs firmware #{compatibility['firmware']} and boot policy " \
                "#{compatibility['boot_policy']}; the published runtime provides #{runtime_provides['firmware']} " \
                "and #{runtime_provides['boot_policy']}")
        end
        guest_release_problem(asset.fetch("sha256"), host_target, options).each { |problem| failed.call("guest: #{problem}") }
    end

    head = begin
        https(:head, asset.fetch("uri"), options[:connect_to], options[:ca_file])
    rescue OpenSSL::SSL::SSLError, SystemCallError, Net::OpenTimeout, Net::ReadTimeout, SocketError, IOError => error
        failed.call("#{part}: its asset could not be reached (#{error.class}: #{error.message.lines.first.to_s.strip})")
        next
    end
    if head.code == "200" && head["content-length"].to_i == asset.fetch("byte_length")
        say("OK", "#{part}: asset #{asset['uri']} is served, #{asset['byte_length']} bytes")
    else
        failed.call("#{part}: its asset #{asset['uri']} answered HTTP #{head.code} with #{head['content-length'].inspect} " \
            "bytes; the descriptor names #{asset['byte_length']}")
    end
end

if failures.empty?
    puts "Release gate: PASSED (#{host_target}, channel #{channel})"
else
    puts "Release gate: REFUSED (#{failures.size} reasons)"
    exit 1
end
