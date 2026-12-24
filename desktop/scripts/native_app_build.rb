require "digest"
require "find"
require "open3"

# The web app a native runtime serves and the artifacts kit its server hands to page builds, both
# built from app/ at one commit. build-native-runtime.rb writes the commit and each tree's digest into
# the runtime manifest; publish-native-part.rb refuses a runtime whose app is not the release's.
# Shared so both compute the tree digests the same way.
module NativeAppBuild
    COMMIT = /\A[0-9a-f]{40}\z/
    TREE_SHA256 = /\A[0-9a-f]{64}\z/
    # Each tree: its place in the runtime, its digest field, and the file it must hold (Desktop reads
    # it: native_openbot.rs verified_resource for openbot/app/dist/index.html and
    # openbot/artifacts-kit/kit.json).
    Tree = Struct.new(:name, :path, :field, :required, keyword_init: true)
    TREES = [
        Tree.new(name: "app", path: "openbot/app/dist", field: "app_dist_tree_sha256", required: "index.html"),
        Tree.new(name: "artifacts kit", path: "openbot/artifacts-kit", field: "artifacts_kit_tree_sha256",
            required: "kit.json"),
    ].freeze
    APP = TREES.first
    KIT = TREES.last
    # Kept from the bundled releases: the app's own path, as before.
    DIST = APP.path
    FIELDS = (["app_commit"] + TREES.map(&:field)).freeze
    # The kit ships without source maps or type declarations (`bun run artifacts:kit` writes both;
    # the backend part removes them the same way).
    KIT_DROPPED = /\.(map|d\.ts|d\.mts|d\.cts)\z/

    module_function

    # The tree's files under `directory`, as { relative path => SHA-256 }. Every entry must be a
    # regular file or a directory, and the tree's required file must be there. `skip` leaves out
    # matching paths.
    def files(directory, tree = APP, skip: nil)
        found = {}
        Find.find(directory) do |path|
            info = File.lstat(path)
            next if info.directory?

            relative = path.delete_prefix("#{directory}/")
            return [nil, "The #{tree.name} holds something that is not a regular file: #{relative}"] unless info.file?
            next if skip&.match?(relative)

            found[relative] = Digest::SHA256.file(path).hexdigest
        end
        return [nil, "The #{tree.name} has no #{tree.required}"] unless found.key?(tree.required)
        [found, nil]
    end

    # One line per file, "SHA256  PATH\n" (sha256sum's format), sorted by path, then hashed.
    def tree_sha256(files)
        Digest::SHA256.hexdigest(files.keys.sort.map { |relative| "#{files.fetch(relative)}  #{relative}\n" }.join)
    end

    # The records of a runtime manifest's `files` under the tree's path, by their path under it.
    def from_records(records, tree = APP)
        records.each_with_object({}) do |(path, record), found|
            found[path.delete_prefix("#{tree.path}/")] = record.fetch("sha256") if path.start_with?("#{tree.path}/")
        end
    end

    # nil when `app_commit` is the release commit, or no file under app/ differs between them (the
    # rule the Regular route applies to the backend's openbot pin); otherwise why not.
    def commit_problem(repo, app_commit, release_commit)
        return "The runtime manifest has no app_commit" unless COMMIT.match?(app_commit.to_s)
        return "The release commit must be a full 40-digit commit, not #{release_commit.inspect}" unless
            COMMIT.match?(release_commit.to_s)
        return nil if app_commit == release_commit

        [app_commit, release_commit].each do |commit|
            _, _, status = Open3.capture3("git", "-C", repo, "cat-file", "-e", "#{commit}^{commit}")
            return "The app commit #{app_commit} cannot be compared with the release commit " \
                "#{release_commit}: #{commit} is not in #{repo}" unless status.success?
        end
        output, error, status = Open3.capture3("git", "-C", repo, "diff", "--name-only", app_commit, release_commit,
            "--", "app/")
        return "git diff failed: #{error.strip}" unless status.success?
        return nil if output.strip.empty?

        "The runtime's app was built from #{app_commit}, not the release commit #{release_commit}, and app/ " \
            "differs between them (#{output.lines.first.strip})"
    end
end
