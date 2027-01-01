# Tests that the native builds verify what they download: the pip build tools and the Windows Bun.
#
# rebuild-native-mac-input.rb's meson, ninja, packaging and tomli, and the Windows runtime
# build-windows-native-helpers.rb compiles onto, are pinned to SHA-256s (native_build_pins.rb), and a
# file that does not match is refused.
#
# Uses the network (PyPI, the Bun release) and, on macOS, the Xcode Python. Usage:
#   ruby desktop/scripts/native-build-pins.test.rb
require "digest"
require "tmpdir"
require_relative "native_build_pins"

def assert(condition, message)
    raise message unless condition
end

# Runs `block` in a child process; returns [succeeded, stderr].
def outcome(&block)
    reader, writer = IO.pipe
    pid = fork do
        reader.close
        $stderr.reopen(writer)
        block.call
        exit!(0)
    end
    writer.close
    message = reader.read
    Process.wait(pid)
    [$?.success?, message]
end

# The scripts use the pins.
mac = File.read(File.join(__dir__, "rebuild-native-mac-input.rb"))
assert(mac.include?('require_relative "native_build_pins"') && mac.include?("NativeBuildPins.fresh_build_tools("),
    "rebuild-native-mac-input.rb installs its build tools without pinned hashes")
assert(!mac.match?(/"bin\/pip"\), "install"/), "rebuild-native-mac-input.rb still runs pip install by version only")
# An old environment can hold tools installed without a hash, which pip keeps when the version
# matches: the build tools always go into a new, empty one.
assert(mac.include?("NativeBuildPins.fresh_build_tools(") && !mac.include?('File.join(tools, "bin/pip")'),
    "rebuild-native-mac-input.rb installs its build tools into an environment it already had")
windows = File.read(File.join(__dir__, "build-windows-native-helpers.rb"))
assert(windows.include?('require_relative "native_build_pins"') && windows.include?("NativeBuildPins.windows_bun("),
    "build-windows-native-helpers.rb does not take the pinned Windows Bun")
assert(windows.include?('"--compile-executable-path=#{'), "build-windows-native-helpers.rb lets bun download its Windows runtime")
assert(windows.include?("NativeBuildPins::WINDOWS_BUN.fetch(:version)"),
    "build-windows-native-helpers.rb's Bun target is not the pinned version")
NativeBuildPins::BUILD_TOOL_WHEELS.each_value { |hash| assert(hash.match?(/\A[0-9a-f]{64}\z/), "Bad pin #{hash}") }

Dir.mktmpdir("native-build-pins-test-") do |work|
    # pip installs the pinned wheels into the Xcode Python's venv, as the Mac rebuild does. Mac only:
    # the ninja pin is the macOS universal2 wheel, which pip has no match for on another OS.
    if RUBY_PLATFORM.include?("darwin")
        tools = File.join(work, "tools")
        assert(system("/usr/bin/python3", "-m", "venv", tools), "Cannot make a venv")
        ok, message = outcome { NativeBuildPins.install_build_tools(tools) }
        assert(ok, "The pinned build tools did not install: #{message}")
        assert(system(File.join(tools, "bin/meson"), "--version", out: File::NULL), "meson did not install")
        # A wrong hash is refused.
        swapped = NativeBuildPins::BUILD_TOOL_WHEELS.merge("packaging==25.0" => "0" * 64)
        fresh = File.join(work, "fresh")
        assert(system("/usr/bin/python3", "-m", "venv", fresh), "Cannot make a venv")
        ok, message = outcome { NativeBuildPins.install_build_tools(fresh, wheels: swapped) }
        assert(!ok && message.include?("pinned build tools failed"),
            "pip took a wheel whose hash does not match: #{message}")
        # What an old environment held is gone after a fresh install.
        planted = File.join(tools, "lib", "planted-unpinned-tool")
        File.write(planted, "")
        ok, message = outcome { NativeBuildPins.fresh_build_tools(tools) }
        assert(ok && !File.exist?(planted), "An old build-tools environment was kept: #{message}")
        assert(system(File.join(tools, "bin/meson"), "--version", out: File::NULL), "meson did not install afresh")
    else
        puts "Skipped the pip install of the pinned build tools: it runs on macOS only, not on #{RUBY_PLATFORM}"
    end

    # The Windows Bun: the pinned release unpacks to an x64 PE image; a wrong hash is refused.
    # windows_bun unpacks the zip with tar, which reads zip as bsdtar (macOS, Windows), not as GNU
    # tar (Linux). Elsewhere the same download and hash checks run through fetch_pinned, unpacked.
    pin = NativeBuildPins::WINDOWS_BUN
    unpacks = RUBY_PLATFORM.match?(/darwin|mingw|mswin/)
    get = lambda do |directory|
        next NativeBuildPins.windows_bun(directory) if unpacks
        NativeBuildPins.fetch_pinned(pin.fetch(:url), pin.fetch(:sha256),
            File.join(directory, File.basename(pin.fetch(:url))))
    end
    bun = get.call(File.join(work, "bun"))
    if unpacks
        data = File.binread(bun, 4096)
        pe = data[0x3c, 4].unpack1("V")
        assert(data[0, 2] == "MZ" && data[pe, 4] == "PE\0\0" && data[pe + 4, 2].unpack1("v") == 0x8664,
            "The pinned Windows Bun is not an x64 PE image")
    else
        puts "Skipped unpacking the pinned Windows Bun: this OS's tar does not read zip (#{RUBY_PLATFORM})"
    end
    wrong = pin.merge(sha256: "f" * 64)
    ok, message = outcome { NativeBuildPins.windows_bun(File.join(work, "bun-wrong"), wrong) }
    assert(!ok && message.include?("not the pinned"), "A Bun that does not match its pin was used: #{message}")
    # A cached file that was changed afterwards is fetched again, then checked.
    zip = File.join(work, "bun", "bun-windows-x64.zip")
    File.binwrite(zip, "tampered")
    ok, message = outcome { get.call(File.join(work, "bun")) }
    assert(ok && Digest::SHA256.file(zip).hexdigest == pin.fetch(:sha256),
        "A tampered cached Bun was not replaced by the pinned one: #{message}")
end

puts "native-build-pins tests passed"
