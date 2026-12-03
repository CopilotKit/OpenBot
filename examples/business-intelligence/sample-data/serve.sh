#!/usr/bin/env bash
# Serves the SAMPLE RevOps database to OpenBot as a read-only MCP connector.
#
# Builds revops.duckdb from data/*.csv if it is missing or older than the CSVs, then runs
# MotherDuck's open-source DuckDB MCP server (mcp-server-motherduck) over Streamable HTTP on
# 127.0.0.1. Read-only is the server's default (no --read-write), and hardening.sql runs on every
# connection. Needs uv (https://docs.astral.sh/uv/).
#
#   bash examples/business-intelligence/sample-data/serve.sh
#
# PORT changes the port (8765). MCP_HOST changes the address it listens on (127.0.0.1), for an
# OpenBot that is not on this machine's loopback; put anything wider behind https.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
port="${PORT:-8765}"
host="${MCP_HOST:-127.0.0.1}"
database="$here/revops.duckdb"

# Exact versions, and nothing published after this date in what they pull in.
duckdb_version="1.5.6"
server_version="1.1.1"
exclude_newer="2026-11-18T00:00:00Z"

stale=0
[ -f "$database" ] || stale=1
for csv in "$here"/data/*.csv; do
  if [ "$csv" -nt "$database" ]; then stale=1; fi
done
if [ "$stale" = 1 ]; then
  uv run --no-project --exclude-newer "$exclude_newer" --with "duckdb==$duckdb_version" \
    "$here/build-db.py"
fi

# The server's framework (FastMCP) otherwise asks PyPI for a newer version of itself at start.
export FASTMCP_CHECK_FOR_UPDATES=off
export FASTMCP_SHOW_SERVER_BANNER=false

echo "SAMPLE RevOps data (fictional), read-only."
echo "MCP URL: http://$host:$port/mcp"

exec uvx --exclude-newer "$exclude_newer" "mcp-server-motherduck==$server_version" \
  --db-path "$database" \
  --transport http \
  --host "$host" \
  --port "$port" \
  --init-sql "$here/hardening.sql" \
  --query-timeout 30
