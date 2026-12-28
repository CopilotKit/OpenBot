# The shipping check for the web app and the artifacts kit in a native runtime, through
# publish-native-part.rb itself: a real tar.zst runtime and receipt, a real git repository with an
# app/ folder, and a real Ed25519 key. A runtime ships only when its manifest names the app commit and
# the digests of the app's and the kit's trees, each digest matches its files, and the app commit is
# the release commit or nothing the app is built from differs between them (app/, the workspace
# packages app/package.json depends on, and the root lockfile). The same rules hold for every host
# target. Needs git, zstd and tar.
# Usage: ruby desktop/scripts/native-app-commit.test.rb
require "digest"
require "fileutils"
require "json"
require "open3"
require "openssl"
require "rbconfig"
require "tmpdir"
require_relative "native_runtime_shipping"

SCRIPT = File.join(__dir__, "publish-native-part.rb")
TARGETS = %w[aarch64-apple-darwin x86_64-pc-windows-msvc].freeze
ORIGIN = "https://127.0.0.1:48443"
DIST = "openbot/app/dist"
KIT = "openbot/artifacts-kit"

def run!(*command, chdir: nil)
    options = chdir ? { chdir: chdir } : {}
    output, error, status = Open3.capture3(*command, **options)
    raise "#{command.join(' ')} failed: #{error}" unless status.success?
    output
end

# A workspace repository like OpenBot's: app/ depends on the workspace package shared/ (and tokens/
# is a workspace it does not use), with one root lockfile. Its commits: an older app, the release's
# app, the release (a later docs-only change), then, after the release, one that changes only shared/
# and one that changes only the lockfile.
def make_repo(directory)
    git = ["git", "-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false"]
    commit = lambda do |message|
        run!(*git, "add", "-A", chdir: directory)
        run!(*git, "commit", "-q", "-m", message, chdir: directory)
        run!("git", "rev-parse", "HEAD", chdir: directory).strip
    end
    write = lambda do |relative, text|
        FileUtils.mkdir_p(File.dirname(File.join(directory, relative)))
        File.write(File.join(directory, relative), text)
    end
    run!("git", "init", "-q", directory)
    write.call("package.json", JSON.generate("name" => "openbot", "workspaces" => %w[app shared tokens]))
    write.call("app/package.json", JSON.generate("name" => "app", "dependencies" => { "@openbot/shared" => "workspace:*" }))
    write.call("shared/package.json", JSON.generate("name" => "@openbot/shared"))
    write.call("shared/index.ts", "export const shared = 1;\n")
    write.call("tokens/package.json", JSON.generate("name" => "@openbot/tokens"))
    write.call("tokens/index.ts", "export const tokens = 1;\n")
    write.call("bun.lock", "{ \"lockfileVersion\": 1 }\n")
    write.call("app/src/welcome.tsx", "export const label = \"Continue\";\n")
    write.call("docs/readme.md", "one\n")
    old_app = commit.call("old app")
    write.call("app/src/welcome.tsx", "export const label = \"Get started\";\n")
    app = commit.call("release app")
    write.call("docs/readme.md", "two\n")
    write.call("tokens/index.ts", "export const tokens = 2;\n")
    release = commit.call("docs and an unused workspace")
    write.call("shared/index.ts", "export const shared = 2;\n")
    shared = commit.call("shared only")
    write.call("shared/index.ts", "export const shared = 1;\n")
    write.call("bun.lock", "{ \"lockfileVersion\": 1, \"changed\": true }\n")
    lockfile = commit.call("lockfile only")
    { old_app: old_app, app: app, release: release, shared: shared, lockfile: lockfile }
end

def tree_sha256(files)
    Digest::SHA256.hexdigest(files.keys.sort.map { |path| "#{Digest::SHA256.hexdigest(files.fetch(path))}  #{path}\n" }.join)
end

APP_FILES = { "index.html" => "<!doctype html><p>Get started</p>\n", "assets/app.js" => "console.log(1);\n" }.freeze
KIT_FILES = { "kit.json" => "{\"version\":1}\n", "ui.js" => "export {};\n" }.freeze

# A runtime build's output for `target`: runtime.tar.zst with manifest.json, the app at DIST and the
# kit at KIT, and receipt.json. `fields` holds the manifest's app fields (a field set to nil is left out).
def make_runtime(directory, fields, target)
    tree = File.join(directory, "runtime")
    records = {}
    { DIST => APP_FILES, KIT => KIT_FILES }.each do |prefix, files|
        files.each do |relative, bytes|
            path = File.join(tree, prefix, relative)
            FileUtils.mkdir_p(File.dirname(path))
            File.write(path, bytes)
            records["#{prefix}/#{relative}"] = { "sha256" => Digest::SHA256.hexdigest(bytes), "executable" => false }
        end
    end
    # What every shipping runtime carries (native_runtime_shipping.rb): the Recorder's profile, the
    # guest policy and its egress carrier.
    {
        NativeRuntimeShipping::RECORDER => [NativeRuntimeShipping::RECORDER_PROFILE, false],
        NativeRuntimeShipping::GUEST_POLICY => [NativeRuntimeShipping::GUEST_POLICY_VERSION, false],
        NativeRuntimeShipping::EGRESS.fetch(target) => ["egress\n", true],
    }.each do |relative, (bytes, executable)|
        path = File.join(tree, relative)
        FileUtils.mkdir_p(File.dirname(path))
        File.write(path, bytes)
        records[relative] = { "sha256" => Digest::SHA256.hexdigest(bytes), "executable" => executable }
    end
    manifest ={ "version" => 1, "target" => target, "provider" => "embedded-postgres",
                 "intelligence_commit" => "b" * 40 }
    fields.each { |field, value| manifest[field] = value unless value.nil? }
    manifest_bytes = JSON.pretty_generate(manifest.merge("files" => records.sort.to_h)) + "\n"
    File.write(File.join(tree, "manifest.json"), manifest_bytes)
    tar = File.join(directory, "runtime.tar")
    run!("tar", "-c", "-f", tar, "-C", tree, "manifest.json", "openbot", "computer-vm")
    archive = File.join(directory, "runtime.tar.zst")
    run!("zstd", "-q", "-o", archive, tar)
    receipt = {
        "target" => target, "provider" => "embedded-postgres", "label" => nil,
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
    good = { "app_commit" => commits.fetch(:release), "app_dist_tree_sha256" => tree_sha256(APP_FILES),
             "artifacts_kit_tree_sha256" => tree_sha256(KIT_FILES) }
    count = 0
    release_flags = ["--release-commit", commits.fetch(:release), "--app-repo", repo]
    TARGETS.each do |target|
        publish = lambda do |fields, extra|
            count += 1
            directory = FileUtils.mkdir_p(File.join(work, "case-#{count}")).first
            receipt = make_runtime(directory, good.merge(fields), target)
            feed = FileUtils.mkdir_p(File.join(directory, "feed")).first
            Open3.capture3(RbConfig.ruby, SCRIPT, "--part", "runtime", "--root", feed, "--receipt", receipt,
                "--sequence", "1", "--minimum-eligible-sequence", "1", "--channel", "proof", "--origin", ORIGIN,
                "--launcher", "1", "--database-layout", "pg17-v1", "--key", key, *extra)
        end
        accepts = lambda do |name, fields, extra = release_flags|
            output, error, status = publish.call(fields, extra)
            report.call(status.success?, "#{target}: #{name}", "refused: #{(error + output).strip}")
        end
        refuses = lambda do |name, fields, pattern, extra = release_flags|
            output, error, status = publish.call(fields, extra)
            if status.success?
                report.call(false, "#{target}: #{name}", "was not refused (published)")
            else
                report.call(error.match?(pattern), "#{target}: #{name}", "refused for another reason: #{error.strip}",
                    error.lines.first.to_s.strip)
            end
        end

        # An app built from an older commit whose app/ differs from the release's. The app's commit
        # must equal the release's commit, so a publish with no release commit given is refused.
        stale = { "app_commit" => commits.fetch(:old_app) }
        refuses.call("a runtime published without a release commit to compare its app with", stale,
            /--release-commit/, [])

        accepts.call("an app built from the release commit", {})
        accepts.call("an app built from a commit whose app/ is the release's", { "app_commit" => commits.fetch(:app) })
        refuses.call("an app built from a commit whose app/ differs", stale,
            %r{differs between them \(app/src/welcome\.tsx\)})
        refuses.call("an app built from a commit whose app/ is the release's but its workspace package is not",
            { "app_commit" => commits.fetch(:shared) }, %r{differs between them \(shared/index\.ts\)})
        refuses.call("an app built from a commit whose app/ is the release's but the lockfile is not",
            { "app_commit" => commits.fetch(:lockfile) }, /differs between them \(bun\.lock\)/)
        refuses.call("a manifest with no app_commit", { "app_commit" => nil }, /no app_commit/)
        refuses.call("a manifest with a short app_commit", { "app_commit" => commits.fetch(:release)[0, 12] },
            /no app_commit/)
        refuses.call("an app commit the repository does not have", { "app_commit" => "c" * 40 }, /cannot be compared/)
        refuses.call("a manifest with no app_dist_tree_sha256", { "app_dist_tree_sha256" => nil },
            /no app_dist_tree_sha256/)
        refuses.call("an app_dist_tree_sha256 that does not match the app's files", { "app_dist_tree_sha256" => "d" * 64 },
            /app_dist_tree_sha256 .* does not match/)
        refuses.call("a manifest with no artifacts_kit_tree_sha256", { "artifacts_kit_tree_sha256" => nil },
            /no artifacts_kit_tree_sha256/)
        refuses.call("an artifacts_kit_tree_sha256 that does not match the kit's files",
            { "artifacts_kit_tree_sha256" => "d" * 64 }, /artifacts_kit_tree_sha256 .* does not match/)
    end
end

if failures.zero?
    puts "native-app-commit: all checks passed"
else
    puts "native-app-commit: #{failures} check(s) failed"
    exit 1
end
