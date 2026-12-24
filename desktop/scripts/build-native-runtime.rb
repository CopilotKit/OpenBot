# Builds the native backend runtime part: a signed, manifest-described tree and its `tar.zst`
# archive, from the approved bundled native input (the tree the native Desktop build used to carry).
#
#   ruby build-native-runtime.rb --input DIR --manifest-sha256 PIN \
#       --target aarch64-apple-darwin|x86_64-pc-windows-msvc \
#       --export-tools DIR --app-dist DIR --artifacts-kit DIR --app-commit SHA \
#       --sign adhoc|developer-id:IDENTITY|none|authenticode --out DIR [--label TEXT] \
#       [--export-pe DIR [--export-signed-pe DIR]] [--presigned DIR --expect-pe FILE] \
#       [--test-build-without-shipping-markers]
#
# --app-dist is the web app (`bun run --cwd app build`'s app/dist) and --artifacts-kit the artifacts
# kit (`bun run artifacts:kit`'s app/dist-artifacts-kit; its source maps and type declarations are
# left out), both built from --app-commit, the full commit. They replace any the input carries at
# openbot/app/dist and openbot/artifacts-kit, and the runtime manifest records app_commit,
# app_dist_tree_sha256 and artifacts_kit_tree_sha256 (NativeAppBuild.tree_sha256 over each tree's
# files), which publish-native-part.rb checks against the release commit and the archive.
#
# A Windows runtime is signed with Authenticode in two builds of the same input, so the manifest
# (and the descriptor's pin over it) names the signed bytes (native-part-publish.yml):
#   1. --sign none --export-pe DIR --export-signed-pe DIR2: build it unsigned, and copy every PE
#      file that carries no Authenticode signature into DIR, and every one that already carries one
#      into DIR2, each at its path in the runtime. A job with no keys runs this.
#   2. The signing job (windows-signing) checks each file in DIR2 is validly signed, timestamped and
#      committed by its SHA-256 and signer (native-runtime-pe-publishers.json), then signs exactly the files in DIR and checks each the same way,
#      with the Windows Desktop's own publisher.
#   3. --sign authenticode --presigned DIR --expect-pe FILE: build again, and put each signed file
#      in place of its unsigned one before the manifest is written. FILE is stage 1's record of
#      every file it handed out (unsigned/PATH and signed/PATH to SHA-256): this build's PE files,
#      the ones the input carries signed included, must be exactly those bytes. The signed set must
#      be exactly the unsigned PE files, each signed (its Certificate Table is not empty), and each
#      the same program: with the signature, the padding before it and the checksum taken out, the
#      bytes are the unsigned file's. So a signed file can never bring other code. The chain itself
#      is checked by the signing job on Windows (Get-AuthenticodeSignature); this side checks the
#      structure.
# Every PE in the tree is either signed here or has its signature checked, so a helper added to the
# Windows input later is handled with the rest, unchanged here. A PE whose layout this script cannot
# read stops the build.
#
# Steps (spec section 7.1, steps 1-5):
#   1. Verify the input: the pinned manifest, then every file's SHA-256 and mode. On Apple
#      Silicon, every Mach-O must load on the native app's minimum macOS, and no file may come
#      from Homebrew.
#   2. Copy it with portable Ruby and drop the guest. The guest policy never enters the runtime.
#      Add the export's tools under export/ (stage-native-export-tools.rb made them for --target):
#      the browser and Python the server draws and checks PDF, PNG and Office files with, as
#      Regular's image has them. They pass the same Mac checks as the input. Then check the tree
#      has what every shipping runtime carries (native_runtime_shipping.rb): the Recorder's profile,
#      and the guest policy with its egress carrier. --test-build-without-shipping-markers builds
#      without them for a test, and its receipt says test_build, which publish-native-part.rb refuses.
#   3. Sign every Mach-O file (Apple Silicon), each with its own entitlements, and check it
#      (hardened runtime for Developer ID; see sign_mac_tree for ad hoc).
#      A Windows runtime is signed by the signing workflow: this script exports its PE files
#      unsigned (--export-pe), then puts the signed ones in place (--presigned), as above.
#   4. Write a new manifest over the signed bytes and check the tree against it.
#   5. Archive the tree as tar, then zstd level 19 with a 128 MiB window.
# Writes OUT/runtime/, OUT/runtime.tar.zst and OUT/receipt.json, all or nothing.
require "digest"
require "fileutils"
require "find"
require "json"
require "open3"
require "optparse"
require "tmpdir"
require_relative "native_app_build"
require_relative "native_mac_macho"
require_relative "native_runtime_inventory"
require_relative "native_runtime_shipping"

ENTITLEMENTS = File.join(__dir__, "native-runtime-entitlements")
MAC_TARGET = "aarch64-apple-darwin"
WINDOWS_TARGET = "x86_64-pc-windows-msvc"
GUEST_POLICY_MARKER = NativeRuntimeShipping::GUEST_POLICY
RECORDER_MARKER = NativeRuntimeShipping::RECORDER
RECORDER_PROFILE = NativeRuntimeShipping::RECORDER_PROFILE
ARCHIVE = "runtime.tar.zst"
# An optional label file, so builds of the same input (proof runtimes N and N+1) differ in their
# manifest digest.
LABEL_FILE = "openbot-runtime-label.txt"
LABEL = /\A[A-Za-z0-9._-]{1,64}\z/
# zstd's window for --long=27 (128 MiB) is the largest a default decoder accepts.
ZSTD_LEVEL = "-19"
ZSTD_WINDOW = "--long=27"
# The export's tools, under this folder of the runtime, described by its export-tools.json.
EXPORT = "export"
EXPORT_RECORD = "#{EXPORT}/export-tools.json"
# Playwright's headless shell is an upstream Chrome release built against the newest SDK: it
# weak-imports system APIs newer than the native minimum and calls them only where the running
# macOS has them. The weak-import check does not read it; the floor and Homebrew checks do.
EXPORT_WEAK_IMPORTS_UNREAD = %r{\A#{EXPORT}/ms-playwright/chromium_headless_shell-[0-9]+/}

def usage
    "Usage: ruby build-native-runtime.rb --input DIR --manifest-sha256 PIN " \
        "--target #{PROFILES.keys.join('|')} --export-tools DIR --app-dist DIR --artifacts-kit DIR --app-commit SHA " \
        "--sign adhoc|developer-id:IDENTITY|none|authenticode --out DIR [--label TEXT] " \
        "[--export-pe DIR [--export-signed-pe DIR]] [--presigned DIR --expect-pe FILE] [#{NativeRuntimeShipping::TEST_BUILD_FLAG}]"
end

# A PE image's layout, or nil when the bytes are not one: where its checksum and Certificate Table
# data directory (index 4) are, and what that table holds (file offset and size; 0 and 0 unsigned).
def pe_layout(bytes)
    return nil if bytes.bytesize < 0x40 || bytes.byteslice(0, 2) != "MZ"

    header = bytes.unpack1("V", offset: 0x3c)
    return nil if header + 24 > bytes.bytesize || bytes.byteslice(header, 4) != "PE\0\0".b

    optional = header + 24
    size = bytes.unpack1("v", offset: header + 20)
    magic = bytes.unpack1("v", offset: optional) if optional + 2 <= bytes.bytesize
    directories, count_at = case magic
    when 0x10b then [optional + 96, optional + 92]
    when 0x20b then [optional + 112, optional + 108]
    else return nil
    end
    entry = directories + 4 * 8
    return nil if entry + 8 > optional + size || entry + 8 > bytes.bytesize ||
        bytes.unpack1("V", offset: count_at) < 5

    offset, length = bytes.unpack("VV", offset: entry)
    { checksum: optional + 64, entry: entry, offset: offset, length: length }
end

# An MZ header that points at a PE signature: Windows loads it as a program, whatever its layout.
def pe_header?(bytes)
    return false if bytes.bytesize < 0x40 || bytes.byteslice(0, 2) != "MZ"

    header = bytes.unpack1("V", offset: 0x3c)
    header + 4 <= bytes.bytesize && bytes.byteslice(header, 4) == "PE\0\0".b
end

# A PE file, signed or not. One whose layout this script cannot read (too few data directories for a
# Certificate Table, an unknown optional header, a cut-off header) stops the build: it could be
# neither signed nor checked, and would ship unlisted.
def pe_file?(path)
    return false unless File.open(path, "rb") { |file| (head = file.read(0x40)) && head.bytesize == 0x40 && head.start_with?("MZ") }

    bytes = File.binread(path)
    return false unless pe_header?(bytes)

    abort "#{path} is a PE file with a layout this build cannot read, so it can be neither signed nor checked" unless
        pe_layout(bytes)
    true
end

def authenticode_signed?(layout)
    layout[:length].positive? && layout[:offset].positive?
end

# The program a PE holds, without its Authenticode signature: the Certificate Table and the padding
# signing put before it cut off, its data directory and the checksum zeroed. An unsigned file and
# the same file signed give the same bytes.
def pe_program(bytes)
    layout = pe_layout(bytes)
    program = bytes.b.dup
    if authenticode_signed?(layout)
        abort "A PE file's Certificate Table is not at its end" unless layout[:offset] + layout[:length] == program.bytesize
        program = program.byteslice(0, layout[:offset])
    end
    program[layout[:checksum], 4] = "\0\0\0\0".b
    program[layout[:entry], 8] = ("\0" * 8).b
    last = program.rindex(/[^\0]/n)
    last ? program.byteslice(0, last + 1) : "".b
end

# The tree's PE files that carry no Authenticode signature (signed: false), or that carry one
# (signed: true), by path in the runtime.
def pe_files(tree, signed:)
    Find.find(tree).filter_map do |path|
        next unless File.lstat(path).file? && pe_file?(path)

        path.delete_prefix("#{tree}/") if authenticode_signed?(pe_layout(File.binread(path))) == signed
    end.sort
end

def unsigned_pe_files(tree)
    pe_files(tree, signed: false)
end

def files_in(root)
    Find.find(root).filter_map do |path|
        info = File.lstat(path)
        abort "#{path} is neither a file nor a folder" unless info.file? || info.directory?
        path.delete_prefix("#{root}/") if info.file?
    end.sort
end

def run(*command, env: {})
    stdout, stderr, status = Open3.capture3(env, *command)
    abort "#{command.first} failed (#{status.exitstatus}): #{(stderr + stdout).strip}" unless status.success?
    stdout
end

MACH_O_THIN = [[0xcf, 0xfa, 0xed, 0xfe], [0xce, 0xfa, 0xed, 0xfe]].freeze
MACH_O_FAT = [[0xca, 0xfe, 0xba, 0xbe], [0xca, 0xfe, 0xba, 0xbf]].freeze

# A Mach-O file, thin or universal. A universal header names at most a few architectures, which
# tells it apart from a Java class file (same magic, then a version of 45 or more).
def mach_o?(path)
    head = File.binread(path, 8)
    return false unless head && head.bytesize == 8
    magic = head[0, 4].bytes
    MACH_O_THIN.include?(magic) || (MACH_O_FAT.include?(magic) && head[4, 4].unpack1("N").between?(1, 32))
end

# A `bun build --compile` program, and Bun itself, carry a __BUN segment and run JavaScriptCore.
def bun_program?(path)
    header = File.binread(path, 32)
    return false unless header.bytesize == 32 && header[0, 4].bytes == MACH_O_THIN.first
    commands = File.binread(path, header[20, 4].unpack1("V"), 32)
    commands.to_s.include?("__BUN\0")
end

def entitlements_for(relative, path)
    name = if File.basename(relative).start_with?("qemu-system-")
        "qemu"
    elsif EXPORT_WEAK_IMPORTS_UNREAD.match?(relative) && File.basename(relative) == "chrome-headless-shell"
        "chromium"
    elsif bun_program?(path)
        "bun"
    else
        "default"
    end
    File.join(ENTITLEMENTS, "#{name}.plist")
end

# A Developer ID build signs with the hardened runtime and a secure timestamp, as notarization
# requires. An ad hoc build leaves the hardened runtime off: its library validation admits only
# libraries with the program's Team ID, and an ad hoc signature has none, so QEMU and PostgreSQL
# could not load their own bundled libraries.
def sign_mac_tree(tree, identity)
    adhoc = identity == "-"
    options = adhoc ? ["--timestamp=none"] : ["--options", "runtime", "--timestamp"]
    signed = 0
    Dir.glob("**/*", File::FNM_DOTMATCH, base: tree).sort.each do |relative|
        path = File.join(tree, relative)
        next unless File.lstat(path).file? && mach_o?(path)

        mode = File.stat(path).mode & 0o777
        File.chmod(mode | 0o200, path)
        run("codesign", "--force", "--sign", identity, *options,
            "--entitlements", entitlements_for(relative, path), path)
        File.chmod(mode, path)
        run("codesign", "--verify", "--strict", path)
        signed += 1
    end
    signed
end

def tar_flags
    version, = Open3.capture3("tar", "--version")
    if version.include?("GNU tar")
        ["--owner=0", "--group=0", "--numeric-owner", "--no-xattrs", "--no-acls"]
    else
        ["--uid", "0", "--gid", "0", "--uname", "", "--gname", "",
            "--no-xattrs", "--no-acls", "--no-fflags", "--no-mac-metadata"]
    end
end

options = {}
parser = OptionParser.new do |opts|
    opts.banner = usage
    opts.on("--input DIR") { |value| options[:input] = value }
    opts.on("--manifest-sha256 PIN") { |value| options[:pin] = value }
    opts.on("--target TARGET") { |value| options[:target] = value }
    opts.on("--sign MODE") { |value| options[:sign] = value }
    opts.on("--out DIR") { |value| options[:out] = value }
    opts.on("--label TEXT") { |value| options[:label] = value }
    opts.on("--export-tools DIR") { |value| options[:export_tools] = value }
    opts.on("--app-dist DIR") { |value| options[:app_dist] = value }
    opts.on("--artifacts-kit DIR") { |value| options[:artifacts_kit] = value }
    opts.on("--app-commit SHA") { |value| options[:app_commit] = value }
    opts.on("--export-pe DIR") { |value| options[:export_pe] = value }
    opts.on("--presigned DIR") { |value| options[:presigned] = value }
    opts.on("--export-signed-pe DIR") { |value| options[:export_signed_pe] = value }
    opts.on("--expect-pe FILE") { |value| options[:expect_pe] = value }
    opts.on(NativeRuntimeShipping::TEST_BUILD_FLAG) { options[:test_build] = true }
end
begin
    parser.parse!(ARGV)
rescue OptionParser::ParseError => error
    abort "#{error.message}\n#{usage}"
end
missing = %i[input pin target export_tools app_dist artifacts_kit app_commit sign out].reject { |key| options[key] }
flag = { pin: "manifest-sha256", export_tools: "export-tools", app_dist: "app-dist", artifacts_kit: "artifacts-kit",
         app_commit: "app-commit" }
abort "Missing #{missing.map { |key| "--#{flag.fetch(key, key)}" }.join(', ')}\n#{usage}" unless missing.empty?
abort "Unexpected arguments: #{ARGV.join(' ')}\n#{usage}" unless ARGV.empty?
abort "--manifest-sha256 must be a lowercase SHA-256" unless SHA256.match?(options[:pin])
target = options[:target]
abort "Unsupported --target #{target}" unless PROFILES.key?(target)
label = options[:label]
abort "--label must be 1 to 64 letters, digits, dots, dashes or underscores" if label && !LABEL.match?(label)
app_commit = options[:app_commit]
abort "--app-commit must be the full 40-digit lowercase commit the app was built from" unless
    NativeAppBuild::COMMIT.match?(app_commit)
# Each tree built from app/ at --app-commit: its folder, its files and its digest. The kit leaves
# out its source maps and type declarations.
app_trees = { NativeAppBuild::APP => [:app_dist, nil], NativeAppBuild::KIT => [:artifacts_kit, NativeAppBuild::KIT_DROPPED] }
    .to_h do |tree, (key, skip)|
    folder = File.realpath(options[key])
    abort "--#{flag.fetch(key)} must be a directory: #{folder}" unless File.directory?(folder)
    files, problem = NativeAppBuild.files(folder, tree, skip: skip)
    abort "--#{flag.fetch(key)}: #{problem}" if problem
    [tree, { folder: folder, files: files, sha256: NativeAppBuild.tree_sha256(files) }]
end
app_fields = app_trees.to_h { |tree, built| [tree.field, built.fetch(:sha256)] }

sign = options[:sign]
authenticode = sign == "authenticode"
identity = case sign
when "adhoc" then "-"
when /\Adeveloper-id:(.+)\z/ then Regexp.last_match(1)
when "none", "authenticode" then nil
else abort "Unsupported --sign #{sign}\n#{usage}"
end
if target == MAC_TARGET && identity.nil?
    abort "An Apple Silicon runtime must be signed: use --sign adhoc or --sign developer-id:IDENTITY"
end
if target == WINDOWS_TARGET && identity
    abort "A Windows runtime is signed by the signing workflow (Authenticode); build it with --sign none, " \
        "then --sign authenticode --presigned"
end
abort "--presigned is only for --sign authenticode" if options[:presigned] && !authenticode
abort "--sign authenticode needs --presigned DIR: the files the signing job signed" if authenticode && !options[:presigned]
abort "--sign authenticode needs --expect-pe FILE: stage 1's record of the PE files it handed out" if
    authenticode && !options[:expect_pe]
abort "--expect-pe is only for --sign authenticode" if options[:expect_pe] && !authenticode
expected_pe = if options[:expect_pe]
    record = begin
        JSON.parse(File.read(options[:expect_pe]))
    rescue JSON::ParserError, SystemCallError => error
        abort "--expect-pe is not stage 1's record: #{error.message}"
    end
    abort "--expect-pe must map each handed-out PE file (unsigned/PATH or signed/PATH) to its SHA-256" unless
        record.is_a?(Hash) && !record.empty? &&
        record.all? { |name, hash| %r{\A(unsigned|signed)/.+\z}.match?(name) && /\A[0-9A-Fa-f]{64}\z/.match?(hash.to_s) }
    record.transform_values(&:downcase)
end
abort "--export-pe is only for --sign none" if options[:export_pe] && sign != "none"
abort "--export-pe is only for a Windows runtime" if options[:export_pe] && target != WINDOWS_TARGET
abort "--export-signed-pe goes with --export-pe" if options[:export_signed_pe] && !options[:export_pe]
presigned = File.realpath(options[:presigned]) if options[:presigned]
export_pe = File.expand_path(options[:export_pe]) if options[:export_pe]
export_signed_pe = File.expand_path(options[:export_signed_pe]) if options[:export_signed_pe]
[[export_pe, "--export-pe"], [export_signed_pe, "--export-signed-pe"]].each do |dir, name|
    if dir && File.exist?(dir) && !(File.directory?(dir) && Dir.empty?(dir))
        abort "#{name} must be an empty directory: #{dir}"
    end
end

source = File.realpath(options[:input])
output = File.expand_path(options[:out])
if File.exist?(output)
    abort "The output must be an empty directory: #{output}" unless File.directory?(output) && Dir.empty?(output)
end
if output == source || output.start_with?("#{source}/")
    abort "The output must be outside the input tree"
end

# 1. Verify the input.
input_manifest_bytes = read_pinned(File.join(source, MANIFEST), options[:pin], "bundled manifest")
manifest = verify_manifest(input_manifest_bytes)
abort "The bundled manifest is for #{manifest.fetch('target')}, which does not match --target #{target}" unless
    manifest.fetch("target") == target
input_records = manifest.fetch("files")
verify_inventory(source, input_records)
# Every Mach-O must load on the native app's minimum macOS: dyld refuses a binary built for a newer
# one, and the app would install a runtime it cannot start. rebuild-native-mac-input.rb makes an
# input that passes.
check_mac_floor(source, native_mac_minimum, "The input") if target == MAC_TARGET
# Nor may any call a system API newer than that minimum: it is a weak import, NULL there.
check_mac_weak_imports(source, native_mac_minimum, "The input") if target == MAC_TARGET
# Nothing in the runtime may be built by Homebrew or copied from it (the guest never ships here).
check_no_homebrew(source, "The input", skip: [MANIFEST, GUEST]) if target == MAC_TARGET

# The export's tools: one export/ folder of regular files, staged for this target.
tools = File.realpath(options[:export_tools])
abort "--export-tools must hold exactly an #{EXPORT}/ folder" unless
    Dir.children(tools).sort == [EXPORT] && File.lstat(File.join(tools, EXPORT)).directory?
export_files = []
Find.find(File.join(tools, EXPORT)) do |path|
    info = File.lstat(path)
    next if info.directory?

    relative = path.delete_prefix("#{tools}/")
    abort "The export tools hold something that is not a regular file: #{relative}" unless info.file?
    export_files << relative
end
abort "The export tools have no #{EXPORT_RECORD}" unless export_files.include?(EXPORT_RECORD)
export_record = JSON.parse(File.read(File.join(tools, EXPORT_RECORD)))
abort "The export tools are for #{export_record['target'].inspect}, not --target #{target}" unless
    export_record["target"] == target
export_programs = export_record.fetch("executables").map { |relative| File.join(EXPORT, relative) }
abort "The export tools have no #{(export_programs - export_files).first}" unless (export_programs - export_files).empty?
clash = export_files.find { |relative| input_records.key?(relative) }
abort "The input already holds #{clash}" if clash
if target == MAC_TARGET
    check_mac_floor(tools, native_mac_minimum, "The export tools")
    check_mac_weak_imports(tools, native_mac_minimum, "The export tools", skip: EXPORT_WEAK_IMPORTS_UNREAD)
    check_no_homebrew(tools, "The export tools")
end

# Group and others may read the runtime, never write it: Desktop refuses a writable resource.
File.umask(0o022)
FileUtils.mkdir_p(output)
Dir.mktmpdir(".build-native-runtime-", output) do |work|
    # 2. The thin tree: the input without the guest. Modes keep the owner's bits and lose
    # group and other write.
    tree = File.join(work, "runtime")
    FileUtils.cp_r(source, tree)
    FileUtils.rm_f(File.join(tree, GUEST))
    records = input_records.reject { |path, _record| path == GUEST }
    records.each_key do |relative|
        File.chmod(File.stat(File.join(source, relative)).mode & 0o755, File.join(tree, relative))
    end
    export_files.each do |relative|
        destination = File.join(tree, relative)
        FileUtils.mkdir_p(File.dirname(destination))
        FileUtils.cp(File.join(tools, relative), destination)
        executable = export_programs.include?(relative)
        File.chmod(executable ? 0o755 : 0o644, destination)
        records = records.merge(relative => {
            "sha256" => Digest::SHA256.file(destination).hexdigest, "executable" => executable,
        })
    end
    # The web app and the artifacts kit built from --app-commit, in place of any the input carries.
    app_trees.each do |app_tree, built|
        prefix = "#{app_tree.path}/"
        records.each_key { |relative| File.unlink(File.join(tree, relative)) if relative.start_with?(prefix) }
        records = records.reject { |relative, _record| relative.start_with?(prefix) }
        FileUtils.rm_rf(File.join(tree, app_tree.path))
        built.fetch(:files).each_key do |relative|
            destination = File.join(tree, app_tree.path, relative)
            FileUtils.mkdir_p(File.dirname(destination))
            FileUtils.cp(File.join(built.fetch(:folder), relative), destination)
            File.chmod(0o644, destination)
            records = records.merge("#{prefix}#{relative}" => {
                "sha256" => Digest::SHA256.file(destination).hexdigest, "executable" => false,
            })
        end
        abort "The #{app_tree.name} changed while it was copied" unless
            NativeAppBuild.tree_sha256(NativeAppBuild.from_records(records, app_tree)) == built.fetch(:sha256)
    end
    # The Recorder's profile, which Desktop launches the native Recorder by (`native_intelligence`):
    # a Mac input carries it already; a Windows one is given it here, so Windows has the Recorder.
    if target == WINDOWS_TARGET && !records.key?(RECORDER_MARKER)
        destination = File.join(tree, RECORDER_MARKER)
        FileUtils.mkdir_p(File.dirname(destination))
        File.binwrite(destination, RECORDER_PROFILE)
        File.chmod(0o644, destination)
        records = records.merge(RECORDER_MARKER => {
            "sha256" => Digest::SHA256.file(destination).hexdigest, "executable" => false,
        })
    end
    Dir.glob("**/", base: tree).each { |relative| File.chmod(0o755, File.join(tree, relative)) }
    File.chmod(0o755, tree)
    File.unlink(File.join(tree, MANIFEST))
    verify_inventory(tree, records)
    # What every shipping runtime carries, checked before anything is signed.
    read_tree = lambda do |relative|
        path = File.join(tree, relative)
        File.lstat(path).file? ? File.binread(path) : nil
    rescue Errno::ENOENT, Errno::ENOTDIR
        nil
    end
    missing_markers = NativeRuntimeShipping.problems(target, records, read_tree)
    if !missing_markers.empty? && !options[:test_build]
        abort "This runtime cannot ship: #{missing_markers.join('; ')}. Build the input with them " \
            "(rebuild-native-mac-input.rb keeps them), or pass #{NativeRuntimeShipping::TEST_BUILD_FLAG} " \
            "for a test build, which is never published"
    end

    # 3. Sign. The sizes and digests of signed files change here, so step 4 records them anew.
    signed = identity ? sign_mac_tree(tree, identity) : 0
    # A Windows runtime: hand out the unsigned PE files, or take them back signed.
    unsigned_pe = target == WINDOWS_TARGET ? unsigned_pe_files(tree) : []
    signed_pe = 0
    if export_pe
        exported = File.join(work, "export-pe")
        unsigned_pe.each do |relative|
            destination = File.join(exported, relative)
            FileUtils.mkdir_p(File.dirname(destination))
            FileUtils.cp(File.join(tree, relative), destination)
        end
        # The PE files that already carry a signature, as they are: the signing job checks each is
        # valid, timestamped and committed by its SHA-256 and signer. A certificate table alone proves nothing.
        if export_signed_pe
            pe_files(tree, signed: true).each do |relative|
                destination = File.join(work, "export-signed-pe", relative)
                FileUtils.mkdir_p(File.dirname(destination))
                FileUtils.cp(File.join(tree, relative), destination)
            end
        end
    end
    if presigned
        # This build's PE files, before the signed ones go in, are exactly the ones stage 1 handed
        # out and the signing job checked: the unsigned ones and the ones the input carries signed.
        # So a vendor-signed file that differs here from stage 1's was never checked, and stops it.
        built = unsigned_pe.to_h { |relative| ["unsigned/#{relative}", Digest::SHA256.file(File.join(tree, relative)).hexdigest] }
            .merge(pe_files(tree, signed: true).to_h { |relative|
                ["signed/#{relative}", Digest::SHA256.file(File.join(tree, relative)).hexdigest]
            })
        differ = (built.keys | expected_pe.keys).sort.reject { |name| built[name] == expected_pe[name] }
        abort "This build's PE files are not the ones stage 1 handed out: #{differ.inspect}" unless differ.empty?
        given = files_in(presigned)
        abort "The signed PE files are not exactly the runtime's unsigned ones: missing " \
            "#{(unsigned_pe - given).inspect}, extra #{(given - unsigned_pe).inspect}" unless given == unsigned_pe
        unsigned_pe.each do |relative|
            bytes = File.binread(File.join(presigned, relative))
            layout = pe_layout(bytes)
            abort "The signed #{relative} is not a PE file" unless layout
            abort "The signed #{relative} carries no Authenticode signature" unless authenticode_signed?(layout)
            abort "The signed #{relative} is not the runtime's own file signed" unless
                pe_program(bytes) == pe_program(File.binread(File.join(tree, relative)))
        end
        unsigned_pe.each do |relative|
            destination = File.join(tree, relative)
            mode = File.stat(destination).mode & 0o755
            FileUtils.cp(File.join(presigned, relative), destination)
            File.chmod(mode, destination)
        end
        signed_pe = unsigned_pe.size
        left = unsigned_pe_files(tree)
        abort "PE files are still unsigned: #{left.inspect}" unless left.empty?
    end

    if label
        abort "The input already holds #{LABEL_FILE}" if records.key?(LABEL_FILE)
        File.binwrite(File.join(tree, LABEL_FILE), "#{label}\n")
        File.chmod(0o644, File.join(tree, LABEL_FILE))
        records = records.merge(LABEL_FILE => { "executable" => false })
    end

    # 4. A manifest over the signed bytes, in the format the Desktop verifier reads.
    runtime_records = records.keys.sort.to_h do |relative|
        [relative, {
            "sha256" => Digest::SHA256.file(File.join(tree, relative)).hexdigest,
            "executable" => records.fetch(relative).fetch("executable"),
        }]
    end
    runtime_manifest = manifest.reject { |key, _value| NativeAppBuild::FIELDS.include?(key) || key == "files" }
        .merge("app_commit" => app_commit, **app_fields, "files" => runtime_records)
    runtime_manifest_bytes = JSON.pretty_generate(runtime_manifest) + "\n"
    runtime_manifest_sha256 = Digest::SHA256.hexdigest(runtime_manifest_bytes)
    File.binwrite(File.join(tree, MANIFEST), runtime_manifest_bytes)
    File.chmod(0o644, File.join(tree, MANIFEST))
    checked = JSON.parse(read_pinned(File.join(tree, MANIFEST), runtime_manifest_sha256, "runtime manifest"))
    abort "The runtime manifest does not name the app commit and trees" unless
        checked.keys.sort == (MANIFEST_KEYS + NativeAppBuild::FIELDS).sort &&
        checked["app_commit"] == app_commit && app_fields.all? { |field, sha256| checked[field] == sha256 }
    verify_inventory(tree, checked.fetch("files"))
    app_trees.each_key do |app_tree|
        files_built, problem = NativeAppBuild.files(File.join(tree, app_tree.path), app_tree)
        abort "The runtime's #{app_tree.name}: #{problem}" if problem
        abort "The runtime's #{app_tree.name} is not the one given" unless
            NativeAppBuild.tree_sha256(files_built) == checked.fetch(app_tree.field)
    end
    abort "The runtime manifest names a guest or a guest policy" if
        checked.fetch("files").key?(GUEST) || checked.fetch("files").key?(POLICY)

    # 5. Archive: the tree's entries at the archive root, without owners or extended attributes.
    tar = File.join(work, "runtime.tar")
    archive = File.join(work, ARCHIVE)
    entries = Dir.children(tree).sort
    run("tar", "-c", "-f", tar, *tar_flags, "-C", tree, *entries, env: { "COPYFILE_DISABLE" => "1" })
    run("zstd", "-q", ZSTD_LEVEL, ZSTD_WINDOW, "-T0", "-o", archive, tar)
    File.unlink(tar)

    firmware = PROFILES.fetch(target).fetch(:data).first
    marker = File.join(tree, GUEST_POLICY_MARKER)
    receipt = {
        "target" => target,
        "provider" => manifest.fetch("provider"),
        "intelligence_commit" => manifest.fetch("intelligence_commit"),
        "app_commit" => app_commit,
        **app_fields,
        "label" => label,
        "input_manifest_sha256" => options[:pin],
        "manifest_sha256" => runtime_manifest_sha256,
        "file_count" => runtime_records.size,
        "signing" => identity || authenticode ? sign.split(":").first : "none",
        "signed_mach_o" => signed,
        "signed_pe" => signed_pe,
        "format" => "tar.zst",
        "sha256" => Digest::SHA256.file(archive).hexdigest,
        "byte_length" => File.size(archive),
        "provides" => {
            "firmware" => runtime_records.fetch(firmware).fetch("sha256"),
            "boot_policy" => File.file?(marker) ? File.read(marker).strip : nil,
        },
    }
    receipt[NativeRuntimeShipping::TEST_BUILD_FIELD] = true if options[:test_build]
    receipt_bytes = JSON.pretty_generate(receipt) + "\n"
    File.binwrite(File.join(work, "receipt.json"), receipt_bytes)

    File.rename(tree, File.join(output, "runtime"))
    File.rename(archive, File.join(output, ARCHIVE))
    File.rename(File.join(work, "receipt.json"), File.join(output, "receipt.json"))
    if export_pe
        FileUtils.mkdir_p(File.join(work, "export-pe"))
        FileUtils.mkdir_p(File.dirname(export_pe))
        FileUtils.rm_rf(export_pe) if File.directory?(export_pe) && Dir.empty?(export_pe)
        FileUtils.mv(File.join(work, "export-pe"), export_pe)
    end
    if export_signed_pe
        FileUtils.mkdir_p(File.join(work, "export-signed-pe"))
        FileUtils.mkdir_p(File.dirname(export_signed_pe))
        FileUtils.rm_rf(export_signed_pe) if File.directory?(export_signed_pe) && Dir.empty?(export_signed_pe)
        FileUtils.mv(File.join(work, "export-signed-pe"), export_signed_pe)
    end
    puts receipt_bytes
end
