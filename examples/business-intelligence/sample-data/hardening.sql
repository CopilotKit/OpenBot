-- Run by mcp-server-motherduck on every connection it opens (--init-sql), after it has opened
-- revops.duckdb read-only. Follows DuckDB's "Securing DuckDB" guide: a model's SQL can read this
-- one database and nothing else.

-- No files, URLs or other databases: read_csv('/etc/passwd'), ATTACH, COPY ... TO, INSTALL and
-- LOAD all fail. DuckDB refuses to turn this back on while the database is open.
SET enable_external_access = false;

-- No extensions installed or loaded behind a query's back. DuckDB refuses to turn community
-- extensions back on while the database is open.
SET autoinstall_known_extensions = false;
SET autoload_known_extensions = false;
SET allow_community_extensions = false;

-- A runaway query can't take the machine.
SET threads = 2;
SET memory_limit = '1GB';
SET max_temp_directory_size = '1GB';

-- Not `SET lock_configuration = true`, which the guide also suggests. The server opens a fresh
-- connection per query and runs this file on each; two queries at once share one DuckDB instance,
-- and once its configuration is locked the second run of this file fails, so the second query
-- does too. The settings above that keep a query inside this database can't be undone anyway.
