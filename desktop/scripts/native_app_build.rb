require "digest"
require "find"
require "open3"

# The web app a native runtime serves, and the commit it was built from. build-native-runtime.rb
# writes both into the runtime manifest; publish-native-part.rb refuses a runtime whose app is not the
# release's. Shared so both compute the tree digest the same way.
module NativeAppBuild
    # The built web app's place in the runtime tree (native_openbot.rs serves index.html from it).
    DIST = "openbot/app/dist".freeze
    COMMIT = /\A[0-9a-f]{40}\z/
    TREE_SHA256 = /\A[0-9a-f]{64}\z/
    FIELDS = %w[app_commit app_dist_tree_sha256].freeze

    module_function

    # The app's files under `directory`, as { relative path => SHA-256 }. Every entry must be a
    # regular file or a directory, and index.html must be there.
    def files(directory)
        found = {}
        Find.find(directory) do |path|
            info = File.lstat(path)
            next if info.directory?

            relative = path.delete_prefix("#{directory}/")
            return [nil, "The app holds something that is not a regular file: #{relative}"] unless info.file?
            found[relative] = Digest::SHA256.file(path).hexdigest
        end
        return [nil, "The app has no index.html"] unless found.key?("index.html")
        [found, nil]
    end

    # One line per file, "SHA256  PATH\n" (sha256sum's format), sorted by path, then hashed.
    def tree_sha256(files)
        Digest::SHA256.hexdigest(files.keys.sort.map { |relative| "#{files.fetch(relative)}  #{relative}\n" }.join)
    end

    # The records of a runtime manifest's `files` that are the app's, by their path under DIST.
    def from_records(records)
        records.each_with_object({}) do |(path, record), app|
            app[path.delete_prefix("#{DIST}/")] = record.fetch("sha256") if path.start_with?("#{DIST}/")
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
