# Refuses a Mac app bundle or runtime tree that ships a file built by Homebrew or copied from it.
#
#   ruby check-no-homebrew.rb DIR
#
# Homebrew may build things (its compilers, meson, ninja and the like), as for the Regular app;
# nothing it built may ship. See homebrew_provenance in native_mac_macho.rb for what counts.
require_relative "native_mac_macho"

abort "Usage: ruby check-no-homebrew.rb DIR" unless ARGV.size == 1 && File.directory?(ARGV[0])

tree = File.realpath(ARGV[0])
check_no_homebrew(tree, tree)
puts "No file under #{tree} comes from Homebrew."
