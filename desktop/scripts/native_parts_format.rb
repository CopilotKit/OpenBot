# The native parts format, as constants shared by the Ruby producers and publishers
# (publish-native-part.rb, the publish workflow). Desktop reads the same format in
# desktop/src-tauri/src/native_parts.rs; keep the two in step. Any change here is a format change:
# bump the version and change the Rust side in the same pull request.
#
# Three documents:
#
#   policy      compiled into Desktop (build.rs), never downloaded
#   descriptor  the signed payload a channel serves, one per part and host target
#   active      Desktop's own record of the part it runs, in parts/<part>/active.json
#
# Every object is read strictly: unknown fields are refused, every listed field is required,
# except the OPTIONAL lists.

module NativePartsFormat
    POLICY_KIND = "openbot-native-parts-policy".freeze
    POLICY_VERSION = 1
    DESCRIPTOR_KIND = "openbot-native-part".freeze
    DESCRIPTOR_VERSION = 1
    ACTIVE_KIND = "openbot-native-active-part".freeze
    ACTIVE_VERSION = 1

    PARTS = %w[runtime guest].freeze
    HOST_TARGETS = %w[aarch64-apple-darwin x86_64-pc-windows-msvc].freeze
    # What Desktop's policy reader accepts. Shipped builds use embedded-postgres; pglite is the
    # second native provider native_vnext.rs still knows.
    PROVIDERS = %w[embedded-postgres pglite].freeze
    # A channel names a hosting path segment: lowercase letters, digits and dashes.
    CHANNEL_PATTERN = /\A[a-z0-9-]+\z/
    # The asset format each part ships, and the extension its object is stored under.
    ASSET_FORMATS = { "runtime" => "tar.zst", "guest" => "qcow2" }.freeze

    POLICY_FIELDS = %w[kind version provider host_target channel keys origins descriptors capabilities
                       minimum_runtime_sequence minimum_guest_sequence].freeze
    # proof_root_ca: only a proof build (OPENBOT_NATIVE_PROOF_BUILD=1) may carry it.
    # ci_no_keys: true only in a CI build that signs nothing; it allows an empty keys list.
    POLICY_OPTIONAL_FIELDS = %w[proof_root_ca ci_no_keys].freeze
    POLICY_DESCRIPTOR_FIELDS = PARTS
    POLICY_CAPABILITY_FIELDS = %w[launcher database_layout guest_data_layout].freeze

    ENVELOPE_FIELDS = %w[payload signature].freeze
    DESCRIPTOR_COMMON_FIELDS = %w[kind version part sequence minimum_eligible_sequence channel host_target
                                  compatibility asset].freeze
    DESCRIPTOR_PART_FIELDS = {
        "runtime" => %w[manifest_sha256 provides],
        "guest" => %w[guest_target],
    }.freeze
    COMPATIBILITY_FIELDS = {
        "runtime" => %w[minimum_launcher database_layout],
        "guest" => %w[minimum_launcher firmware boot_policy data_layout],
    }.freeze
    PROVIDES_FIELDS = %w[firmware boot_policy].freeze
    ASSET_FIELDS = %w[byte_length sha256 uri format].freeze

    ACTIVE_FIELDS = %w[kind version part current previous failed].freeze
    ACTIVE_PART_REF_FIELDS = %w[sequence identity].freeze
    ACTIVE_RECORD_FILE = "active.json".freeze

    # The largest sequence Desktop accepts: JSON numbers stay exact up to 2^53 - 1.
    MAX_SEQUENCE = (1 << 53) - 1

    # The descriptor payload's field list for one part, in the order the publisher writes it.
    def self.descriptor_fields(part)
        DESCRIPTOR_COMMON_FIELDS + DESCRIPTOR_PART_FIELDS.fetch(part)
    end

    # Hosting layout, relative to the distribution root. Objects and numbered descriptors are
    # immutable; descriptor.json is the channel's current one (served with a 60 s cache).
    def self.object_path(part, host_target, sha256)
        "native/#{part}/#{host_target}/objects/#{sha256}.#{ASSET_FORMATS.fetch(part)}"
    end

    def self.numbered_descriptor_path(part, host_target, channel, sequence)
        "native/#{part}/#{host_target}/#{channel}/descriptors/#{sequence}.json"
    end

    def self.current_descriptor_path(part, host_target, channel)
        "native/#{part}/#{host_target}/#{channel}/descriptor.json"
    end
end
