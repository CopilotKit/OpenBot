# Stages the tools the OpenBot server's artifact export needs, for one host target, so
# build-native-runtime.rb can add them to the runtime part under export/. Regular's image installs
# the same tools; native downloads them with the runtime:
#
#   export/playwright-core/              playwright-core PLAYWRIGHT_VERSION, the version Regular pins
#   export/openbot-export-playwright.mjs desktop/native-vnext/export-playwright.mjs: playwright-core,
#                                        launching the headless shell below (OPENBOT_EXPORT_PLAYWRIGHT)
#   export/ms-playwright/                Playwright's own Chromium headless shell for that version
#                                        (PLAYWRIGHT_BROWSERS_PATH)
#   export/python/                       a relocatable CPython (python-build-standalone) with the
#                                        export's libraries at Regular's pinned versions and hashes
#                                        (native-export-requirements.txt)
#   export/export-tools.json             where each part came from, and its SHA-256
#
#   ruby stage-native-export-tools.rb --target aarch64-apple-darwin|x86_64-pc-windows-msvc \
#       --cache DIR --out DIR [--pip-python PATH]
#
# Everything is a prebuilt upstream release, pinned by SHA-256; nothing is built from source. pip
# installs wheels only (--only-binary, --require-hashes) for the target's platform, so the result does
# not depend on the Python that runs pip: the staged CPython itself when it runs here, else
# --pip-python, a CPython 3.12 with its own pip (an old pip, such as macOS's /usr/bin/python3's,
# checks a wheel's Requires-Python against itself and refuses), else this machine's own pinned
# CPython from the same release (the Windows tools staged on a Mac runner). The tree holds regular files only (the runtime manifest lists files, not links).
# Writes OUT/export/, all or nothing. CACHE keeps the downloads between runs.
require "digest"
require "fileutils"
require "find"
require "json"
require "open3"
require "optparse"
require "rbconfig"
require "tmpdir"

MAC_TARGET = "aarch64-apple-darwin"
WINDOWS_TARGET = "x86_64-pc-windows-msvc"
PLAYWRIGHT_VERSION = "1.66.0"
# The headless shell playwright-core PLAYWRIGHT_VERSION asks for (its browsers.json).
SHELL_REVISION = "1259"
SHELL_VERSION = "160.0.8195.19"
PYTHON_VERSION = "3.12.16"
PYTHON_RELEASE = "20261215"
PLAYWRIGHT_CORE = {
    url: "https://registry.npmjs.org/playwright-core/-/playwright-core-#{PLAYWRIGHT_VERSION}.tgz",
    sha256: "48c71e982a7bfa578df2dd534f26aab915d19e85ea7aa931ea550da25ef30890",
}.freeze
PYTHON_BASE = "https://github.com/astral-sh/python-build-standalone/releases/download/#{PYTHON_RELEASE}"
SHELL_BASE = "https://cdn.playwright.dev/builds/cft/#{SHELL_VERSION}"
TARGETS = {
    MAC_TARGET => {
        shell: {
            url: "#{SHELL_BASE}/mac-arm64/chrome-headless-shell-mac-arm64.zip",
            sha256: "b3d3f679305164de15141ae6d47ee77684aeaf27df18385e0e511601e38ca3da",
        },
        shell_dir: "chrome-headless-shell-mac-arm64",
        shell_program: "chrome-headless-shell",
        python: {
            url: "#{PYTHON_BASE}/cpython-#{PYTHON_VERSION}%2B#{PYTHON_RELEASE}-aarch64-apple-darwin-install_only_stripped.tar.gz",
            sha256: "608715a9847420a9928bdf8d2fb8138b85fdd688880a5f957c25513160597255",
        },
        # The interpreter, under the name the server looks for (python3); the archive's own
        # python3 is a link to python3.12.
        python_program: "bin/python3",
        python_source: "bin/python3.12",
        site_packages: "lib/python3.12/site-packages",
        # pip lists the older macOS wheel tags this one accepts on its own.
        pip_platforms: %w[macosx_15_0_arm64],
        host: ->(platform) { platform.include?("arm64-darwin") },
    },
    WINDOWS_TARGET => {
        shell: {
            url: "#{SHELL_BASE}/win64/chrome-headless-shell-win64.zip",
            sha256: "4dec27f774b4f0dd935c81fcddd480ec8bba5f80acc3d57331164966d7dd9e25",
        },
        shell_dir: "chrome-headless-shell-win64",
        shell_program: "chrome-headless-shell.exe",
        python: {
            url: "#{PYTHON_BASE}/cpython-#{PYTHON_VERSION}%2B#{PYTHON_RELEASE}-x86_64-pc-windows-msvc-install_only_stripped.tar.gz",
            sha256: "51ce1061f62891598a63d3adefd55d4e6381ac82f2d2dbc7fe352511789831da",
        },
        python_program: "python.exe",
        python_source: "python.exe",
        site_packages: "Lib/site-packages",
        pip_platforms: %w[win_amd64],
        host: ->(platform) { platform.match?(/x64-(mingw|mswin)/) },
    },
}.freeze
# What the export never runs, left out of the CPython: Tk and its GUI tools, the test suite, the
# embedding and build files, pip's installer, and the other entry points.
PYTHON_LEFT_OUT = [
    %r{\Abin/(?!python3\.12\z)}, %r{\A(include|share|libs|tcl|Scripts)/}, %r{\Alib/(?!python3\.12/|libpython)},
    %r{\Alib/libpython}, %r{(\A|/)(idlelib|tkinter|turtledemo|ensurepip|test|lib2to3)/},
    %r{(\A|/)config-3\.12-darwin/}, %r{(\A|/)_tkinter[^/]*\z}, %r{\ADLLs/(tcl|tk)[^/]*\.dll\z},
    %r{\Apythonw\.exe\z}, %r{(\A|/)site-packages/(pip|pip-[^/]*\.dist-info)/},
].freeze
REQUIREMENTS = File.join(__dir__, "native-export-requirements.txt")
SHIM = File.join(__dir__, "..", "native-vnext", "export-playwright.mjs")
# The modules the export imports, and the distribution each comes from.
IMPORTS = { "xlsxwriter" => "xlsxwriter", "docx" => "python-docx", "pptx" => "python-pptx",
    "openpyxl" => "openpyxl", "lxml" => "lxml", "PIL" => "pillow" }.freeze

def usage
    "Usage: ruby stage-native-export-tools.rb --target #{TARGETS.keys.join('|')} --cache DIR --out DIR [--pip-python PATH]"
end

def run(*command, env: {}, chdir: nil)
    options = { unsetenv_others: false }
    options[:chdir] = chdir if chdir
    output, status = Open3.capture2e(env, *command, **options)
    abort "#{File.basename(command.first.to_s)} failed (#{status.exitstatus}): #{output.lines.last(30).join}" unless status.success?
    output
end

def fetch(cache, source)
    path = File.join(cache, "downloads", File.basename(source.fetch(:url)).gsub("%2B", "+"))
    unless File.file?(path) && Digest::SHA256.file(path).hexdigest == source.fetch(:sha256)
        FileUtils.mkdir_p(File.dirname(path))
        run("curl", "-fsSL", "--retry", "3", "--proto", "=https", "-o", "#{path}.part", source.fetch(:url))
        File.rename("#{path}.part", path)
    end
    abort "#{File.basename(path)} does not match its pinned SHA-256" unless
        Digest::SHA256.file(path).hexdigest == source.fetch(:sha256)
    path
end

# bsdtar reads tar.gz and zip alike (macOS and Windows both ship it).
def unpack(archive, into)
    FileUtils.mkdir_p(into)
    run("tar", "-xf", archive, "-C", into)
    into
end

# Every entry under `root`: refuses anything that is not a regular file or a folder.
def regular_files(root, allow_links: false)
    found = []
    Find.find(root) do |path|
        next if path == root
        info = File.lstat(path)
        next if info.directory?
        if info.symlink?
            abort "Unexpected link in #{root}: #{path.delete_prefix("#{root}/")}" unless allow_links
            next
        end
        abort "Unexpected #{info.ftype}: #{path}" unless info.file?
        found << path.delete_prefix("#{root}/")
    end
    found.sort
end

def place(source, destination, mode)
    FileUtils.mkdir_p(File.dirname(destination))
    FileUtils.cp(source, destination)
    File.chmod(mode, destination)
end

options = {}
parser = OptionParser.new do |opts|
    opts.banner = usage
    opts.on("--target TARGET") { |value| options[:target] = value }
    opts.on("--cache DIR") { |value| options[:cache] = value }
    opts.on("--out DIR") { |value| options[:out] = value }
    opts.on("--pip-python PATH") { |value| options[:pip_python] = value }
end
begin
    parser.parse!(ARGV)
rescue OptionParser::ParseError => error
    abort "#{error.message}\n#{usage}"
end
missing = %i[target cache out].reject { |key| options[key] }
abort "Missing #{missing.map { |key| "--#{key}" }.join(', ')}\n#{usage}" unless missing.empty?
abort "Unexpected arguments: #{ARGV.join(' ')}\n#{usage}" unless ARGV.empty?
profile = TARGETS.fetch(options[:target]) { abort "Unsupported --target #{options[:target]}\n#{usage}" }
output = File.expand_path(options[:out])
abort "The output must be an empty directory: #{output}" if File.exist?(output) && !(File.directory?(output) && Dir.empty?(output))
cache = File.expand_path(options[:cache])
FileUtils.mkdir_p(cache)
runs_here = profile.fetch(:host).call(RUBY_PLATFORM)
# Staging for another platform (the Windows tools on a Mac runner): pip runs from this machine's own
# pinned CPython 3.12, the same release and SHA-256 its own export tools use, unless --pip-python
# names one.
host_profile = TARGETS.values.find { |candidate| candidate.fetch(:host).call(RUBY_PLATFORM) }
abort "The #{options[:target]} CPython cannot run on this machine, nor does a pinned one for it: give --pip-python, " \
    "a CPython 3.12 with pip" unless runs_here || options[:pip_python] || host_profile

File.umask(0o022)
FileUtils.mkdir_p(output)
Dir.mktmpdir(".stage-native-export-tools-", output) do |work|
    export = File.join(work, "export")
    executable = []

    # 1. playwright-core, and the headless shell its browsers.json names.
    package = File.join(unpack(fetch(cache, PLAYWRIGHT_CORE), File.join(work, "playwright-core")), "package")
    manifest = JSON.parse(File.read(File.join(package, "package.json")))
    abort "playwright-core is #{manifest['version']}, not #{PLAYWRIGHT_VERSION}" unless manifest["version"] == PLAYWRIGHT_VERSION
    shell_entry = JSON.parse(File.read(File.join(package, "browsers.json"))).fetch("browsers")
        .find { |browser| browser["name"] == "chromium-headless-shell" }
    abort "playwright-core #{PLAYWRIGHT_VERSION} asks for headless shell #{shell_entry.inspect}, not #{SHELL_REVISION} (#{SHELL_VERSION})" unless
        shell_entry && shell_entry["revision"] == SHELL_REVISION && shell_entry["browserVersion"] == SHELL_VERSION
    regular_files(package).each do |relative|
        place(File.join(package, relative), File.join(export, "playwright-core", relative), 0o644)
    end
    place(SHIM, File.join(export, "openbot-export-playwright.mjs"), 0o644)

    shell = unpack(fetch(cache, profile.fetch(:shell)), File.join(work, "shell"))
    shell_root = File.join(export, "ms-playwright", "chromium_headless_shell-#{SHELL_REVISION}")
    files = regular_files(shell)
    abort "The headless shell archive holds more than #{profile.fetch(:shell_dir)}/" unless
        files.all? { |relative| relative.start_with?("#{profile.fetch(:shell_dir)}/") }
    program = File.join(profile.fetch(:shell_dir), profile.fetch(:shell_program))
    abort "The headless shell archive has no #{program}" unless files.include?(program)
    files.each do |relative|
        mode = relative == program ? 0o755 : 0o644
        place(File.join(shell, relative), File.join(shell_root, relative), mode)
    end
    executable << File.join("ms-playwright", "chromium_headless_shell-#{SHELL_REVISION}", program)

    # 2. CPython, without what the export never runs, under export/python.
    unpacked = File.join(unpack(fetch(cache, profile.fetch(:python)), File.join(work, "cpython")), "python")
    python = File.join(export, "python")
    regular_files(unpacked, allow_links: true).each do |relative|
        next if PYTHON_LEFT_OUT.any? { |pattern| pattern.match?(relative) } && relative != profile.fetch(:python_source)
        if relative == profile.fetch(:python_source)
            place(File.join(unpacked, relative), File.join(python, profile.fetch(:python_program)), 0o755)
        else
            place(File.join(unpacked, relative), File.join(python, relative), 0o644)
        end
    end
    executable << File.join("python", profile.fetch(:python_program))

    # 3. The export's libraries, as wheels for the target, each checked against Regular's hashes.
    pip_python = if runs_here
        File.join(unpacked, profile.fetch(:python_source))
    elsif options[:pip_python]
        options[:pip_python]
    else
        host_python = unpack(fetch(cache, host_profile.fetch(:python)), File.join(work, "host-cpython"))
        File.join(host_python, "python", host_profile.fetch(:python_source))
    end
    site = File.join(python, profile.fetch(:site_packages))
    FileUtils.mkdir_p(site)
    platforms = profile.fetch(:pip_platforms).flat_map { |platform| ["--platform", platform] }
    run(pip_python, "-m", "pip", "install", "--disable-pip-version-check", "--no-input", "--no-cache-dir",
        "--isolated", "--no-deps", "--require-hashes", "--only-binary=:all:", "--no-compile",
        *platforms, "--implementation", "cp", "--python-version", "3.12", "--abi", "cp312",
        "--target", site, "-r", REQUIREMENTS,
        env: { "PIP_CONFIG_FILE" => File::NULL, "PYTHONNOUSERSITE" => "1" })
    pins = File.readlines(REQUIREMENTS, encoding: Encoding::UTF_8).filter_map { |line| line[/\A([a-z0-9][a-z0-9._-]*==[^ ]+)/i, 1] }
        .to_h { |pin| name, version = pin.split("=="); [name.downcase.tr("_.", "--"), version] }
    installed = Dir.glob("*.dist-info/METADATA", base: site).to_h do |metadata|
        # UTF-8 whatever the locale: a wheel's METADATA is UTF-8, and a run without a UTF-8
        # locale would read it as US-ASCII and fail on its first other character.
        text = File.read(File.join(site, metadata), encoding: Encoding::UTF_8)
        [text[/^Name: (.+)$/, 1].strip.downcase.tr("_.", "--"), text[/^Version: (.+)$/, 1].strip]
    end
    abort "pip installed #{installed.inspect}, not Regular's #{pins.inspect}" unless installed == pins
    regular_files(site)
    FileUtils.rm_rf(File.join(site, "bin")) # wheel scripts: nothing the export runs
    if runs_here
        imports = IMPORTS.keys.map { |name| "import #{name}" }.join("; ")
        run(File.join(python, profile.fetch(:python_program)), "-I", "-B", "-c", "#{imports}; print('ok')",
            env: { "PYTHONIOENCODING" => "utf-8" })
        run(File.join(shell_root, program), "--version")
    end

    # 4. Where each part came from.
    record = {
        "target" => options[:target],
        "built_by" => "desktop/scripts/stage-native-export-tools.rb",
        "playwright_core" => { "version" => PLAYWRIGHT_VERSION }.merge(PLAYWRIGHT_CORE.transform_keys(&:to_s)),
        "headless_shell" => { "revision" => SHELL_REVISION, "version" => SHELL_VERSION }
            .merge(profile.fetch(:shell).transform_keys(&:to_s)),
        "python" => { "version" => PYTHON_VERSION, "release" => PYTHON_RELEASE }
            .merge(profile.fetch(:python).transform_keys(&:to_s)),
        "python_packages" => pins,
        "requirements_sha256" => Digest::SHA256.file(REQUIREMENTS).hexdigest,
        "executables" => executable.sort,
    }
    File.write(File.join(export, "export-tools.json"), JSON.pretty_generate(record) + "\n")
    File.chmod(0o644, File.join(export, "export-tools.json"))
    regular_files(export)
    Dir.glob("**/", base: export).each { |relative| File.chmod(0o755, File.join(export, relative)) }
    File.chmod(0o755, export)
    File.rename(export, File.join(output, "export"))
    puts JSON.pretty_generate(record.merge("files" => regular_files(File.join(output, "export")).size))
end
