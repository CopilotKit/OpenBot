# The guest's folder-share agent must be one Desktop accepts: its VERSION at least Desktop's
# LOWEST_AGENT_VERSION (desktop/src-tauri/src/native_host_access.rs), which Desktop checks in the
# agent's hello. build-image.rb and check-image.rb both run this on the image's agent.
require "open3"

DESKTOP_HOST_ACCESS = File.expand_path("../../src-tauri/src/native_host_access.rs", __dir__)

def desktop_lowest_share_agent_version(source = DESKTOP_HOST_ACCESS)
    value = File.read(source)[/^const LOWEST_AGENT_VERSION: u64 = ([0-9]+);$/, 1]
    abort "#{source} names no LOWEST_AGENT_VERSION" unless value
    Integer(value, 10)
end

# nil when the agent at PATH is one Desktop accepts, or the reason it is not. The agent's VERSION is
# read with Python's own parser, never by running the agent.
def share_agent_version_problem(path, lowest = desktop_lowest_share_agent_version)
    reader = "import ast, sys\n" \
             "tree = ast.parse(open(sys.argv[1], 'rb').read(), sys.argv[1])\n" \
             "for node in tree.body:\n" \
             "    if isinstance(node, ast.Assign) and any(getattr(t, 'id', None) == 'VERSION' for t in node.targets):\n" \
             "        print(ast.literal_eval(node.value))\n" \
             "        break\n"
    out, status = Open3.capture2e("python3", "-I", "-c", reader, path)
    return "the share agent #{path} could not be read: #{out.strip}" unless status.success?

    version = out.strip
    return "the share agent #{path} names no VERSION" if version.empty?
    return "the share agent's version #{version.inspect} is not a whole number" unless version.match?(/\A[0-9]+\z/)
    return nil if Integer(version, 10) >= lowest

    "the share agent is version #{version}, below Desktop's LOWEST_AGENT_VERSION #{lowest} (native_host_access.rs)"
end
