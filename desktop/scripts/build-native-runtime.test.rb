require "digest"
require "fileutils"
require "json"
require "open3"
require "rbconfig"
require "tmpdir"

SCRIPT = File.join(__dir__, "build-native-runtime.rb")
GUEST = "computer-vm/base.qcow2"
MARKER = "computer-vm/guest-policy-runtime"
RECORDER = "computer-vm/recorder-runtime"
MAC_EGRESS = "computer-vm/bin/qemu-egress"
MAC_PROGRAM = "openbot/bin/openbot"
MAC_FIRMWARE = "computer-vm/share/edk2-aarch64-code.fd"
MAC_EXECUTABLES = %w[
    computer-vm/bin/qemu-system-aarch64 computer-vm/bin/qemu-img computer-vm/bin/qemu-egress
    database/bin/postgres intelligence/bin/intelligence-api openbot/bin/openbot
].freeze
MAC_DATA = [GUEST, MAC_FIRMWARE, "computer-vm/share/edk2-arm-vars.fd", MARKER, RECORDER].freeze
MARKER_BYTES = { MARKER => "stock-qemu-egress-v1\n", RECORDER => "recorder-vnext-trajectory-v1\n" }.freeze
PUBLISH = File.join(__dir__, "publish-native-part.rb")
WINDOWS_EXECUTABLES = %w[
    computer-vm/bin/qemu-system-x86_64.exe computer-vm/bin/qemu-img.exe computer-vm/bin/qemu-egress.exe
    database/bin/postgres.exe intelligence/bin/intelligence-api.exe openbot/bin/openbot.exe intelligence/bin/psql.exe
    intelligence/bin/graphile-migrate.exe intelligence/bin/buffer-guard.exe
    intelligence/bin/learning-queue-migrate.exe openbot/bin/esbuild.exe
].freeze
WINDOWS_FIRMWARE = "computer-vm/share/edk2-x86_64-code.fd"
WINDOWS_DATA = [WINDOWS_FIRMWARE, "computer-vm/share/edk2-i386-vars.fd", MARKER].freeze
# The native app's minimum macOS. Every Mach-O in a Mac runtime must load on it.
NATIVE_MINIMUM = JSON.parse(File.read(File.join(__dir__, "../src-tauri/tauri.native-vnext-macos.conf.json")))
    .dig("bundle", "macOS", "minimumSystemVersion")

def assert(condition, message)
    raise message unless condition
end

def digest(path)
    Digest::SHA256.file(path).hexdigest
end

def fixture_file(root, name, bytes, mode = 0o644)
    path = File.join(root, name)
    FileUtils.mkdir_p(File.dirname(path))
    File.binwrite(path, bytes)
    File.chmod(mode, path)
    path
end

# A bundled resource tree and its manifest. `programs` maps a path to the bytes it holds.
def bundled_tree(source, target, executables, data, programs: {})
    records = (executables + data).to_h do |name|
        executable = executables.include?(name)
        bytes = programs.fetch(name) { MARKER_BYTES.fetch(name) { "fixture bytes for #{name}\n" } }
        path = fixture_file(source, name, bytes, executable ? 0o755 : 0o644)
        [name, { "sha256" => digest(path), "executable" => executable }]
    end
    manifest = {
        "version" => 1, "target" => target, "provider" => "embedded-postgres",
        "intelligence_commit" => "a" * 40, "files" => records.sort.to_h,
    }
    yield manifest if block_given?
    path = fixture_file(source, "manifest.json", JSON.pretty_generate(manifest) + "\n")
    [records, digest(path)]
end

# The export's tools as stage-native-export-tools.rb lays them out, for `target`, beside `output`:
# the folder and the records each file gets in the runtime.
EXPORT_PYTHON = { "aarch64-apple-darwin" => "python/bin/python3", "x86_64-pc-windows-msvc" => "python/python.exe" }.freeze

def export_tools(output, target, record_target: target)
    folder = File.join(File.dirname(output), "export-tools-#{File.basename(output)}")
    python = EXPORT_PYTHON.fetch(target)
    files = {
        "export/#{python}" => ["#!/bin/sh\nexit 0\n", true],
        "export/openbot-export-playwright.mjs" => ["export {};\n", false],
        "export/export-tools.json" => [JSON.generate("target" => record_target, "executables" => [python]), false],
    }
    records = files.to_h do |name, (bytes, executable)|
        path = fixture_file(folder, name, bytes, executable ? 0o755 : 0o644)
        [name, { "sha256" => digest(path), "executable" => executable }]
    end
    [folder, records]
end

# The web app as `bun run --cwd app build` leaves it, beside `output`, and the records each file
# gets in the runtime under openbot/app/dist.
APP_COMMIT = "c" * 40
APP_FILES = { "index.html" => "<!doctype html><p>Get started</p>\n", "assets/app.js" => "console.log(1);\n" }.freeze

def app_dist(output, files = APP_FILES)
    folder = File.join(File.dirname(output), "app-dist-#{File.basename(output)}")
    records = files.to_h do |name, bytes|
        path = fixture_file(folder, name, bytes)
        ["openbot/app/dist/#{name}", { "sha256" => digest(path), "executable" => false }]
    end
    [folder, records]
end

def app_tree_sha256(files = APP_FILES)
    Digest::SHA256.hexdigest(files.keys.sort.map { |name| "#{Digest::SHA256.hexdigest(files.fetch(name))}  #{name}\n" }.join)
end

# The artifacts kit as `bun run artifacts:kit` leaves it (app/dist-artifacts-kit), source maps and
# type declarations included; the runtime carries it without them, under openbot/artifacts-kit.
KIT_FILES = { "kit.json" => "{\"version\":1}\n", "ui.js" => "export {};\n" }.freeze
KIT_DROPPED = { "ui.js.map" => "{}\n", "ui.d.ts" => "export {};\n" }.freeze

def artifacts_kit(output, files = KIT_FILES.merge(KIT_DROPPED))
    folder = File.join(File.dirname(output), "artifacts-kit-#{File.basename(output)}")
    files.each { |name, bytes| fixture_file(folder, name, bytes) }
    records = KIT_FILES.select { |name, _bytes| files.key?(name) }.to_h do |name, bytes|
        ["openbot/artifacts-kit/#{name}", { "sha256" => Digest::SHA256.hexdigest(bytes), "executable" => false }]
    end
    [folder, records]
end

def build(source, pin, target, sign, output, label: nil, tools: export_tools(output, target).first,
    app: app_dist(output).first, kit: artifacts_kit(output).first, app_commit: APP_COMMIT, extra: [])
    command = [RbConfig.ruby, SCRIPT, "--input", source, "--manifest-sha256", pin,
        "--target", target, "--export-tools", tools, "--app-dist", app, "--artifacts-kit", kit,
        "--app-commit", app_commit, "--sign", sign, "--out", output]
    command += ["--label", label] if label
    Open3.capture3(*command, *extra)
end

# A minimal PE32+ image (the layout Windows and signtool read): a DOS header pointing at the PE
# signature, a COFF header, an optional header with 16 data directories, then `body`.
def pe_image(body, directories: 16)
    size = 112 + 8 * directories
    dos = "MZ".b + ("\0" * 58).b + [0x40].pack("V")
    coff = [0x8664, 0, 0, 0, 0, size, 0x22].pack("vvVVVvv")
    optional = ("\0" * size).b
    optional[0, 2] = [0x20b].pack("v")
    optional[108, 4] = [directories].pack("V")
    dos + "PE\0\0".b + coff + optional + body.b
end

# Stage 1's record of the PE files it handed out, as native-part-publish.yml's runtime-windows-stage
# writes it: unsigned/PATH and signed/PATH to the upper-case SHA-256.
def pe_record(path, unsigned, signed)
    record = { "unsigned" => unsigned, "signed" => signed }.flat_map do |kind, dir|
        files_under(dir).map { |name| ["#{kind}/#{name}", digest(File.join(dir, name)).upcase] }
    end.sort.to_h
    yield record if block_given?
    File.write(path, JSON.generate(record))
    path
end

# What Authenticode signing does to a PE, as signtool and AzureSignTool write it: pad the file to 8
# bytes, append a WIN_CERTIFICATE, point the Certificate Table data directory (index 4) at it, and
# set the checksum.
def authenticode_sign(bytes, certificate = "fixture PKCS#7 signature")
    signed = bytes.b.dup
    signed << ("\0" * ((8 - signed.bytesize % 8) % 8)).b
    offset = signed.bytesize
    blob = [8 + certificate.bytesize, 0x0200, 0x0002].pack("Vvv") + certificate.b
    blob << ("\0" * ((8 - blob.bytesize % 8) % 8)).b
    signed << blob
    optional = signed.unpack1("V", offset: 0x3c) + 24
    signed[optional + 112 + 4 * 8, 8] = [offset, blob.bytesize].pack("VV")
    signed[optional + 64, 4] = [0x1234].pack("V")
    signed
end

# publish-native-part.rb on a build's output, with a key file that does not exist: a runtime it
# refuses is refused before any key is read, so nothing is signed.
def publish_runtime(output, receipt: File.join(output, "receipt.json"))
    Open3.capture3(RbConfig.ruby, PUBLISH, "--part", "runtime", "--receipt", receipt,
        "--archive", File.join(output, "runtime.tar.zst"), "--sequence", "1", "--minimum-eligible-sequence", "1",
        "--channel", "proof", "--origin", "https://127.0.0.1:48443", "--launcher", "1",
        "--database-layout", "pg18-v1", "--key", File.join(output, "no-such-key.pem"),
        "--output", File.join(output, "published"), "--first-on-channel", "--release-commit", APP_COMMIT)
end

# Checks a built tree against its manifest and receipt the way a consumer would.
def recheck(output)
    tree = File.join(output, "runtime")
    receipt = JSON.parse(File.binread(File.join(output, "receipt.json")))
    manifest_path = File.join(tree, "manifest.json")
    assert(digest(manifest_path) == receipt.fetch("manifest_sha256"), "The receipt does not name the manifest")
    files = JSON.parse(File.binread(manifest_path)).fetch("files")
    assert(files.keys.sort == files_under(tree) - ["manifest.json"], "The manifest does not name exactly the tree")
    files.each do |name, record|
        assert(digest(File.join(tree, name)) == record.fetch("sha256"), "#{name} does not match its manifest record")
    end
    receipt
end

def files_under(root)
    Dir.glob("**/*", File::FNM_DOTMATCH, base: root).reject { |name| File.directory?(File.join(root, name)) }.sort
end

def unpack(archive, destination)
    FileUtils.mkdir_p(destination)
    tar = File.join(destination, "..", "#{File.basename(destination)}.tar")
    _, stderr, status = Open3.capture3("zstd", "-q", "-d", "--long=27", "-o", tar, archive)
    assert(status.success?, "The archive is not zstd: #{stderr}")
    _, stderr, status = Open3.capture3("tar", "-x", "-f", tar, "-C", destination)
    assert(status.success?, "The archive is not tar: #{stderr}")
    File.unlink(tar)
end

# OPENBOT_TEST_NO_CODESIGN=1 (or NATIVE_RUNTIME_TEST_NO_CODESIGN=1) leaves the Apple Silicon signing
# cases out on a Mac where codesign must not run (one whose keychain is in use); every other case
# still runs, and the Windows cases run anywhere.
def mac?
    RbConfig::CONFIG["host_os"].include?("darwin") &&
        ENV["OPENBOT_TEST_NO_CODESIGN"] != "1" &&
        ENV["NATIVE_RUNTIME_TEST_NO_CODESIGN"] != "1"
end

# A real Mach-O program that runs and exits 0, built to load on macOS `minimum`. The system's own
# programs need the build Mac's macOS, so they are no stand-in for a runtime binary.
def mac_program(root, name, minimum, code: "int main(void) { return 0; }\n", flags: [])
    path = File.join(root, name)
    _, stderr, status = Open3.capture3("cc", *flags, "-x", "c", "-", "-mmacosx-version-min=#{minimum}", "-o", path,
        stdin_data: code)
    assert(status.success?, "Could not build a test program for macOS #{minimum}: #{stderr}")
    File.binread(path)
end

# A program that names a path in its bytes, as a search path or a panic location does.
def program_naming(root, name, minimum, *paths)
    strings = paths.map { |path| "\"#{path}\"" }.join(", ")
    mac_program(root, name, minimum,
        code: "const char *volatile paths[] = { #{strings} };\nint main(void) { return paths[0] == 0; }\n")
end

Dir.mktmpdir("openbot-native-runtime-test-") do |root|
    # An Apple Silicon runtime, signed ad hoc. Run on a Mac: it signs a real Mach-O file.
    if mac?
        source = File.join(root, "mac-input")
        # Homebrew as a build tool leaves harmless paths behind, which the build accepts: a search
        # path, and the Rust toolchain's own source in a panic location.
        programs = { MAC_PROGRAM => program_naming(root, "floor-program", NATIVE_MINIMUM, "/opt/homebrew/bin/docker",
            "/opt/homebrew/Cellar/rust/1.92.0/lib/rustlib/src/rust/library/core/src/panicking.rs") }
        records, pin = bundled_tree(source, "aarch64-apple-darwin", MAC_EXECUTABLES, MAC_DATA, programs: programs)
        output = File.join(root, "mac-output")
        tools, export_records = export_tools(output, "aarch64-apple-darwin")
        app, app_records = app_dist(output)
        kit, kit_records = artifacts_kit(output)
        records = records.merge(export_records).merge(app_records).merge(kit_records)
        stdout, stderr, status = build(source, pin, "aarch64-apple-darwin", "adhoc", output, tools: tools, app: app,
            kit: kit)
        assert(status.success?, "Expected an Apple Silicon runtime: #{stderr}")
        tree = File.join(output, "runtime")
        assert(files_under(output) - files_under(tree).map { |name| "runtime/#{name}" } ==
            %w[receipt.json runtime.tar.zst], "The output holds more than the tree, archive and receipt")
        assert(!File.exist?(File.join(tree, GUEST)), "The runtime carries the guest")
        assert(!File.exist?(File.join(tree, "computer-vm/guest-delivery.json")), "The runtime carries a guest policy")

        manifest_path = File.join(tree, "manifest.json")
        manifest = JSON.parse(File.binread(manifest_path))
        expected_names = records.keys - [GUEST]
        assert(manifest.keys.sort == %w[app_commit app_dist_tree_sha256 artifacts_kit_tree_sha256 files
            intelligence_commit provider target version] &&
            manifest.values_at("version", "target", "provider", "intelligence_commit", "app_commit",
                "app_dist_tree_sha256", "artifacts_kit_tree_sha256") ==
            [1, "aarch64-apple-darwin", "embedded-postgres", "a" * 40, APP_COMMIT, app_tree_sha256,
                app_tree_sha256(KIT_FILES)],
            "The runtime manifest header changed")
        assert(manifest.fetch("files").keys == expected_names.sort, "The manifest does not name exactly the kept files")
        assert(files_under(tree) == (expected_names + ["manifest.json"]).sort, "The tree holds undeclared files")
        manifest.fetch("files").each do |name, record|
            assert(record == { "sha256" => digest(File.join(tree, name)), "executable" => records.fetch(name).fetch("executable") },
                "The manifest record for #{name} does not describe the built bytes")
            assert((File.stat(File.join(tree, name)).mode & 0o022).zero?, "#{name} is writable by others")
        end
        program = File.join(tree, MAC_PROGRAM)
        assert(digest(program) != records.fetch(MAC_PROGRAM).fetch("sha256"), "The program was not signed")
        assert(digest(File.join(source, MAC_PROGRAM)) == records.fetch(MAC_PROGRAM).fetch("sha256"),
            "The build changed its input")
        _, stderr, status = Open3.capture3("codesign", "--verify", "--strict", program)
        assert(status.success?, "The signed program does not verify: #{stderr}")
        _, details, = Open3.capture3("codesign", "-d", "--verbose=2", program)
        # Ad hoc signing leaves the hardened runtime off: its library validation would refuse the
        # runtime's own ad hoc libraries (no Team ID).
        assert(details.include?("flags=0x2(adhoc)"), "The program is not signed ad hoc without the hardened runtime: #{details}")
        _, _, status = Open3.capture3(program)
        assert(status.success?, "The signed program no longer runs")
        assert(manifest.fetch("files").fetch("export/python/bin/python3").fetch("executable") &&
            File.executable?(File.join(tree, "export/python/bin/python3")), "The export's Python is not a program")
        puts "PASS an Apple Silicon runtime is signed, re-manifested over the signed bytes and leaves its input alone"
        puts "PASS the runtime carries the export tools, its programs declared as programs"

        archive = File.join(output, "runtime.tar.zst")
        unpacked = File.join(root, "mac-unpacked")
        unpack(archive, unpacked)
        assert(files_under(unpacked) == files_under(tree), "The archive does not hold exactly the tree")
        files_under(tree).each do |name|
            assert(digest(File.join(unpacked, name)) == digest(File.join(tree, name)), "Archived bytes differ: #{name}")
        end
        receipt = JSON.parse(File.binread(File.join(output, "receipt.json")))
        expected_receipt = {
            "target" => "aarch64-apple-darwin",
            "provider" => "embedded-postgres",
            "intelligence_commit" => "a" * 40,
            "app_commit" => APP_COMMIT,
            "app_dist_tree_sha256" => app_tree_sha256,
            "artifacts_kit_tree_sha256" => app_tree_sha256(KIT_FILES),
            "label" => nil,
            "input_manifest_sha256" => pin,
            "manifest_sha256" => digest(manifest_path),
            "file_count" => expected_names.size,
            "signing" => "adhoc",
            "signed_mach_o" => 1,
            "signed_pe" => 0,
            "format" => "tar.zst",
            "sha256" => digest(archive),
            "byte_length" => File.size(archive),
            "provides" => {
                "firmware" => digest(File.join(tree, MAC_FIRMWARE)),
                "boot_policy" => "stock-qemu-egress-v1",
            },
        }
        assert(receipt == expected_receipt, "The receipt is wrong: #{receipt} != #{expected_receipt}")
        assert(JSON.parse(stdout) == expected_receipt, "The reported receipt is wrong: #{stdout}")
        puts "PASS the archive holds exactly the tree and the receipt describes it"

        _, stderr, status = build(source, pin, "aarch64-apple-darwin", "adhoc", output)
        assert(!status.success? && stderr.include?("empty"), "A second build wrote over the first")
        assert(digest(archive) == expected_receipt.fetch("sha256"), "A refused build changed the earlier archive")
        puts "PASS an existing build is preserved"

        refused = File.join(root, "mac-unsigned")
        _, stderr, status = build(source, pin, "aarch64-apple-darwin", "none", refused)
        assert(!status.success? && stderr.include?("must be signed") && !File.exist?(File.join(refused, "runtime")),
            "An unsigned Apple Silicon runtime was built")
        puts "PASS an Apple Silicon runtime must be signed"

        # A binary built for a newer macOS than the native minimum cannot load there: the build
        # refuses the input and names the file and the version it needs.
        newer = "#{NATIVE_MINIMUM.split('.').first.to_i + 1}.0"
        floor = File.join(root, "floor-program")
        too_new = File.join(root, "too-new-program")
        _, stderr, status = Open3.capture3("vtool", "-set-build-version", "macos", newer, newer, "-replace",
            "-output", too_new, floor)
        assert(status.success?, "Could not make a program for macOS #{newer}: #{stderr}")
        source = File.join(root, "mac-too-new-input")
        programs = { MAC_PROGRAM => File.binread(too_new), "database/bin/postgres" => File.binread(floor) }
        _, pin = bundled_tree(source, "aarch64-apple-darwin", MAC_EXECUTABLES, MAC_DATA, programs: programs)
        refused = File.join(root, "mac-too-new")
        _, stderr, status = build(source, pin, "aarch64-apple-darwin", "adhoc", refused)
        assert(!status.success? && stderr.include?("#{MAC_PROGRAM}: #{newer}") &&
            stderr.include?("native minimum #{NATIVE_MINIMUM}") && !stderr.include?("database/bin/postgres") &&
            !File.exist?(File.join(refused, "runtime")),
            "An input with a binary for macOS #{newer} was not refused by name: #{stderr}")
        puts "PASS an Apple Silicon input with a binary for a newer macOS than the native minimum is refused"

        # A binary that declares the minimum but calls a system API newer than it (GLib's pipe2,
        # macOS 27 and later in the SDK) weak-imports it: NULL on the minimum macOS, a crash when
        # called. The build refuses it and names the file and the symbol; a binary with no such
        # call is not named.
        weak = mac_program(root, "weak-pipe2", NATIVE_MINIMUM, flags: ["-Wno-unguarded-availability-new"],
            code: "#include <unistd.h>\nint main(void) { int fds[2]; return pipe2(fds, 0); }\n")
        source = File.join(root, "mac-weak-input")
        programs = { MAC_PROGRAM => weak, "database/bin/postgres" => File.binread(floor) }
        _, pin = bundled_tree(source, "aarch64-apple-darwin", MAC_EXECUTABLES, MAC_DATA, programs: programs)
        refused = File.join(root, "mac-weak")
        _, stderr, status = build(source, pin, "aarch64-apple-darwin", "adhoc", refused)
        assert(!status.success? && stderr.include?("#{MAC_PROGRAM}: _pipe2 (from libSystem)") &&
            stderr.include?("minimum macOS #{NATIVE_MINIMUM}") && !stderr.include?("database/bin/postgres") &&
            !File.exist?(File.join(refused, "runtime")),
            "An input that weak-imports pipe2 was not refused by name: #{stderr}")
        puts "PASS an Apple Silicon input that weak-imports a system API newer than the native minimum is refused"

        # Nothing Homebrew built may ship: a program that loads a library from a Homebrew prefix, a
        # library copied out of a keg (its formula's Cellar path is still in it), and a Computer
        # binary with no recorded origin are each refused by name. A clean program is not named.
        library = File.join(root, "libfixture.dylib")
        mac_program(root, "libfixture.dylib", NATIVE_MINIMUM, code: "int fixture(void) { return 0; }\n",
            flags: ["-dynamiclib", "-install_name", "/opt/homebrew/opt/fixture/lib/libfixture.dylib"])
        linked = mac_program(root, "homebrew-linked", NATIVE_MINIMUM,
            code: "int fixture(void);\nint main(void) { return fixture(); }\n", flags: [library])
        bottled = program_naming(root, "bottled", NATIVE_MINIMUM, "/opt/homebrew/Cellar/qemu/10.2.0/share/qemu")
        source = File.join(root, "mac-homebrew-input")
        programs = {
            MAC_PROGRAM => linked,
            "intelligence/bin/intelligence-api" => bottled,
            "computer-vm/bin/qemu-img" => File.binread(floor),
            "database/bin/postgres" => File.binread(floor),
        }
        _, pin = bundled_tree(source, "aarch64-apple-darwin", MAC_EXECUTABLES, MAC_DATA, programs: programs)
        refused = File.join(root, "mac-homebrew")
        _, stderr, status = build(source, pin, "aarch64-apple-darwin", "adhoc", refused)
        assert(!status.success? &&
            stderr.include?("#{MAC_PROGRAM}: LC_LOAD_DYLIB /opt/homebrew/opt/fixture/lib/libfixture.dylib") &&
            stderr.include?("intelligence/bin/intelligence-api: built in or copied from Homebrew's qemu keg") &&
            stderr.include?("computer-vm/bin/qemu-img: no origin in computer-vm/provenance.json") &&
            !stderr.include?("database/bin/postgres") && !File.exist?(File.join(refused, "runtime")),
            "An input with Homebrew files was not refused by name: #{stderr}")
        puts "PASS an Apple Silicon input that ships anything Homebrew built is refused, file by file"

        # The same Computer binary, recorded with its upstream origin and digest, passes.
        programs.delete(MAC_PROGRAM)
        programs.delete("intelligence/bin/intelligence-api")
        provenance = { "files" => { "bin/qemu-img" => {
            "origin" => "https://download.qemu.org/qemu-10.2.0.tar.xz", "sha256" => digest(floor),
        } } }
        programs["computer-vm/provenance.json"] = JSON.generate(provenance)
        source = File.join(root, "mac-upstream-input")
        _, pin = bundled_tree(source, "aarch64-apple-darwin", MAC_EXECUTABLES, MAC_DATA + ["computer-vm/provenance.json"],
            programs: programs)
        _, stderr, status = build(source, pin, "aarch64-apple-darwin", "adhoc", File.join(root, "mac-upstream"))
        assert(status.success?, "An input whose Computer binary has its upstream origin was refused: #{stderr}")
        puts "PASS an Apple Silicon input whose Computer binaries record their upstream origin is built"
    else
        puts "SKIP the Apple Silicon signing cases need macOS codesign"
    end

    # What a runtime must carry to ship: the Recorder's profile, and the guest policy with its egress
    # carrier. An Apple Silicon input of plain files (no Mach-O, so nothing to sign) is built ad hoc.
    mac_input = lambda do |name, executables: MAC_EXECUTABLES, data: MAC_DATA, programs: {}|
        source = File.join(root, "#{name}-input")
        _, pin = bundled_tree(source, "aarch64-apple-darwin", executables, data, programs: programs)
        [source, pin]
    end
    source, pin = mac_input.call("shipping-complete")
    complete = File.join(root, "shipping-complete")
    _, stderr, status = build(source, pin, "aarch64-apple-darwin", "adhoc", complete)
    assert(status.success?, "An Apple Silicon input with everything a runtime ships was refused: #{stderr}")
    assert(!JSON.parse(File.binread(File.join(complete, "receipt.json"))).key?("test_build"),
        "A shipping build is marked a test build")
    puts "PASS an Apple Silicon input with the Recorder, the guest policy and its carrier is built"

    {
        "without the Recorder" => [{ data: MAC_DATA - [RECORDER] }, ["no #{RECORDER}"]],
        "with another Recorder profile" => [{ programs: { RECORDER => "recorder-older\n" } }, [RECORDER]],
        "ungoverned" => [{ executables: MAC_EXECUTABLES - [MAC_EGRESS], data: MAC_DATA - [MARKER] },
            ["no #{MARKER}", "no #{MAC_EGRESS}"]],
        "without the egress carrier" => [{ executables: MAC_EXECUTABLES - [MAC_EGRESS] }, ["no #{MAC_EGRESS}"]],
    }.each do |what, (input, named)|
        slug = what.tr(" ", "-")
        source, pin = mac_input.call("shipping-#{slug}", **input)
        refused = File.join(root, "shipping-#{slug}")
        _, stderr, status = build(source, pin, "aarch64-apple-darwin", "adhoc", refused)
        assert(!status.success? && named.all? { |words| stderr.include?(words) } &&
            (!File.exist?(refused) || Dir.empty?(refused)),
            "An Apple Silicon input #{what} was not refused by name: #{stderr}")
        puts "PASS an Apple Silicon input #{what} is refused"
    end

    # A test build without them is made only when asked for, marked so, and never published.
    source, pin = mac_input.call("test-build", executables: MAC_EXECUTABLES - [MAC_EGRESS],
        data: MAC_DATA - [MARKER, RECORDER])
    test_build = File.join(root, "test-build")
    _, stderr, status = build(source, pin, "aarch64-apple-darwin", "adhoc", test_build,
        extra: ["--test-build-without-shipping-markers"])
    assert(status.success?, "A test build without the shipping markers was refused: #{stderr}")
    receipt = JSON.parse(File.binread(File.join(test_build, "receipt.json")))
    assert(receipt["test_build"] == true, "A test build's receipt does not say so: #{receipt}")
    puts "PASS a test build without the shipping markers is made only behind its flag, and says so"
    _, stderr, status = publish_runtime(test_build)
    assert(!status.success? && stderr.include?("test build") && !File.exist?(File.join(test_build, "published")),
        "A test build was not refused for publishing: #{stderr}")
    puts "PASS a test build is never published"
    # The archive is checked too, so a receipt with the mark taken off does not get it through.
    receipt.delete("test_build")
    unmarked = File.join(test_build, "unmarked-receipt.json")
    File.binwrite(unmarked, JSON.pretty_generate(receipt) + "\n")
    _, stderr, status = publish_runtime(test_build, receipt: unmarked)
    assert(!status.success? && stderr.include?("no #{RECORDER}") && stderr.include?("no #{MARKER}") &&
        stderr.include?("no #{MAC_EGRESS}") && !File.exist?(File.join(test_build, "published")),
        "A runtime without the shipping markers was not refused for publishing by name: #{stderr}")
    puts "PASS a runtime archive without the shipping markers is never published"

    # A Windows runtime, unsigned, as the local proof builds it. Its bytes do not change. The input
    # carries a stale app at openbot/app/dist; the runtime carries the one --app-dist holds instead.
    source = File.join(root, "windows-input")
    stale = "openbot/app/dist/index.html"
    records, pin = bundled_tree(source, "x86_64-pc-windows-msvc", WINDOWS_EXECUTABLES, WINDOWS_DATA + [stale],
        programs: { stale => "<!doctype html><p>Continue</p>\n" })
    output = File.join(root, "windows-output")
    tools, export_records = export_tools(output, "x86_64-pc-windows-msvc")
    app, app_records = app_dist(output)
    kit, kit_records = artifacts_kit(output)
    records = records.reject { |name, _record| name == stale }.merge(export_records).merge(app_records)
        .merge(kit_records)
    _, stderr, status = build(source, pin, "x86_64-pc-windows-msvc", "none", output, tools: tools, app: app, kit: kit)
    assert(status.success?, "Expected an unsigned Windows runtime: #{stderr}")
    tree = File.join(output, "runtime")
    manifest = JSON.parse(File.binread(File.join(tree, "manifest.json")))
    # The Recorder's profile is added, so Windows launches the native Recorder as the Mac does.
    recorder = "computer-vm/recorder-runtime"
    assert(File.binread(File.join(tree, recorder)) == "recorder-vnext-trajectory-v1\n", "The Windows runtime has no Recorder profile")
    records = records.merge(recorder => { "sha256" => digest(File.join(tree, recorder)), "executable" => false })
    assert(manifest.fetch("files") == records.sort.to_h, "An unsigned Windows runtime changed its records")
    assert(File.binread(File.join(tree, stale)) == APP_FILES.fetch("index.html"), "The runtime kept the input's stale app")
    assert(manifest.values_at("app_commit", "app_dist_tree_sha256", "artifacts_kit_tree_sha256") ==
        [APP_COMMIT, app_tree_sha256, app_tree_sha256(KIT_FILES)],
        "The runtime manifest does not name the app commit and the app's and kit's trees")
    assert(KIT_DROPPED.keys.none? { |name| File.exist?(File.join(tree, "openbot/artifacts-kit", name)) },
        "The runtime carries the kit's source maps or type declarations")
    puts "PASS the Windows runtime carries the app and kit built from --app-commit, not the input's, and names " \
        "their commit and trees"
    receipt = JSON.parse(File.binread(File.join(output, "receipt.json")))
    assert(receipt.fetch("signing") == "none" && receipt.fetch("signed_mach_o").zero? &&
        receipt.fetch("provides") == { "firmware" => digest(File.join(tree, WINDOWS_FIRMWARE)), "boot_policy" => "stock-qemu-egress-v1" },
        "The Windows receipt is wrong: #{receipt}")
    unpacked = File.join(root, "windows-unpacked")
    unpack(File.join(output, "runtime.tar.zst"), unpacked)
    assert(files_under(unpacked) == files_under(tree), "The Windows archive does not hold exactly the tree")
    puts "PASS an unsigned Windows runtime keeps its bytes and records"

    # Two labels on the same input give two runtimes with different manifest digests, each of
    # which checks out against its own manifest (proof runtimes N and N+1 are built this way).
    labelled = %w[proof-1 proof-2].map do |label|
        out = File.join(root, "labelled-#{label}")
        _, stderr, status = build(source, pin, "x86_64-pc-windows-msvc", "none", out, label: label)
        assert(status.success?, "Expected a labelled runtime: #{stderr}")
        receipt = recheck(out)
        label_file = File.join(out, "runtime", "openbot-runtime-label.txt")
        assert(File.binread(label_file) == "#{label}\n", "The label file does not hold the label")
        assert(JSON.parse(File.binread(File.join(out, "runtime", "manifest.json")))
            .fetch("files").fetch("openbot-runtime-label.txt").fetch("executable") == false,
            "The label file is not declared as data")
        assert(receipt.fetch("label") == label, "The receipt does not record the label")
        receipt
    end
    digests = labelled.map { |receipt| receipt.fetch("manifest_sha256") }
    assert(digests.uniq.size == 2 && !digests.include?(recheck(output).fetch("manifest_sha256")),
        "Labels did not give distinct manifest digests: #{digests}")
    assert(labelled.map { |receipt| receipt.fetch("sha256") }.uniq.size == 2, "Labels did not give distinct archives")
    puts "PASS two labels give two manifest digests that both re-check"
    _, stderr, status = build(source, pin, "x86_64-pc-windows-msvc", "none", File.join(root, "bad-label"), label: "a b")
    assert(!status.success? && stderr.include?("--label") && !File.exist?(File.join(root, "bad-label")),
        "A label with a space was accepted")
    puts "PASS a label outside the allowed characters is refused"

    # Inputs and options the build must refuse, leaving no output behind.
    refuse = lambda do |name, expected, target: "x86_64-pc-windows-msvc", sign: "none", pin_for: nil, &tweak|
        input = File.join(root, "#{name}-input")
        _, real_pin = bundled_tree(input, "x86_64-pc-windows-msvc", WINDOWS_EXECUTABLES, WINDOWS_DATA) do |doc|
            tweak&.call(doc, input)
        end
        out = File.join(root, "#{name}-output")
        stdout, stderr, status = build(input, pin_for || real_pin, target, sign, out)
        assert(!status.success?, "#{name}: the build was accepted: #{stdout}")
        assert(stderr.include?(expected), "#{name}: expected #{expected.inspect}, got #{stderr.strip.inspect}")
        assert(!File.exist?(out) || Dir.empty?(out), "#{name}: a refused build left a partial result")
        puts "PASS #{name} is refused"
    end
    refuse.call("manifest with another pin", "does not match the approved SHA-256", pin_for: "0" * 64)
    refuse.call("manifest for another target", "does not match --target", target: "aarch64-apple-darwin", sign: "adhoc")
    refuse.call("ad hoc Windows signing", "Windows runtime is signed by the signing workflow", sign: "adhoc")
    refuse.call("unknown signing", "--sign", sign: "sometimes")
    refuse.call("manifest naming a guest policy", "already names a guest policy") do |doc, input|
        path = fixture_file(input, "computer-vm/guest-delivery.json", "{}\n")
        doc["files"]["computer-vm/guest-delivery.json"] = { "sha256" => digest(path), "executable" => false }
    end
    refuse.call("changed input bytes", "Resource SHA-256 mismatch: openbot/bin/esbuild.exe") do |_doc, input|
        fixture_file(input, "openbot/bin/esbuild.exe", "changed\n", 0o755)
    end
    refuse.call("undeclared input file", "Undeclared resource: openbot/bin/extra") do |_doc, input|
        fixture_file(input, "openbot/bin/extra", "extra\n")
    end
    refuse.call("missing required program", "Missing required executable openbot/bin/esbuild.exe") do |doc|
        doc["files"]["openbot/bin/esbuild.exe"]["executable"] = false
    end

    # An app commit that is not a full commit, or an app with no index.html, is refused.
    out = File.join(root, "short-app-commit-output")
    _, stderr, status = build(source, pin, "x86_64-pc-windows-msvc", "none", out, app_commit: "c" * 12)
    assert(!status.success? && stderr.include?("--app-commit") && !File.exist?(out),
        "A short app commit was accepted: #{stderr}")
    puts "PASS an app commit that is not a full commit is refused"
    out = File.join(root, "no-index-output")
    app, = app_dist(out, { "assets/app.js" => "console.log(1);\n" })
    _, stderr, status = build(source, pin, "x86_64-pc-windows-msvc", "none", out, app: app)
    assert(!status.success? && stderr.include?("no index.html") && !File.exist?(out),
        "An app with no index.html was accepted: #{stderr}")
    puts "PASS an app with no index.html is refused"
    out = File.join(root, "no-kit-json-output")
    kit, = artifacts_kit(out, { "ui.js" => "export {};\n" })
    _, stderr, status = build(source, pin, "x86_64-pc-windows-msvc", "none", out, kit: kit)
    assert(!status.success? && stderr.include?("no kit.json") && !File.exist?(out),
        "An artifacts kit with no kit.json was accepted: #{stderr}")
    puts "PASS an artifacts kit with no kit.json is refused"

    # Export tools staged for another target are refused, leaving no output behind.
    _, pin = bundled_tree(File.join(root, "export-target-input"), "x86_64-pc-windows-msvc", WINDOWS_EXECUTABLES, WINDOWS_DATA)
    out = File.join(root, "export-target-output")
    tools, = export_tools(out, "x86_64-pc-windows-msvc", record_target: "aarch64-apple-darwin")
    _, stderr, status = build(File.join(root, "export-target-input"), pin, "x86_64-pc-windows-msvc", "none", out, tools: tools)
    assert(!status.success? && stderr.include?("not --target") && (!File.exist?(out) || Dir.empty?(out)),
        "Export tools for another target were accepted: #{stderr}")
    puts "PASS export tools staged for another target are refused"

    # A Windows runtime signed with Authenticode before its manifest is written. Stage 1 (no keys)
    # builds it unsigned and exports every PE file that carries no signature; the signing job signs
    # exactly those; stage 2 rebuilds the same input with the signed files in place, so the manifest,
    # and the descriptor's pin over it, name the signed bytes.
    pe_programs = %w[openbot/bin/openbot.exe database/bin/postgres.exe computer-vm/bin/qemu-system-x86_64.exe]
    vendor_signed = "intelligence/bin/psql.exe"
    pe_bytes = pe_programs.to_h { |name| [name, pe_image("program #{name}\n")] }
    pe_bytes[vendor_signed] = authenticode_sign(pe_image("vendor program\n"), "vendor signature")
    win_source = File.join(root, "authenticode-input")
    _, win_pin = bundled_tree(win_source, "x86_64-pc-windows-msvc", WINDOWS_EXECUTABLES, WINDOWS_DATA, programs: pe_bytes)
    win_tools = lambda do |out|
        folder, records = export_tools(out, "x86_64-pc-windows-msvc")
        fixture_file(folder, "export/python/python.exe", pe_image("python\n"), 0o755)
        [folder, records]
    end
    stage1 = File.join(root, "authenticode-stage1")
    exported = File.join(root, "authenticode-unsigned-pe")
    exported_signed = File.join(root, "authenticode-signed-input-pe")
    tools1, = win_tools.call(stage1)
    _, stderr, status = build(win_source, win_pin, "x86_64-pc-windows-msvc", "none", stage1, tools: tools1,
        extra: ["--export-pe", exported, "--export-signed-pe", exported_signed])
    assert(status.success?, "Stage 1 of an Authenticode runtime failed: #{stderr}")
    want = (pe_programs + ["export/python/python.exe"]).sort
    assert(files_under(exported) == want, "Stage 1 exported #{files_under(exported)}, not the unsigned PE files #{want}")
    # A PE file that already carries a signature is handed out too, as it is: the signing job checks
    # its signature is valid, timestamped and from a publisher on the committed list. A certificate
    # table alone ("vendor signature" here) is not a signature anyone checked.
    assert(files_under(exported_signed) == [vendor_signed],
        "Stage 1 handed out #{files_under(exported_signed)} for checking, not the signed PE files [#{vendor_signed}]")
    assert(File.binread(File.join(exported_signed, vendor_signed)) == pe_bytes[vendor_signed],
        "The signed PE file handed out for checking is not the input's")
    puts "PASS stage 1 hands out the PE files that already carry a signature, for the signing job to check"
    _, stderr, status = build(win_source, win_pin, "x86_64-pc-windows-msvc", "none", File.join(root, "signed-pe-alone"),
        tools: win_tools.call(File.join(root, "signed-pe-alone")).first,
        extra: ["--export-signed-pe", File.join(root, "signed-pe-alone-out")])
    assert(!status.success? && stderr.include?("--export-signed-pe goes with --export-pe"),
        "--export-signed-pe without --export-pe was accepted: #{stderr}")
    puts "PASS --export-signed-pe without --export-pe is refused"
    assert(JSON.parse(File.binread(File.join(stage1, "receipt.json"))).fetch("signing") == "none",
        "Stage 1's unsigned runtime does not say it is unsigned")
    puts "PASS stage 1 exports exactly the PE files that carry no signature"

    signed_dir = File.join(root, "authenticode-signed-pe")
    want.each do |name|
        fixture_file(signed_dir, name, authenticode_sign(File.binread(File.join(exported, name))), 0o644)
    end
    handed_out = pe_record(File.join(root, "authenticode-pe-sha256.json"), exported, exported_signed)
    stage2 = File.join(root, "authenticode-stage2")
    tools2, = win_tools.call(stage2)
    _, stderr, status = build(win_source, win_pin, "x86_64-pc-windows-msvc", "authenticode", stage2, tools: tools2,
        extra: ["--presigned", signed_dir, "--expect-pe", handed_out])
    assert(status.success?, "Stage 2 of an Authenticode runtime failed: #{stderr}")
    receipt = recheck(stage2)
    assert(receipt.fetch("signing") == "authenticode" && receipt.fetch("signed_pe") == want.size &&
        receipt.fetch("signed_mach_o").zero?, "The Authenticode receipt is wrong: #{receipt}")
    tree = File.join(stage2, "runtime")
    want.each do |name|
        assert(File.binread(File.join(tree, name)) == File.binread(File.join(signed_dir, name)),
            "#{name} in the runtime is not its signed file")
    end
    assert(File.binread(File.join(tree, vendor_signed)) == pe_bytes[vendor_signed], "The vendor-signed program changed")
    unpacked = File.join(root, "authenticode-unpacked")
    unpack(File.join(stage2, "runtime.tar.zst"), unpacked)
    want.each do |name|
        assert(File.binread(File.join(unpacked, name)) == File.binread(File.join(signed_dir, name)),
            "#{name} in the archive is not its signed file")
    end
    puts "PASS stage 2 writes the manifest and archive over the Authenticode-signed files"

    presigned_refused = lambda do |name, expected, sign: "authenticode", target: "x86_64-pc-windows-msvc", record: handed_out, &tweak|
        dir = File.join(root, "presigned-#{name.tr(' ', '-')}")
        FileUtils.cp_r(signed_dir, dir)
        tweak&.call(dir)
        out = File.join(root, "presigned-#{name.tr(' ', '-')}-out")
        tools, = win_tools.call(out)
        expect = record ? ["--expect-pe", record] : []
        _, stderr, status = build(win_source, win_pin, target, sign, out, tools: tools, extra: ["--presigned", dir, *expect])
        assert(!status.success? && stderr.include?(expected),
            "#{name}: expected #{expected.inspect}, got #{status.success? ? 'success' : stderr.strip.inspect}")
        assert(!File.exist?(out) || Dir.empty?(out), "#{name}: a refused build left a partial result")
        puts "PASS a presigned set with #{name} is refused"
    end
    presigned_refused.call("a file missing", "The signed PE files are not exactly the runtime's unsigned ones") do |dir|
        File.unlink(File.join(dir, pe_programs.first))
    end
    presigned_refused.call("an extra file", "The signed PE files are not exactly the runtime's unsigned ones") do |dir|
        fixture_file(dir, "openbot/bin/extra.exe", authenticode_sign(pe_image("extra\n")))
    end
    presigned_refused.call("an unsigned file", "carries no Authenticode signature") do |dir|
        File.binwrite(File.join(dir, pe_programs.first), pe_image("program #{pe_programs.first}\n"))
    end
    presigned_refused.call("other code under a signature", "is not the runtime's own file signed") do |dir|
        File.binwrite(File.join(dir, pe_programs.first), authenticode_sign(pe_image("other code\n")))
    end
    presigned_refused.call("no PE at all", "is not a PE file") do |dir|
        File.binwrite(File.join(dir, pe_programs.first), "not a program\n")
    end
    presigned_refused.call("no Authenticode signing", "--presigned is only for --sign authenticode", sign: "none", record: nil)
    # Stage 3 checks its own PE files against stage 1's record, the ones the input carries signed
    # included: a vendor-signed file that is not the one the signing job checked stops it.
    presigned_refused.call("no record of stage 1's files", "--sign authenticode needs --expect-pe", record: nil)
    presigned_refused.call("a vendor-signed file other than stage 1's", "are not the ones stage 1 handed out",
        record: pe_record(File.join(root, "record-other-vendor.json"), exported, exported_signed) { |record|
            record["signed/#{vendor_signed}"] = "0" * 64
        })
    presigned_refused.call("a vendor-signed file stage 1 never handed out", "are not the ones stage 1 handed out",
        record: pe_record(File.join(root, "record-no-vendor.json"), exported, exported_signed) { |record|
            record.delete("signed/#{vendor_signed}")
        })
    presigned_refused.call("an unsigned file other than stage 1's", "are not the ones stage 1 handed out",
        record: pe_record(File.join(root, "record-other-unsigned.json"), exported, exported_signed) { |record|
            record["unsigned/#{pe_programs.first}"] = "0" * 64
        })

    # A PE whose layout the build cannot read (here 4 data directories: no Certificate Table entry)
    # can be neither signed nor checked, so it stops stage 1 instead of shipping unlisted.
    odd_source = File.join(root, "odd-pe-input")
    odd_bytes = pe_bytes.merge("openbot/bin/esbuild.exe" => pe_image("few directories\n", directories: 4))
    _, odd_pin = bundled_tree(odd_source, "x86_64-pc-windows-msvc", WINDOWS_EXECUTABLES, WINDOWS_DATA, programs: odd_bytes)
    odd_out = File.join(root, "odd-pe-stage1")
    _, stderr, status = build(odd_source, odd_pin, "x86_64-pc-windows-msvc", "none", odd_out,
        tools: win_tools.call(odd_out).first,
        extra: ["--export-pe", File.join(root, "odd-pe-unsigned"), "--export-signed-pe", File.join(root, "odd-pe-signed")])
    assert(!status.success? && stderr.include?("openbot/bin/esbuild.exe is a PE file with a layout this build cannot read"),
        "A PE with an unreadable layout was not refused: #{status.success? ? 'success' : stderr.strip.inspect}")
    assert(!File.exist?(odd_out) || Dir.empty?(odd_out), "A refused build left a partial result")
    puts "PASS a PE file whose layout the build cannot read stops stage 1"
    _, stderr, status = build(win_source, win_pin, "x86_64-pc-windows-msvc", "authenticode", File.join(root, "no-presigned"),
        tools: win_tools.call(File.join(root, "no-presigned")).first)
    assert(!status.success? && stderr.include?("--sign authenticode needs --presigned"),
        "Authenticode signing without the signed files was accepted: #{stderr}")
    puts "PASS --sign authenticode without --presigned is refused"
    _, stderr, status = build(win_source, win_pin, "x86_64-pc-windows-msvc", "authenticode", File.join(root, "export-signed"),
        tools: win_tools.call(File.join(root, "export-signed")).first, extra: ["--presigned", signed_dir, "--expect-pe", handed_out, "--export-pe", File.join(root, "x")])
    assert(!status.success? && stderr.include?("--export-pe is only for --sign none"),
        "--export-pe on a signed build was accepted: #{stderr}")
    puts "PASS --export-pe on a signed build is refused"
end
