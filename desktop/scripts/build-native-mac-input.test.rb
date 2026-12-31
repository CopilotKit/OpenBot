# What the Mac input build refuses before it builds anything (build-native-mac-input.rb), run as the
# script itself on real archives and a real git repository: a part whose files are not the ones it
# lists, a part of another commit than the checkout's, and an Intelligence commit that lacks the
# required one.
#
#   ruby desktop/scripts/build-native-mac-input.test.rb   (needs git, tar and zstd)
require "digest"
require "fileutils"
require "json"
require "open3"
require "rbconfig"
require "tmpdir"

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
end

abort "#{$failures} Mac input build test(s) FAILED" unless $failures.zero?
puts "Mac input build tests passed"
