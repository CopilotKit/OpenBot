# Tests that a guest image's folder-share agent is checked against the lowest version Desktop
# accepts (LOWEST_AGENT_VERSION in desktop/src-tauri/src/native_host_access.rs), through the real
# check build-image.rb and check-image.rb run, on the real agent and on an older copy of it.
#
#   ruby desktop/native-vnext/guest-image/share-agent-version.test.rb   (needs python3)
require "fileutils"
require "tmpdir"
require_relative "share_agent_version"

$failures = 0

def check(name, ok, detail = "")
    puts "#{ok ? 'PASS' : 'FAIL'} #{name}#{ok ? '' : " -- #{detail}"}"
    $failures += 1 unless ok
end

AGENT = File.expand_path("../qemu-guest/host-share-agent.py", __dir__)

lowest = desktop_lowest_share_agent_version
check("Desktop's lowest share agent version is read from native_host_access.rs", lowest == 3, lowest.inspect)
problem = share_agent_version_problem(AGENT)
check("the agent this repository builds into the guest passes", problem.nil?, problem.to_s)

Dir.mktmpdir("share-agent-version-") do |dir|
    older = File.join(dir, "host-share-agent.py")
    File.write(older, File.read(AGENT).sub(/^VERSION = "\d+"$/, 'VERSION = "2"'))
    problem = share_agent_version_problem(older)
    check("an agent older than Desktop's lowest version is refused",
          problem.to_s.include?("version 2") && problem.to_s.include?("LOWEST_AGENT_VERSION 3"), problem.inspect)

    unversioned = File.join(dir, "unversioned.py")
    File.write(unversioned, "print('hello')\n")
    problem = share_agent_version_problem(unversioned)
    check("an agent that names no version is refused", problem.to_s.include?("no VERSION"), problem.inspect)
end

abort "#{$failures} share agent version test(s) FAILED" unless $failures.zero?
puts "share agent version tests passed"
