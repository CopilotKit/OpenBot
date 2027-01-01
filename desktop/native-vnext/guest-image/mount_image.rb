# Mounts a guest image's root partition read-only (check-image.rb, release-guest-test.rb), from a raw
# copy through a loop device: not every runner's kernel has nbd. The copy is sparse and sits beside
# the image, which is only read. Needs root, qemu-img and sfdisk.
require "fileutils"
require "json"
require "open3"
require "tmpdir"

# Returns the copy's folder, for unmount_image.
def mount_image(image, mount)
    copy = Dir.mktmpdir("openbot-guest-raw-", File.dirname(File.expand_path(image)))
    raw = File.join(copy, "disk.raw")
    system("qemu-img", "convert", "-O", "raw", image, raw, exception: true)
    listing, status = Open3.capture2("sfdisk", "--json", raw)
    raise "sfdisk can't read the partitions of #{image}" unless status.success?
    table = JSON.parse(listing).fetch("partitiontable")
    root_partition = table.fetch("partitions").max_by { |partition| partition.fetch("size") }
    offset, size = root_partition.values_at("start", "size").map { |sectors| sectors * table.fetch("sectorsize", 512) }
    system("mount", "-o", "ro,noload,loop,offset=#{offset},sizelimit=#{size}", raw, mount, exception: true)
    copy
rescue StandardError
    FileUtils.rm_rf(copy) if copy
    raise
end

def unmount_image(mount, copy)
    system("umount", mount)
    FileUtils.rm_rf(copy)
end
