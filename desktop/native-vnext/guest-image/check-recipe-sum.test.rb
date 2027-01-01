# The recipe check, through check-recipe-sum.rb itself: a guest's receipt passes only when its
# recipeSha256 is the sha256 of the recipe.json it is checked against, so the guest that is published
# was built from the recipe in the repository.
# Usage: ruby desktop/native-vnext/guest-image/check-recipe-sum.test.rb
require "digest"
require "json"
require "open3"
require "rbconfig"
require "tmpdir"

SCRIPT = File.join(__dir__, "check-recipe-sum.rb")
failures = 0

def check(receipt, recipe)
    Open3.capture2e(RbConfig.ruby, SCRIPT, receipt, recipe)
end

def expect(name, ok)
    puts "#{ok ? 'PASS' : 'FAIL'} #{name}"
    ok
end

Dir.mktmpdir("recipe-sum") do |dir|
    recipe = File.join(dir, "recipe.json")
    File.write(recipe, File.read(File.join(__dir__, "recipe.json")))
    receipt = File.join(dir, "guest-arm64.receipt.json")

    File.write(receipt, JSON.generate({ "recipeSha256" => Digest::SHA256.file(recipe).hexdigest }))
    output, status = check(receipt, recipe)
    failures += 1 unless expect("a receipt with the recipe's sha256 passes", status.success?)

    File.write(receipt, JSON.generate({ "recipeSha256" => "0" * 64 }))
    output, status = check(receipt, recipe)
    failures += 1 unless expect("a receipt with another recipe's sha256 is refused",
                                !status.success? && output.include?("0" * 64))

    File.write(receipt, JSON.generate({ "recipeSha256" => Digest::SHA256.file(recipe).hexdigest }))
    File.write(recipe, File.read(recipe) + " ")
    output, status = check(receipt, recipe)
    failures += 1 unless expect("a recipe changed by one byte after the build is refused", !status.success?)

    File.write(receipt, JSON.generate({}))
    output, status = check(receipt, recipe)
    failures += 1 unless expect("a receipt with no recipeSha256 is refused", !status.success?)
end

exit(failures.zero? ? 0 : 1)
