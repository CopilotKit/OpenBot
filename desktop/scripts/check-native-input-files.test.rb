# check-native-input-files.rb on real tars, with programs compiled by the Bun on PATH, which is then
# the unmodified Bun they are compared with. A clean input passes; each rule refuses an input with one
# file that breaks it, and the report names the rule, never the file or its text.
#
#   ruby desktop/scripts/check-native-input-files.test.rb   (needs bun, tar and gzip)
require "digest"
require "fileutils"
require "json"
require "open3"
require "tmpdir"
require_relative "check-native-input-files"
require_relative "native_input_sources"

TARGET = "x86_64-pc-windows-msvc"
PROFILE = "embedded-postgres"

REPOSITORY = "example-private-server"
COMMIT = "c0ffee" * 6 + "beef"
$failures = 0

def check(name, ok, detail = "")
    puts "#{ok ? 'PASS' : 'FAIL'} #{name}#{ok ? '' : " -- #{detail}"}"
    $failures += 1 unless ok
end

def run(*command, chdir: Dir.pwd)
    output, status = Open3.capture2e(*command, chdir: chdir)
    raise "#{command.first(3).join(' ')}: #{output}" unless status.success?
    output.strip
end

BUN = run("bun", "-e", "console.log(process.execPath)")
BUN_FILES = { "intelligence" => BUN, "openbot" => BUN }.freeze

# The result for an input of the clean files and `extra` (path in the profile => text, or a file to copy).
def result(root, clean, extra = {}, twice: false, **options)
    dir = Dir.mktmpdir("input-", root)
    tree = File.join(dir, "embedded-postgres")
    FileUtils.cp_r(clean, tree)
    extra.each do |name, content|
        path = File.join(tree, name)
        FileUtils.mkdir_p(File.dirname(path))
        content.is_a?(Hash) ? FileUtils.cp(content.fetch(:file), path) : File.binwrite(path, content)
    end
    tar = File.join(dir, "input.tar")
    run("tar", "-cf", tar, "-C", dir, "embedded-postgres")
    run("tar", "-rf", tar, "-C", dir, "embedded-postgres/openbot/bin/app.mjs") if twice
    NativeInputFiles.check(tar, repository: REPOSITORY, commit: COMMIT, buns: BUN_FILES, **options)
end

Dir.mktmpdir("native-input-files-test-") do |root|
    source = File.join(root, "program.ts")
    File.write(source, "const greeting: string = 'hello';\nconsole.log(greeting, process.argv.length);\n")
    program = lambda do |name, *flags|
        run("bun", "build", "--compile", "--minify", *flags, "program.ts", "--outfile", name, chdir: root)
        { file: File.join(root, name) }
    end
    compiled = program.call("clean", "--sourcemap=none")
    mapped = program.call("mapped", "--sourcemap=inline")

    clean = File.join(root, "clean-tree")
    { "intelligence/bin/api" => "program", "openbot/bin/app.mjs" => "console.log(1)",
      "openbot/docs/guide.md" => "In `// src/app.ts` you write:\n", "database/share/readme" => "text",
      "openbot/engine/node_modules/other/index.js" => "//# sourceMappingURL=index.js.map" }.each do |name, content|
        path = File.join(clean, name)
        FileUtils.mkdir_p(File.dirname(path))
        File.write(path, content)
    end
    passed = result(root, clean, { "intelligence/bin/api" => compiled })
    check("a clean input with a compiled program passes", passed[:broken].empty? && passed[:files] == 5, passed)

    {
        "a source map" => [{ "openbot/bin/app.mjs.map" => "{}" }, { "openbot/bin/x.mjs" => "//# sourceMappingURL=data:application/json;base64,e30=" },
                           { "openbot/bin/server" => mapped }],
        "a source file" => [{ "openbot/a.ts" => "x" }, { "intelligence/a.mts" => "x" }, { "intelligence/a.heex" => "x" },
                            { "intelligence/node_modules/@cpki/x/a.ex" => "x" }],
        "a source path" => [{ "openbot/bin/x.mjs" => "// ../src/private/thing.ts\nlet a" }],
        "a test file" => [{ "openbot/bin/x.test.js" => "x" }, { "intelligence/x.spec.mjs" => "x" }],
        "the server repository's name" => [{ "openbot/bin/x.mjs" => "/work/#{REPOSITORY}/node_modules" }, { "database/x" => REPOSITORY.upcase }],
        "the server commit" => [{ "database/x" => COMMIT }, { "openbot/x" => "at #{COMMIT[0, 12]}" }],
        "an internal host name" => [{ "openbot/x" => "http://api.example.svc.cluster.local" }],
        "an AWS account number" => [{ "openbot/x" => "arn:aws:iam::#{'1' * 12}:role/x" }],
        "a private key" => [{ "database/x" => "-----BEGIN PRIVATE KEY-----\n#{'A' * 64}" }],
        "a token" => [{ "openbot/node_modules/other/x" => "ghp_#{'a' * 36}" }],
        "an archive inside" => [{ "openbot/x.bin" => "PK\x03\x04rest" }, { "database/x" => "\x1f\x8b\x08rest".b }],
    }.each do |rule, inputs|
        inputs.each do |extra|
            found = result(root, clean, extra)
            log = NativeInputFiles.report(found).join("\n")
            check("#{rule} is refused (#{extra.keys.first})", found[:broken].keys == [rule], found[:broken])
            check("  and the log has only the rule and a count",
                  log.lines.size == 2 && !log.include?(extra.keys.first) && !log.include?(REPOSITORY) && !log.include?(COMMIT[0, 12]), log)
        end
    end
    # The Windows input's bundle-sources.json and manifest.json, written by the build script's own lines.
    script = File.read(File.join(__dir__, "build-native-windows-input.rb"))
    lines = script[/^    bundle_sources = .*?(?=^    put\.call\("bundle-sources\.json")/m] + script[/^    manifest = .*?(?=^    manifest_bytes)/m]
    platform = "facade" * 6 + "cafe"
    records = {}
    origin = {}
    receipt = { "upstream" => {}, "sources" => {
        "openbot" => "0b" * 20, "backend" => COMMIT, "backend-openbot" => "0c" * 20, "intelligence" => platform,
    }.transform_values { |commit| { "commit" => commit, "tree" => "0d" * 20, "sha256" => "0e" * 32 } } }
    sources = receipt["sources"]
    written = binding.eval("#{lines}\n[bundle_sources, manifest]").map { |record| JSON.pretty_generate(record) }
    found = result(root, clean, { "bundle-sources.json" => written.first, "manifest.json" => written.last })
    check("the Windows input's own records pass", found[:broken].empty?, found[:broken])
    check("  and name the public sources' commits only",
          JSON.parse(written.first)["sources"].keys == %w[openbot backend-openbot] && !written.join.include?(platform), written.join)

    # The two exceptions for public libraries, each exactly as wide as it says.
    host = NativeInputFiles::LIBRARY_HOST
    library = "const HOSTS = [\"metadata\",\"#{host}\"];"
    dll = "computer-vm/bin/libgnutls-30.dll"
    keys = "MZ" + "-----BEGIN PRIVATE KEY-----\n#{'B' * 64}\n" * 2
    sums = { dll => Digest::SHA256.hexdigest(keys) }
    [
        ["the library's host name passes while the library has it", { "openbot/bin/server" => library * 2 }, { library: library }, [],
         { "the metadata host name of @better-auth/core" => 2 }],
        ["it is refused when the library does not have it", { "openbot/bin/server" => library }, { library: "const HOSTS = [];" }, ["an internal host name"], {}],
        ["another host name is refused", { "openbot/x" => "\"ip-10-0-0-1.ec2.internal\"" }, { library: library }, ["an internal host name"], {}],
        ["a longer name that starts with it is refused", { "openbot/x" => "\"#{host}.svc.cluster.local\"" }, { library: library }, ["an internal host name"], {}],
        ["a longer name that ends with it is refused", { "openbot/x" => "\"a.#{host}\"" }, { library: library }, ["an internal host name"], {}],
        ["the library's test keys pass in the exact file", { dll => keys }, { keys: sums }, [], { "the test keys of libgnutls-30.dll" => 2 }],
        ["the file with one byte changed is refused", { dll => keys.sub("MZ", "MY") }, { keys: sums }, ["a private key"], {}],
        ["the same file at another path is refused", { "computer-vm/bin/other.dll" => keys }, { keys: sums }, ["a private key"], {}],
        ["a key in another file is refused beside it", { dll => keys, "openbot/x" => keys }, { keys: sums }, ["a private key"], { "the test keys of libgnutls-30.dll" => 2 }],
        ["another rule still holds for that file", { dll => keys + REPOSITORY }, { keys: { dll => Digest::SHA256.hexdigest(keys + REPOSITORY) } },
         ["the server repository's name"], { "the test keys of libgnutls-30.dll" => 2 }],
    ].each do |name, extra, options, broken, allowed|
        found = result(root, clean, extra, **options)
        check(name, found[:broken].keys == broken && found[:allowed] == allowed, found)
        log = NativeInputFiles.report(found)
        check("  and the log counts each exception", allowed.all? { |text, count| log.include?("Allowed: #{text} (#{count})") }, log)
    end

    browser = "\"// packages/injected/src/clock.ts\\n\" #{NativeInputFiles::MAP_EXPRESSION}"
    computer = "openbot/bin/openbot-computer"
    own = "x // packages/injected/src/clock.ts\nlet a = #{NativeInputFiles::MAP_EXPRESSION}"
    both = { "playwright-core's own source map expression" => 2, "playwright-core's own source paths" => 1 }
    [
        ["playwright-core's own texts pass in the Computer's program", { computer => own }, browser, [], both],
        ["they are refused when the package does not have them", { computer => own }, "", ["a source map", "a source path"], {}],
        ["they are refused in another program", { "openbot/bin/openbot" => own }, browser, ["a source map", "a source path"], {}],
        ["a source path the package does not have is refused", { computer => "#{own}\n// packages/injected/src/clock2.ts" }, browser, ["a source path"], both],
        ["a longer path that starts with one it has is refused", { computer => "// packages/injected/src/clock.ts/own.ts" }, browser, ["a source path"], {}],
        ["a real source map beside the expression is refused", { computer => "#{own}\n//# sourceMappingURL=data:application/json;base64,e30=" }, browser, ["a source map"], both],
        ["a source map's address after the expression's start is refused", { computer => "/(?:\\/\\/[@#][\\s]*sourceMappingURL=own.js.map" }, browser, ["a source map"], {}],
    ].each do |name, extra, text, broken, allowed|
        found = result(root, clean, extra, browser: text)
        check(name, found[:broken].keys == broken && found[:allowed] == allowed, found)
    end

    found = result(root, clean, twice: true)
    check("a name the tar holds twice is refused", found[:broken].keys == ["a name the tar holds twice"], found[:broken])

    # The exception for Bun is by the bytes and what is around them: Bun's own text elsewhere is refused.
    found = result(root, clean, { "openbot/bin/server" => File.binread(BUN) + "\n//# sourceMappingURL=data:application/json;base64,e30=" })
    check("a program with one more map than Bun's own text is refused", found[:broken].keys == ["a source map"], found[:broken])

    FileUtils.rm_rf(File.join(clean, "intelligence"))
    found = result(root, clean)
    check("an input with none of our files in a folder is refused", found[:broken].keys == ["a folder with no file of ours"], found[:broken])
    begin
        NativeInputFiles.check("none.tar", repository: "", commit: COMMIT, buns: BUN_FILES)
        check("a check without the server's name is refused", false)
    rescue ArgumentError
        check("a check without the server's name is refused", true)
    end
end

abort "#{$failures} native input file test(s) FAILED" unless $failures.zero?
puts "Native input file tests passed"
