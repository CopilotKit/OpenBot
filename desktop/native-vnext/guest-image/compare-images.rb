#!/usr/bin/env ruby
# Compare two guest images read-only: what keeps the Computer inside its limits (the OpenBot layers,
# the in-guest seal, the enabled units, the stock Computer) and what the base carries (packages,
# enabled services, accounts). Prints each difference; nothing boots.
#
# usage: sudo ruby compare-images.rb OLD.qcow2 NEW.qcow2
require "digest"
require "find"
require "json"
require "open3"
require "tmpdir"

abort "usage: compare-images.rb OLD.qcow2 NEW.qcow2" unless ARGV.size == 2
abort "Run as root." unless Process.euid.zero?
$stdout.sync = true

def mount(image, device)
    system("qemu-nbd", "--read-only", "--connect=#{device}", image, exception: true)
    sleep 1
    system("udevadm", "settle")
    partition = Dir.glob("#{device}p*").max_by { |p| Open3.capture2("blockdev", "--getsize64", p).first.to_i }
    directory = Dir.mktmpdir("openbot-compare-")
    system("mount", "-o", "ro,noload", partition, directory, exception: true)
    directory
end

def facts(root)
    sha = ->(path) { File.file?(path) && !File.symlink?(path) ? Digest::SHA256.file(path).hexdigest : nil }
    manifest_file = File.join(root, "usr/lib/openbot-vnext-qemu/manifest.json")
    manifest = File.file?(manifest_file) ? JSON.parse(File.read(manifest_file)) : { "files" => {} }
    layers = manifest["files"].keys.to_h { |name| [name, sha.(File.join(root, name))] }
    %w[etc/systemd/system/openbot-managed-computer.service etc/openbot-computer/image.env
       etc/openbot-computer/release-executable.sha256 usr/lib/modules-load.d/openbot-host-share.conf].each do |name|
        layers[name] = sha.(File.join(root, name))
    end
    wants = Dir.glob(File.join(root, "etc/systemd/system/*.wants/*")).map { |p| p.delete_prefix(File.join(root, "etc/systemd/system/")) }.sort
    status = File.join(root, "var/lib/dpkg/status")
    packages = File.read(status).split("\n\n").filter_map do |stanza|
        stanza[/^Package: (.*)$/, 1] if stanza.include?("Status: install ok installed")
    end.sort
    {
        "os" => File.read(File.join(root, "etc/os-release"))[/PRETTY_NAME="(.*)"/, 1],
        "kernels" => Dir.children(File.join(root, "usr/lib/modules")).sort,
        "layers" => layers,
        "stockComputer" => sha.(File.join(root, "opt/openbot-managed-stock/app/bin/openbot-computer")),
        "enabled" => wants,
        "packages" => packages,
        "accounts" => File.readlines(File.join(root, "etc/passwd")).map { |l| l.split(":").first }.sort,
        "netplan" => Dir.children(File.join(root, "etc/netplan")).sort
    }
end

roots = []
devices = %w[/dev/nbd12 /dev/nbd13]
system("modprobe", "nbd", "max_part=16", exception: true)
begin
    old, new = ARGV.each_with_index.map { |image, i| roots << mount(image, devices[i]); facts(roots.last) }
    puts "old: #{old['os']}, kernels #{old['kernels'].join(' ')}, #{old['packages'].size} packages"
    puts "new: #{new['os']}, kernels #{new['kernels'].join(' ')}, #{new['packages'].size} packages"
    puts "\n== OpenBot layers and the in-guest seal (network limits)"
    (old["layers"].keys | new["layers"].keys).sort.each do |name|
        a, b = old["layers"][name], new["layers"][name]
        state = if a.nil? && b.nil? then "absent in both"
                elsif a.nil? then "ONLY IN NEW"
                elsif b.nil? then "MISSING IN NEW"
                elsif a == b then "same"
                else "changed"
                end
        puts "  #{state.ljust(15)} /#{name}"
    end
    puts "  stock openbot-computer: old #{old['stockComputer']}, new #{new['stockComputer']}"
    puts "\n== enabled units"
    puts "  only in old: #{(old['enabled'] - new['enabled']).join(', ')}"
    puts "  only in new: #{(new['enabled'] - old['enabled']).join(', ')}"
    puts "  OpenBot units: old #{old['enabled'].grep(/openbot/).join(', ')}; new #{new['enabled'].grep(/openbot/).join(', ')}"
    puts "\n== accounts"
    puts "  only in old: #{(old['accounts'] - new['accounts']).join(', ')}"
    puts "  only in new: #{(new['accounts'] - old['accounts']).join(', ')}"
    puts "\n== netplan: old #{old['netplan'].join(', ')}; new #{new['netplan'].join(', ')}"
    puts "\n== packages: #{(old['packages'] - new['packages']).size} only in old, #{(new['packages'] - old['packages']).size} only in new"
    puts "  only in new: #{(new['packages'] - old['packages']).join(', ')}"
    puts "  only in old: #{(old['packages'] - new['packages']).join(', ')}"
ensure
    roots.each { |root| system("umount", root) }
    devices.each { |device| system("qemu-nbd", "--disconnect", device, out: File::NULL) }
end
