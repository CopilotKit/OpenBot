# Runs a native input build for native-input-build.yml, whose log is public:
#
#   ruby run-with-public-log.rb COMMAND ARGS...
#
# A compiler that fails prints the paths and lines of what it compiles. So the log gets only the
# build scripts' own progress lines ("[4:05:06 PM PST] ..."), the approved input's stage_spec_sha256,
# and which command failed, without its output. The exit status is the command's own.
require "open3"

PROGRESS = /\A\[\d{1,2}:\d\d:\d\d [AP]M [A-Z]+\] .*/
STAGE_SPEC = /\bstage_spec_sha256"?:? "?\h{64}\b/
FAILED = /\A.* failed \(\d*\)(?=:)/

abort "Usage: ruby run-with-public-log.rb COMMAND ARGS..." if ARGV.empty?
$stdout.sync = true
status = Open3.popen2e(*ARGV) do |input, output, process|
    input.close
    output.each_line do |line|
        line = line.scrub
        shown = line[PROGRESS] || line[STAGE_SPEC] || line[FAILED]
        puts shown if shown
    end
    process.value
end
unless status.success?
    puts "::error::The build failed (#{status.exitstatus || "signal #{status.termsig}"}). Its full output is not shown, because this log is public"
    exit(status.exitstatus || 1)
end
