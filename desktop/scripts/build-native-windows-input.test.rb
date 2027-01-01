# The Windows input build's download guard (native_windows_sources.rb), on real downloads through
# curl: a wrong pinned digest, or a publisher's sums that do not name the pin, stops the build and
# leaves no download behind; the right pin and sums pass.
#
#   ruby desktop/scripts/build-native-windows-input.test.rb
require "digest"
require "fileutils"
require "json"
require "open3"
require "rbconfig"
require "tmpdir"

LIB = File.expand_path("native_windows_sources.rb", __dir__)
failures = 0

# Runs fetch_pinned in its own Ruby, as the build does, with PIN for the download.
def fetch(cache, pin)
    code = "pin = JSON.parse(ARGV[1], symbolize_names: true); pin[:kind] = pin[:kind].to_sym; " \
        "puts fetch_pinned(ARGV[0], 'fixture', pin)"
    Open3.capture2e(RbConfig.ruby, "-rjson", "-r", LIB, "-e", code, cache, JSON.generate(pin))
end

def check(name, ok, detail, failures)
    puts "#{ok ? 'PASS' : 'FAIL'} #{name}"
    puts "    #{detail.strip.lines.last(3).join('    ')}" unless ok
    ok ? failures : failures + 1
end

Dir.mktmpdir("windows-input-guard-") do |root|
    served = File.join(root, "served")
    FileUtils.mkdir_p(served)
    payload = File.join(served, "payload.zip")
    File.binwrite(payload, "the upstream release\n")
    right = Digest::SHA256.file(payload).hexdigest
    wrong = Digest::SHA256.hexdigest("something else")
    sums_right = File.join(served, "SUMS-right")
    File.write(sums_right, "#{right}  payload.zip\n#{wrong}  other.zip\n")
    sums_wrong = File.join(served, "SUMS-wrong")
    File.write(sums_wrong, "#{wrong}  payload.zip\n")
    base = { url: "file://#{payload}", kind: "sha256" }

    cache = File.join(root, "cache-a")
    output, status = fetch(cache, base.merge(digest: wrong, sums: "file://#{sums_right}"))
    left = File.join(cache, "downloads", "fixture", "payload.zip")
    failures = check("a wrong pinned digest stops the build",
        !status.success? && output.include?("does not match its pinned sha256") && !File.exist?(left), output, failures)

    cache = File.join(root, "cache-b")
    output, status = fetch(cache, base.merge(digest: right, sums: "file://#{sums_wrong}"))
    left = File.join(cache, "downloads", "fixture", "payload.zip")
    failures = check("sums that do not name the pin stop the build",
        !status.success? && output.include?("the publisher's sums give") && !File.exist?(left), output, failures)

    cache = File.join(root, "cache-c")
    output, status = fetch(cache, base.merge(digest: right, sums: "file://#{sums_right}"))
    failures = check("the right pin and sums pass",
        status.success? && output.strip == File.join(cache, "downloads", "fixture", "payload.zip"), output, failures)

    # A cached download that no longer matches (changed on disk) is fetched again, then checked.
    File.binwrite(File.join(cache, "downloads", "fixture", "payload.zip"), "tampered\n")
    output, status = fetch(cache, base.merge(digest: right, sums: "file://#{sums_right}"))
    failures = check("a changed cached download is replaced and checked",
        status.success? && Digest::SHA256.file(output.strip).hexdigest == right, output, failures)
end

abort "#{failures} build-native-windows-input guard test(s) failed" unless failures.zero?
puts "build-native-windows-input guard tests passed"
