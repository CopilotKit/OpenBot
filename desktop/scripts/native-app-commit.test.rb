# The shipping check for the web app in a native runtime, through publish-native-part.rb itself: a
# real tar.zst runtime and receipt, a real git repository with an app/ folder, and a real Ed25519 key.
# A runtime ships only when its manifest names the app commit and the app's tree digest, the digest
# matches the app's files, and the app commit is the release commit or no file under app/ differs
# between them. Needs git, zstd and tar.
# Usage: ruby desktop/scripts/native-app-commit.test.rb
require "digest"
require "fileutils"
require "json"
require "open3"
require "openssl"
require "rbconfig"
require "tmpdir"

SCRIPT = File.join(__dir__, "publish-native-part.rb")
TARGET = "aarch64-apple-darwin"
ORIGIN = "https://127.0.0.1:48443"
DIST = "openbot/app/dist"

def run!(*command, chdir: nil)
    options = chdir ? { chdir: chdir } : {}
    output, error, status = Open3.capture3(*command, **options)
    raise "#{command.join(' ')} failed: #{error}" unless status.success?
    output
end

# A repository with three commits: the release's app, a later docs-only change, and an app change.
def make_repo(directory)
    git = ["git", "-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false"]
    run!("git", "init", "-q", directory)
    FileUtils.mkdir_p(File.join(directory, "app/src"))
    FileUtils.mkdir_p(File.join(directory, "docs"))
    File.write(File.join(directory, "app/src/welcome.tsx"), "export const label = \"Continue\";\n")
    File.write(File.join(directory, "docs/readme.md"), "one\n")
    run!(*git, "add", "-A", chdir: directory)
    run!(*git, "commit", "-q", "-m", "old app", chdir: directory)
    old_app = run!("git", "rev-parse", "HEAD", chdir: directory).strip
    File.write(File.join(directory, "app/src/welcome.tsx"), "export const label = \"Get started\";\n")
    run!(*git, "commit", "-q", "-a", "-m", "release app", chdir: directory)
    app = run!("git", "rev-parse", "HEAD", chdir: directory).strip
    File.write(File.join(directory, "docs/readme.md"), "two\n")
    run!(*git, "commit", "-q", "-a", "-m", "docs only", chdir: directory)
    release = run!("git", "rev-parse", "HEAD", chdir: directory).strip
    { old_app: old_app, app: app, release: release }
end

def tree_sha256(files)
    Digest::SHA256.hexdigest(files.keys.sort.map { |path| "#{Digest::SHA256.hexdigest(files.fetch(path))}  #{path}\n" }.join)
end

APP_FILES = { "index.html" => "<!doctype html><p>Get started</p>\n", "assets/app.js" => "console.log(1);\n" }.freeze

# A runtime build's output: runtime.tar.zst with manifest.json and the app at DIST, and receipt.json.
# `app` holds the manifest's app fields (a field set to nil is left out).
def make_runtime(directory, app)
    tree = File.join(directory, "runtime")
    records = {}
    APP_FILES.each do |relative, bytes|
        path = File.join(tree, DIST, relative)
        FileUtils.mkdir_p(File.dirname(path))
        File.write(path, bytes)
        records["#{DIST}/#{relative}"] = { "sha256" => Digest::SHA256.hexdigest(bytes), "executable" => false }
    end
    manifest = { "version" => 1, "target" => TARGET, "provider" => "embedded-postgres",
                 "intelligence_commit" => "b" * 40 }
    app.each { |field, value| manifest[field] = value unless value.nil? }
    manifest_bytes = JSON.pretty_generate(manifest.merge("files" => records.sort.to_h)) + "\n"
    File.write(File.join(tree, "manifest.json"), manifest_bytes)
    tar = File.join(directory, "runtime.tar")
    run!("tar", "-c", "-f", tar, "-C", tree, "manifest.json", "openbot")
    archive = File.join(directory, "runtime.tar.zst")
    run!("zstd", "-q", "-o", archive, tar)
    receipt = {
        "target" => TARGET, "provider" => "embedded-postgres", "label" => nil,
        "manifest_sha256" => Digest::SHA256.hexdigest(manifest_bytes), "format" => "tar.zst",
        "sha256" => Digest::SHA256.file(archive).hexdigest, "byte_length" => File.size(archive),
        "provides" => { "firmware" => "a" * 64, "boot_policy" => "stock-qemu-egress-v1" },
    }
    File.write(File.join(directory, "receipt.json"), JSON.pretty_generate(receipt))
    File.join(directory, "receipt.json")
end

failures = 0
report = lambda do |ok, name, detail, reason = nil|
    puts "#{ok ? 'PASS' : 'FAIL'} #{name}#{ok ? (reason ? " -> refused: #{reason}" : '') : ": #{detail}"}"
    failures += 1 unless ok
end

Dir.mktmpdir("native-app-commit-test-") do |work|
    key = File.join(work, "parts.pem")
    File.write(key, OpenSSL::PKey.generate_key("ED25519").private_to_pem)
    repo = File.join(work, "repo")
    commits = make_repo(repo)
    good_tree = tree_sha256(APP_FILES)
    count = 0
    publish = lambda do |app, extra|
        count += 1
        directory = FileUtils.mkdir_p(File.join(work, "case-#{count}")).first
        receipt = make_runtime(directory, app)
        feed = FileUtils.mkdir_p(File.join(directory, "feed")).first
        Open3.capture3(RbConfig.ruby, SCRIPT, "--part", "runtime", "--root", feed, "--receipt", receipt,
            "--sequence", "1", "--minimum-eligible-sequence", "1", "--channel", "proof", "--origin", ORIGIN,
            "--launcher", "1", "--database-layout", "pg17-v1", "--key", key, *extra)
    end
    release_flags = ["--release-commit", commits.fetch(:release), "--app-repo", repo]
    accepts = lambda do |name, app, extra = release_flags|
        output, error, status = publish.call(app, extra)
        report.call(status.success?, name, "refused: #{(error + output).strip}")
    end
    refuses = lambda do |name, app, pattern, extra = release_flags|
        output, error, status = publish.call(app, extra)
        if status.success?
            report.call(false, name, "was not refused (published)")
        else
            report.call(error.match?(pattern), name, "refused for another reason: #{error.strip}",
                error.lines.first.to_s.strip)
        end
    end

    # The served proof build: its app came from an older commit whose app/ differs from the release's.
    # With the arguments the publish workflow passes today, nothing compares it.
    stale = { "app_commit" => commits.fetch(:old_app), "app_dist_tree_sha256" => good_tree }
    refuses.call("a runtime published without a release commit to compare its app with", stale, /--release-commit/, [])

    accepts.call("an app built from the release commit",
        { "app_commit" => commits.fetch(:release), "app_dist_tree_sha256" => good_tree })
    accepts.call("an app built from a commit whose app/ is the release's",
        { "app_commit" => commits.fetch(:app), "app_dist_tree_sha256" => good_tree })
    refuses.call("an app built from a commit whose app/ differs", stale, %r{app/ differs})
    refuses.call("a manifest with no app_commit", { "app_commit" => nil, "app_dist_tree_sha256" => good_tree },
        /no app_commit/)
    refuses.call("a manifest with a short app_commit",
        { "app_commit" => commits.fetch(:release)[0, 12], "app_dist_tree_sha256" => good_tree }, /no app_commit/)
    refuses.call("an app commit the repository does not have",
        { "app_commit" => "c" * 40, "app_dist_tree_sha256" => good_tree }, /cannot be compared/)
    refuses.call("a manifest with no app_dist_tree_sha256",
        { "app_commit" => commits.fetch(:release), "app_dist_tree_sha256" => nil }, /no app_dist_tree_sha256/)
    refuses.call("an app_dist_tree_sha256 that does not match the app's files",
        { "app_commit" => commits.fetch(:release), "app_dist_tree_sha256" => "d" * 64 },
        /app_dist_tree_sha256 .* does not match/)
end

if failures.zero?
    puts "native-app-commit: all checks passed"
else
    puts "native-app-commit: #{failures} check(s) failed"
    exit 1
end
