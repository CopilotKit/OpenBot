# run-with-public-log.rb with a build that prints progress and then fails in a compiler, as the native
# input builds do: the log has the progress, the stage spec and the command that failed, and nothing
# of what the compiler printed.
#
#   ruby desktop/scripts/run-with-public-log.test.rb   (needs ruby only)
require "open3"
require "rbconfig"

SCRIPT = File.join(__dir__, "run-with-public-log.rb")
SPEC = "ab" * 32
$failures = 0

def check(name, ok, detail = "")
    puts "#{ok ? 'PASS' : 'FAIL'} #{name}#{ok ? '' : " -- #{detail}"}"
    $failures += 1 unless ok
end

def log(program) = Open3.capture2e(RbConfig.ruby, SCRIPT, RbConfig.ruby, "-e", program)

output, status = log(%q(puts "[4:05:06 PM PST] programs built", "src/example-secret.ts", "  \"stage_spec_sha256\": \"#{'ab' * 32}\",";) +
    %q(abort "bun build --compile failed (1): example-secret.ts\nerror at src/example-secret.ts:3"))
check("a failed build fails", status.exitstatus == 1, status)
check("the log has the progress and the stage spec", output.include?("[4:05:06 PM PST] programs built\n") && output.include?(SPEC), output)
check("the log names the command that failed", output.include?("bun build --compile failed (1)\n"), output)
check("the log has nothing the compiler printed", !output.include?("example-secret"), output)
output, status = log(%q(puts "[4:05:06 PM PST] done"))
check("a build that passes passes", status.success? && output == "[4:05:06 PM PST] done\n", output)

abort "#{$failures} public log test(s) FAILED" unless $failures.zero?
puts "Public log tests passed"
