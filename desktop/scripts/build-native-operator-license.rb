require "json"
require "open3"
require "tmpdir"

# The first native build uses the same offline verifier as the pinned vNext App API.
PIN = "a52a20fcccad2ae508f3c9ce909087c64854b559"
VERIFIER_INPUTS = %w[packages/license-verifier libs/license-catalog].freeze

unless ARGV.length == 3
    abort "Usage: ruby build-native-operator-license.rb INTELLIGENCE_WORKTREE BUNDLED_BUN OUTPUT_MJS"
end

intelligence, bun = ARGV.take(2).map { |path| File.realpath(path) }
output = File.expand_path(ARGV.fetch(2))
entry = File.expand_path("../native-vnext/operator-license.ts", __dir__)

_, pinned = Open3.capture2("git", "-C", intelligence, "diff", "--quiet", PIN, "--", *VERIFIER_INPUTS)
abort "The Intelligence verifier inputs do not match the pinned revision." unless pinned.success?

Dir.mktmpdir("openbot-operator-license-build-") do |directory|
    config = File.join(directory, "tsconfig.json")
    File.write(config, JSON.generate({
        extends: File.join(intelligence, "tsconfig.base.json"),
        compilerOptions: {
            baseUrl: intelligence,
            paths: {
                "@copilotkit/license-verifier" => ["packages/license-verifier/src/index.ts"],
                "@cpki/license-catalog" => ["libs/license-catalog/src/index.ts"],
            },
        },
    }))
    built = File.join(directory, "operator-license.mjs")
    success = system(
        bun, "build", entry, "--target=bun", "--minify",
        "--tsconfig-override", config, "--outfile", built,
        "--define", 'process.env.BAKED_LICENSE_KEYS_JSON=""',
        "--define", 'process.env.BAKED_MASTER_PUBLIC_KEY=""',
    )
    abort "Could not bundle the pinned offline license verifier." unless success
    bytes = File.binread(built)
    if bytes.include?("BAKED_LICENSE_KEYS_JSON") || bytes.include?("BAKED_MASTER_PUBLIC_KEY")
        abort "The packaged verifier still accepts a development trust override."
    end
    File.binwrite(output, bytes)
end
