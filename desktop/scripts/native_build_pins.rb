# Build inputs the native builds download, each pinned to a SHA-256 and verified before use.
#
#   BUILD_TOOL_WHEELS  meson, ninja, packaging and tomli for rebuild-native-mac-input.rb's private
#                      venv (the Xcode Python 3.9 on Apple Silicon). pip installs them with
#                      --require-hashes, wheels only and no dependencies, so a changed or swapped
#                      file on the index fails the install.
#   WINDOWS_BUN        the official Bun release for Windows x64 that build-windows-native-helpers.rb
#                      compiles its helpers onto (bun build --compile-executable-path), in place of
#                      the runtime `bun build --target=bun-windows-x64-*` would download unchecked.
# The hashes are the ones PyPI and the Bun release (SHASUMS256.txt) publish.
require "digest"
require "fileutils"
require "net/http"
require "open3"
require "uri"
require "yaml"

module NativeBuildPins
    BUILD_TOOL_WHEELS = {
        "meson==1.10.1" => "fe43d1cc2e6de146fbea78f3a062194bcc0e779efc8a0f0d7c35544dfb86731f",
        # ninja-1.13.0-py3-none-macosx_10_9_universal2.whl
        "ninja==1.13.0" => "fa2a8bfc62e31b08f83127d1613d10821775a0eb334197154c4d6067b7068ff1",
        "packaging==25.0" => "29572ef2b1f17581046b3a2227d5c611fb25ec70ca1ba8554b24b0e69331a484",
        # QEMU's configure also needs tomli on the Xcode Python (3.9). The pure-Python wheel.
        "tomli==2.2.1" => "cb55c73c5f4408779d0cf3eef9f762b9c9f147a77de7b258bef0a5628adc85cc",
    }.freeze

    WINDOWS_BUN = {
        version: "1.4.4",
        url: "https://github.com/oven-sh/bun/releases/download/bun-v1.4.4/bun-windows-x64.zip",
        sha256: "cd2c0fccc78f3ede1f50ca827a15f063eda13d4d150a3d0674f4f6e323d864a5",
        member: "bun-windows-x64/bun.exe",
    }.freeze

    module_function

    # The requirements file pip installs from: every line pinned to its version and hash.
    def build_tool_requirements(wheels = BUILD_TOOL_WHEELS)
        wheels.map { |pin, sha256| "#{pin} --hash=sha256:#{sha256}\n" }.join
    end

    # Installs the build tools into the venv at `tools`. Aborts if pip refuses a hash.
    def install_build_tools(tools, log: nil, wheels: BUILD_TOOL_WHEELS)
        requirements = File.join(tools, "requirements.txt")
        File.write(requirements, build_tool_requirements(wheels))
        output, status = Open3.capture2e(File.join(tools, "bin/pip"), "install", "--quiet", "--require-hashes",
            "--only-binary=:all:", "--no-deps", "-r", requirements)
        File.binwrite(log, output, mode: "ab") if log
        abort "pip install of the pinned build tools failed (#{status.exitstatus}): #{output.lines.last(30).join}" unless
            status.success?
    end

    # Installs the build tools into a new venv at `tools`, removing whatever was there: an old one
    # can hold tools installed without a hash, which pip keeps when their version matches.
    def fresh_build_tools(tools, log: nil, wheels: BUILD_TOOL_WHEELS)
        FileUtils.rm_rf(tools)
        abort "Cannot make the build-tools venv at #{tools}" unless system("/usr/bin/python3", "-m", "venv", tools)
        install_build_tools(tools, log: log, wheels: wheels)
    end

    # Downloads `url` to `path` (following GitHub's redirects) unless it is there with `sha256`, and
    # returns `path` once its SHA-256 is `sha256`. Aborts otherwise.
    def fetch_pinned(url, sha256, path)
        unless File.file?(path) && Digest::SHA256.file(path).hexdigest == sha256
            FileUtils.mkdir_p(File.dirname(path))
            download(URI(url), "#{path}.part")
            File.rename("#{path}.part", path)
        end
        actual = Digest::SHA256.file(path).hexdigest
        abort "#{File.basename(path)} has SHA-256 #{actual}, not the pinned #{sha256}" unless actual == sha256
        path
    end

    # Downloads an npm package to `path`, and refuses it unless it has the lockfile's `integrity` (sha512).
    def fetch_locked(url, integrity, path)
        FileUtils.mkdir_p(File.dirname(path))
        download(URI(url), path)
        actual = "sha512-#{Digest::SHA512.file(path).base64digest}"
        abort "#{File.basename(path)} is #{actual}, not the locked #{integrity}" unless actual == integrity
    end

    # Puts the npm package `name` into `checkout`/node_modules, at the version the checkout's own
    # pnpm-lock.yaml gives its root package, verified against the integrity there. No package manager
    # runs, so no package's install script does. A checkout that has the package keeps it.
    def locked_npm_package(checkout, name, directory, registry: "https://registry.npmjs.org")
        destination = File.join(checkout, "node_modules", name)
        return destination if File.exist?(destination)

        lock = YAML.safe_load_file(File.join(checkout, "pnpm-lock.yaml"))
        version = lock.dig("importers", ".", "dependencies", name, "version").to_s
        integrity = lock.dig("packages", "#{name}@#{version}", "resolution", "integrity").to_s
        abort "pnpm-lock.yaml pins no #{name} with a sha512" unless
            version.match?(/\A\d+\.\d+\.\d+\z/) && integrity.start_with?("sha512-")

        archive = File.join(directory, "#{name}-#{version}.tgz")
        fetch_locked("#{registry}/#{name}/-/#{name}-#{version}.tgz", integrity, archive)
        FileUtils.mkdir_p(destination)
        output, status = Open3.capture2e("tar", "-xzf", archive, "-C", destination, "--strip-components", "1")
        abort "Unpacking #{File.basename(archive)} failed: #{output}" unless status.success?
        destination
    end

    # The pinned Windows Bun, downloaded into `directory` and verified, unpacked. Returns bun.exe.
    def windows_bun(directory, pin = WINDOWS_BUN)
        zip = fetch_pinned(pin.fetch(:url), pin.fetch(:sha256), File.join(directory, File.basename(pin.fetch(:url))))
        unpacked = File.join(directory, "bun-windows-#{pin.fetch(:version)}")
        FileUtils.rm_rf(unpacked)
        FileUtils.mkdir_p(unpacked)
        # tar is bsdtar on Windows 10 and later and on macOS; it reads zip.
        output, status = Open3.capture2e("tar", "-xf", zip, "-C", unpacked, pin.fetch(:member))
        abort "Unpacking #{File.basename(zip)} failed: #{output}" unless status.success?
        bun = File.join(unpacked, pin.fetch(:member))
        abort "#{File.basename(zip)} has no #{pin.fetch(:member)}" unless File.file?(bun)
        bun
    end

    def download(uri, path, redirects = 5)
        Net::HTTP.start(uri.host, uri.port, use_ssl: uri.scheme == "https") do |http|
            http.request(Net::HTTP::Get.new(uri)) do |response|
                case response
                when Net::HTTPRedirection
                    abort "Too many redirects for #{uri}" if redirects.zero?
                    return download(URI.join(uri, response["location"]), path, redirects - 1)
                when Net::HTTPSuccess
                    File.open(path, "wb") { |file| response.read_body { |chunk| file.write(chunk) } }
                else
                    abort "Downloading #{uri} failed: HTTP #{response.code}"
                end
            end
        end
    end
end
