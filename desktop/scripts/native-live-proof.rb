# The native Self-Contained live lifecycle proof, end to end on this Mac, as CI runs it
# (.github/workflows/native-live.yml).
#
# From the approved native input and the export's tools (stage-native-export-tools.rb stages them
# here unless --export-tools names a folder it already staged) it builds the runtime (ad-hoc signed,
# as a proof feed takes it),
# signs it and the input's guest into a throwaway loopback feed with a throwaway key, CA and parts
# policy, serves that feed over HTTPS on 127.0.0.1, builds the Desktop tests with the policy
# compiled in, starts aimock, and runs the ignored live test
# `native_lifecycle_tests::self_contained_setup_from_a_verified_bundle_requires_operator_enrollment`
# with the owned front hand-off and the artifact round trip on: Prepare from the feed, enrollment,
# Start, the verified guest boot, then a page artifact made, stored, versioned, shown in the app
# (its contentUrl answers 200 HTML from the artifacts host), restored, exported and deleted.
#
# Nothing here is published, and every key it makes dies with the run.
#
# usage: ruby desktop/scripts/native-live-proof.rb --input DIR --manifest-sha256 PIN \
#            --license FILE --work DIR [--export-tools DIR]
require "base64"
require "digest"
require "fileutils"
require "json"
require "net/http"
require "open3"
require "openssl"
require "optparse"
require "rbconfig"
require "socket"
require "timeout"
require_relative "native_app_build"
# Not a default gem since Ruby 3.0: fail here, before the half-hour build, not at step 4.
begin
    require "webrick"
    require "webrick/https"
rescue LoadError
    abort "The proof serves its feed with WEBrick: gem install webrick"
end

REPO = File.expand_path("../..", __dir__)
TAURI = File.join(REPO, "desktop/src-tauri")
TARGET = "aarch64-apple-darwin"
CHANNEL = "proof"
CASE = "native_lifecycle_tests::self_contained_setup_from_a_verified_bundle_requires_operator_enrollment"

options = {}
OptionParser.new do |parser|
    parser.on("--input DIR") { |value| options[:input] = File.realpath(value) }
    parser.on("--manifest-sha256 PIN") { |value| options[:pin] = value }
    parser.on("--license FILE") { |value| options[:license] = File.realpath(value) }
    parser.on("--work DIR") { |value| options[:work] = value }
    parser.on("--export-tools DIR") { |value| options[:export_tools] = File.realpath(value) }
    # The picked engine: a moved Bot's engine by name ("CrewAI"), the image list the build is
    # pinned to (it names that engine's image by digest), an optional cache already holding its
    # tar, and whether this run proves the engine can't start (the person sees why).
    parser.on("--engine-pick NAME") { |value| options[:pick] = value }
    parser.on("--pinned-deployment FILE") { |value| options[:pinned] = File.realpath(value) }
    parser.on("--engine-cache DIR") { |value| options[:engine_cache] = File.realpath(value) }
    parser.on("--pick-refused") { options[:pick_refused] = true }
    # A cap on cargo's parallel jobs, for a Mac shared with other work.
    parser.on("--jobs N") { |value| options[:jobs] = value }
    # Build the runtime, the feed and the test binary, then stop before any VM starts.
    parser.on("--build-only") { options[:build_only] = true }
end.parse!
abort "--engine-pick needs --pinned-deployment" if options[:pick] && !options[:pinned]
abort "usage: --input DIR --manifest-sha256 PIN --license FILE --work DIR [--export-tools DIR]" unless
    options.values_at(:input, :pin, :license, :work).all?
abort "--manifest-sha256 must be 64 lowercase hex" unless /\A[0-9a-f]{64}\z/.match?(options[:pin])

WORK = File.realpath(FileUtils.mkdir_p(options[:work]).first)
def path(*parts) = File.join(WORK, *parts)
def now = Time.now.strftime("%-I:%M:%S %p %Z")
def say(text) = puts("[#{now}] #{text}")

def run!(*command, **opts)
    say("$ #{command.map(&:to_s).join(' ')}")
    output, status = Open3.capture2e(*command, **opts)
    output.each_line { |line| puts "    #{line}" }
    abort "#{File.basename(command.grep(String).first.to_s)} failed (exit #{status.exitstatus})" unless status.success?
    output
end

def private_file(file, bytes)
    File.open(file, File::WRONLY | File::CREAT | File::EXCL, 0o600) { |io| io.write(bytes) }
end

def certificate(subject:, issuer:, key:, signer:, serial:, ca:)
    cert = OpenSSL::X509::Certificate.new
    cert.version = 2
    cert.serial = serial
    cert.subject = OpenSSL::X509::Name.parse(subject)
    cert.issuer = issuer || cert.subject
    cert.public_key = key
    cert.not_before = Time.now - 300
    cert.not_after = Time.now + 2 * 24 * 3600
    factory = OpenSSL::X509::ExtensionFactory.new
    factory.subject_certificate = cert
    factory.issuer_certificate = cert
    if ca
        cert.add_extension(factory.create_extension("basicConstraints", "CA:TRUE", true))
        cert.add_extension(factory.create_extension("keyUsage", "keyCertSign,cRLSign", true))
        cert.add_extension(factory.create_extension("subjectKeyIdentifier", "hash", false))
    else
        cert.add_extension(factory.create_extension("basicConstraints", "CA:FALSE", true))
        cert.add_extension(factory.create_extension("keyUsage", "digitalSignature", true))
        cert.add_extension(factory.create_extension("extendedKeyUsage", "serverAuth", false))
        cert.add_extension(factory.create_extension("subjectAltName", "IP:127.0.0.1", false))
    end
    cert.sign(signer, OpenSSL::Digest.new("SHA256"))
    cert
end

# 1. The runtime, from the approved input and the export's tools, as build-native-runtime.rb builds
# a proof runtime. The tools are staged as the runtime publish stages them (native-part-publish.yml).
export_tools = options[:export_tools] || path("export-tools").tap do |staged|
    run!(RbConfig.ruby, File.join(REPO, "desktop/scripts/stage-native-export-tools.rb"), "--target", TARGET,
        "--cache", path("export-tools-cache"), "--out", staged)
end
# The web app and the artifacts kit, built here from this checkout's commit (everything they are built
# from must be clean), never taken from the input.
app_commit = run!("git", "-C", REPO, "rev-parse", "HEAD").strip
app_inputs, app_inputs_problem = NativeAppBuild.build_inputs(REPO, app_commit)
abort app_inputs_problem if app_inputs_problem
abort "#{app_inputs.join(", ")} have changes this commit does not hold; the runtime's app must be built from " \
    "a commit" unless run!("git", "-C", REPO, "status", "--porcelain", "--", *app_inputs).strip.empty?
FileUtils.rm_rf([File.join(REPO, "app/dist"), File.join(REPO, "app/dist-artifacts-kit")])
run!("bun", "run", "--cwd", File.join(REPO, "app"), "build")
run!("bun", "run", "artifacts:kit", chdir: REPO)
runtime_out = path("runtime-out")
run!(RbConfig.ruby, File.join(REPO, "desktop/scripts/build-native-runtime.rb"), "--input", options[:input],
    "--manifest-sha256", options[:pin], "--target", TARGET, "--export-tools", export_tools,
    "--app-dist", File.join(REPO, "app/dist"), "--artifacts-kit", File.join(REPO, "app/dist-artifacts-kit"),
    "--app-commit", app_commit, "--sign", "adhoc",
    "--out", runtime_out, "--label", "proof-ci")
qemu_img = File.join(runtime_out, "runtime/computer-vm/bin/qemu-img")
guest = File.join(options[:input], "computer-vm/base.qcow2")
abort "the approved input has no guest image at #{guest}" unless File.file?(guest)

# 2. A throwaway parts key, a throwaway CA and its 127.0.0.1 certificate, and the parts policy.
FileUtils.mkdir_p([path("keys"), path("tls"), path("feed"), path("home/tmp")])
parts_key = OpenSSL::PKey.generate_key("ED25519")
private_file(path("keys/proof.pem"), parts_key.private_to_pem)
public_key = Base64.strict_encode64(parts_key.public_to_der.byteslice(12, 32))
ca_key = OpenSSL::PKey::EC.generate("prime256v1")
ca = certificate(subject: "/CN=OpenBot native CI proof feed", issuer: nil, key: ca_key, signer: ca_key, serial: 1, ca: true)
server_key = OpenSSL::PKey::EC.generate("prime256v1")
server = certificate(subject: "/CN=127.0.0.1", issuer: ca.subject, key: server_key, signer: ca_key, serial: 2, ca: false)
ca_key = nil
port = TCPServer.open("127.0.0.1", 0) { |socket| socket.addr[1] }
origin = "https://127.0.0.1:#{port}"
policy_file = path("proof-policy-#{TARGET}.json")
File.write(policy_file, JSON.pretty_generate({
    "kind" => "openbot-native-parts-policy", "version" => 1, "provider" => "embedded-postgres",
    "host_target" => TARGET, "channel" => CHANNEL, "keys" => [public_key], "origins" => [origin],
    "descriptors" => {
        "runtime" => "#{origin}/native/runtime/#{TARGET}/#{CHANNEL}/descriptor.json",
        "guest" => "#{origin}/native/guest/#{TARGET}/#{CHANNEL}/descriptor.json",
    },
    "capabilities" => { "launcher" => 1, "database_layout" => "pg18-v1", "guest_data_layout" => "split-data-v1" },
    "minimum_runtime_sequence" => 1, "minimum_guest_sequence" => 1, "proof_root_ca" => ca.to_pem,
}) + "\n")

# 3. Both parts, signed into the feed.
common = ["--channel", CHANNEL, "--sequence", "1", "--minimum-eligible-sequence", "1", "--origin", origin,
    "--launcher", "1", "--key", path("keys/proof.pem"), "--expect-public-key", public_key, "--root", path("feed")]
publish = File.join(REPO, "desktop/scripts/publish-native-part.rb")
run!(RbConfig.ruby, publish, "--part", "runtime", "--receipt", File.join(runtime_out, "receipt.json"),
    "--archive", File.join(runtime_out, "runtime.tar.zst"), "--database-layout", "pg18-v1",
    "--release-commit", app_commit, *common,
    "--receipt-out", path("publish-runtime.json"))
run!(RbConfig.ruby, publish, "--part", "guest", "--image", guest, "--host-target", TARGET, "--qemu-img", qemu_img,
    "--runtime-receipt", File.join(runtime_out, "receipt.json"), "--data-layout", "split-data-v1", *common,
    "--receipt-out", path("publish-guest.json"))
FileUtils.rm_f(path("keys/proof.pem"))

# 4. The feed, over HTTPS on loopback, from this process.
feed = WEBrick::HTTPServer.new(BindAddress: "127.0.0.1", Port: port, SSLEnable: true,
    SSLCertificate: server, SSLPrivateKey: server_key, SSLExtraChainCert: [ca],
    Logger: WEBrick::Log.new($stderr, WEBrick::Log::WARN), AccessLog: [], DoNotReverseLookup: true)
feed.mount("/", WEBrick::HTTPServlet::FileHandler, path("feed"), FancyIndexing: false)
Thread.new { feed.start }
say("feed at #{origin}")

# 5. The Desktop tests, with the proof policy compiled in.
build_env = { "OPENBOT_NATIVE_PARTS_POLICY" => policy_file,
    "OPENBOT_NATIVE_PARTS_POLICY_SHA256" => Digest::SHA256.file(policy_file).hexdigest,
    "OPENBOT_NATIVE_PROOF_BUILD" => "1" }
build_env["OPENBOT_PINNED_DEPLOYMENT"] = options[:pinned] if options[:pinned]
build_env["CARGO_BUILD_JOBS"] = options[:jobs] if options[:jobs]
built = run!(build_env, "cargo", "test", "--locked", "--bin", "openbot-desktop", "--no-run", "--message-format=json",
    chdir: TAURI)
binary = built.lines.filter_map { |line| JSON.parse(line) rescue nil }
    .find { |message| message["reason"] == "compiler-artifact" && message.dig("target", "name") == "openbot-desktop" &&
        message.dig("profile", "test") }&.fetch("executable")
abort "cargo built no openbot-desktop test binary" unless binary
if options[:build_only]
    say("built #{binary}; --build-only stops before any VM")
    feed.shutdown
    exit 0
end

# 6. aimock, then the live test, in a home of its own.
aimock_port = TCPServer.open("127.0.0.1", 0) { |socket| socket.addr[1] }
# One catch-all fixture: any chat, Responses or messages request gets a short text answer (the
# picked engine's turn, whatever its harness's prompt and wire).
File.write(path("aimock-fixtures.json"), JSON.generate({ "fixtures" => [
    { "match" => {}, "response" => { "content" => "Water when the top inch of soil feels dry, which is often every day or two on a hot, sunny balcony. Water thoroughly until excess drains out, then let the soil dry slightly before watering again." } },
] }))
File.write(path("aimock.json"), JSON.generate({ "host" => "127.0.0.1", "port" => aimock_port, "llm" => { "fixtures" => path("aimock-fixtures.json") } }))
# From scripts/aimock-install's lock (pinned version and integrity), never the newest npm release:
# it runs as the user that can read the operator license.
aimock_cli = ENV.fetch("OPENBOT_AIMOCK_CLI",
    File.join(REPO, "scripts/aimock-install/node_modules/@copilotkit/aimock/dist/aimock-cli.js"))
abort "aimock is not installed at #{aimock_cli}: run `bun install --frozen-lockfile --ignore-scripts` in " \
    "scripts/aimock-install" unless File.file?(aimock_cli)
aimock_runner = %w[node bun].lazy.filter_map do |name|
    ENV.fetch("PATH", "").split(File::PATH_SEPARATOR).map { |dir| File.join(dir, name) }
        .find { |file| File.file?(file) && File.executable?(file) }
end.first
abort "aimock runs on Node.js (or Bun), and neither is on PATH" unless aimock_runner
aimock = Process.spawn(aimock_runner, aimock_cli, "-c", path("aimock.json"),
    out: path("aimock.log"), err: [:child, :out], pgroup: true)
status = nil
test = nil
begin
    Timeout.timeout(180) do
        until (Net::HTTP.get_response(URI("http://127.0.0.1:#{aimock_port}/v1/models")).code.to_i < 500 rescue false)
            sleep 0.5
        end
    end
    guest_receipt = JSON.parse(File.read(path("publish-guest.json"))).fetch("asset")
    test_env = {
        "HOME" => path("home"), "TMPDIR" => path("home/tmp"), "PATH" => "/usr/bin:/bin", "LC_ALL" => "C",
        "RUST_BACKTRACE" => "1", "OPENBOT_TEST_PARTS_POLICY" => policy_file,
        "OPENBOT_TEST_NATIVE_LICENSE" => options[:license],
        "OPENBOT_TEST_NATIVE_OPENBOT" => "1", "OPENBOT_TEST_NATIVE_REQUIRE_MANAGED" => "1",
        "OPENBOT_TEST_NATIVE_AIMOCK" => "http://127.0.0.1:#{aimock_port}/v1",
        "OPENBOT_TEST_NATIVE_FRONT_HANDOFF" => "1", "OPENBOT_TEST_NATIVE_ARTIFACTS" => "1",
        "OPENBOT_TEST_NATIVE_GUEST_SHA256" => guest_receipt.fetch("sha256"),
        "OPENBOT_TEST_NATIVE_GUEST_BYTES" => guest_receipt.fetch("byte_length").to_s,
        "OPENBOT_TEST_NATIVE_PATIENCE_SECS" => "300",
    }
    test_env["OPENBOT_TEST_NATIVE_PICK"] = options[:pick] if options[:pick]
    test_env["OPENBOT_TEST_NATIVE_ENGINE_CACHE"] = options[:engine_cache] if options[:engine_cache]
    test_env["OPENBOT_TEST_NATIVE_PICK_REFUSED"] = "1" if options[:pick_refused]
    # The guest's journal on its serial console (the Agent Computer's log), to read an engine's errors.
    test_env["OPENBOT_TEST_GUEST_JOURNAL"] = "1" if ENV["OPENBOT_TEST_GUEST_JOURNAL"]
    say("live test: #{CASE}")
    test = Process.spawn(test_env, binary, CASE, "--exact", "--ignored", "--nocapture", "--test-threads=1",
        chdir: WORK, unsetenv_others: true, pgroup: true)
    _, status = Process.wait2(test)
ensure
    # Interrupted (Ctrl-C, a timeout) while the live test runs: stop it and what it started, as aimock.
    if test && status.nil?
        begin
            Process.kill("TERM", -test)
        rescue Errno::ESRCH
            nil
        end
        Process.wait(test) rescue nil
    end
    begin
        Process.kill("TERM", -aimock)
    rescue Errno::ESRCH
        nil
    end
    Process.wait(aimock) rescue nil
    feed.shutdown
end
say("live test exit #{status&.exitstatus.inspect}")
exit(status&.success? ? 0 : 1)
