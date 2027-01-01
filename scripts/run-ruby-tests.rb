# Runs every committed Ruby test (*.test.rb), one after another, and fails when any of them fails.
# They are the release scripts' own tests (the native parts gate, the publishers, the runtime
# builder), and CI runs them here (ci.yml, "format, lint, types").
#
#   ruby scripts/run-ruby-tests.rb
#
# Each test is a script that exits 0 when it passes; they need ruby, tar, zstd, qemu-img and the
# webrick gem.
require "open3"
require "rbconfig"

root = File.expand_path("..", __dir__)
files, status = Open3.capture2("git", "-C", root, "ls-files", "-z", "--", "*.test.rb")
abort "git ls-files failed" unless status.success?
tests = files.split("\0").reject(&:empty?).sort
abort "No Ruby test is committed" if tests.empty?

failed = tests.reject do |test|
    puts "::group::#{test}"
    passed = system(RbConfig.ruby, test, chdir: root)
    puts "::endgroup::"
    puts passed ? "ok   #{test}" : "FAIL #{test}"
    passed
end
puts "#{tests.size - failed.size} of #{tests.size} Ruby test files passed"
abort "Failed: #{failed.join(', ')}" unless failed.empty?
