# What the Mac input build refuses before it builds anything (build-native-mac-input.rb), run as the
# script itself on real archives and a real git repository: a part whose files are not the ones it
# lists, a part of another commit than the checkout's, and an Intelligence commit that lacks the
# required one. Also the npm package the licence helper needs, from a registry served here.
#
#   ruby desktop/scripts/build-native-mac-input.test.rb   (needs git, tar and zstd)
require "digest"
require "fileutils"
require "json"
require "open3"
require "rbconfig"
require "socket"
require "tmpdir"
require_relative "native_build_pins"

BUILD = File.join(__dir__, "build-native-mac-input.rb")
$failures = 0

def check(name, ok, detail = "")
    puts "#{ok ? 'PASS' : 'FAIL'} #{name}#{ok ? '' : " -- #{detail.to_s.lines.last(4).join.strip}"}"
    $failures += 1 unless ok
end

def run(*command)
    output, status = Open3.capture2e(*command)
    raise "#{command.first(4).join(' ')}: #{output}" unless status.success?
    output.strip
end

def commit(repo, text)
    File.write(File.join(repo, "source"), text)
    run("git", "-C", repo, "add", "-A")
    run("git", "-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "commit", "-q", "-m", text)
    run("git", "-C", repo, "rev-parse", "HEAD")
end

# A part: `folder`/bin/program, listed with the sha256 of `listed`.
def part(root, name, folder, commit, listed: "program\n")
    dir = File.join(root, "#{name}-#{Dir.children(root).size}")
    program = File.join(dir, "tree", folder, "bin/program")
    FileUtils.mkdir_p(File.dirname(program))
    File.write(program, "program\n")
    File.chmod(0o755, program)
    run("tar", "-cf", File.join(dir, "part.tar"), "-C", File.join(dir, "tree"), folder)
    run("zstd", "-q", "-o", File.join(dir, "part.tar.zst"), File.join(dir, "part.tar"))
    File.write(File.join(dir, "part.json"), JSON.generate(
        "format" => 1, "part" => name, "target" => "aarch64-apple-darwin", "commit" => commit,
        "archive" => { "sha256" => Digest::SHA256.file(File.join(dir, "part.tar.zst")).hexdigest },
        "files" => { "#{folder}/bin/program" => { "sha256" => Digest::SHA256.hexdigest(listed), "executable" => true } }
    ))
    dir
end

Dir.mktmpdir("mac-input-") do |root|
    repo = File.join(root, "repo")
    run("git", "init", "-q", repo)
    first = commit(repo, "first")
    second = commit(repo, "second")
    run("git", "-C", repo, "checkout", "-q", "--detach", first)
    server = part(root, "backend", "openbot", second)
    build = lambda do |intelligence, required|
        Open3.capture2e(RbConfig.ruby, BUILD, "--intelligence-part", intelligence, "--intelligence", repo,
            "--intelligence-contains", required, "--backend-part", server, "--backend-repo", repo,
            "--cache", File.join(root, "cache"), "--out", File.join(root, "out"))
    end

    out, status = build.call(part(root, "intelligence", "intelligence", first, listed: "another program\n"), first)
    check("a part whose file is not the one it lists is refused",
          !status.success? && out.include?("is not the file its list names"), out)
    out, status = build.call(part(root, "intelligence", "intelligence", second), first)
    check("a part of another commit than the checkout's is refused",
          !status.success? && out.include?("--intelligence is at #{first}"), out)
    out, status = build.call(part(root, "intelligence", "intelligence", first), second)
    check("an Intelligence commit without the required one is refused",
          !status.success? && out.include?("does not contain the required #{second[0, 12]}"), out)
    # The required commit itself passes: the next check, the server's required commits, refuses.
    out, status = build.call(part(root, "intelligence", "intelligence", first), first)
    check("a server commit without native's required commits is refused",
          !status.success? && out.include?("backend #{second[0, 12]} does not contain"), out)

    # The licence verifier's one npm package goes into a checkout with none installed: the version and
    # the sha512 are its pnpm-lock.yaml's, and a download with another sha512 is refused.
    FileUtils.mkdir_p(File.join(root, "npm/package"))
    File.write(File.join(root, "npm/package/index.js"), "export {};\n")
    run("tar", "-czf", File.join(root, "zod.tgz"), "-C", File.join(root, "npm"), "package")
    archive = File.binread(File.join(root, "zod.tgz"))
    registry = TCPServer.new("127.0.0.1", 0)
    asked = []
    Thread.new do
        loop do
            client = registry.accept
            asked << client.gets.split[1]
            nil until client.gets.strip.empty?
            client.write("HTTP/1.1 200 OK\r\nContent-Length: #{archive.bytesize}\r\nConnection: close\r\n\r\n", archive)
            client.close
        end
    end
    install = lambda do |name, bytes|
        checkout = FileUtils.mkdir_p(File.join(root, name)).first
        File.write(File.join(checkout, "pnpm-lock.yaml"), <<~YAML)
            importers:
              .:
                dependencies:
                  zod:
                    specifier: ^1.2.0
                    version: 1.2.3
            packages:
              zod@1.2.3:
                resolution: {integrity: sha512-#{Digest::SHA512.base64digest(bytes)}}
        YAML
        begin
            NativeBuildPins.locked_npm_package(checkout, "zod", File.join(root, "downloads"),
                registry: "http://127.0.0.1:#{registry.addr[1]}")
        rescue SystemExit
            nil
        end
        File.file?(File.join(checkout, "node_modules/zod/index.js"))
    end
    check("the licence verifier's package is installed at the locked version",
          install.call("locked", archive) && asked == ["/zod/-/zod-1.2.3.tgz"], asked.inspect)
    check("a package that is not the locked one is refused", !install.call("swapped", "another package"))
end

abort "#{$failures} Mac input build test(s) FAILED" unless $failures.zero?
puts "Mac input build tests passed"
