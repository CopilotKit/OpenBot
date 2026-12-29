#!/usr/bin/env ruby
# Fail unless a guest's build receipt was built from this recipe: its recipeSha256 is the sha256 of
# recipe.json (beside this file, or RECIPE). The publishing steps run this, so the guest that is
# published is built from the recipe in the commit that publishes it.
#
# usage: ruby check-recipe-sum.rb RECEIPT.json [RECIPE.json]
require "digest"
require "json"

receipt_file = ARGV[0] or abort "usage: check-recipe-sum.rb RECEIPT.json [RECIPE.json]"
recipe_file = ARGV[1] || File.join(__dir__, "recipe.json")
recorded = JSON.parse(File.read(receipt_file))["recipeSha256"]
actual = Digest::SHA256.file(recipe_file).hexdigest
abort "#{receipt_file} records no recipeSha256" unless recorded.is_a?(String) && recorded.match?(/\A\h{64}\z/)
abort "The guest was built from recipe #{recorded}, this recipe.json is #{actual}" unless recorded == actual
puts "The guest was built from this recipe.json (#{actual})"
