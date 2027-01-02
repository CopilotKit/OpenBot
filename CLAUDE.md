# CLAUDE.md

**Before you change the API or the database, read
[docs/api-and-migrations.md](docs/api-and-migrations.md). Not optional.**

Before creating a pull request, follow AGENTS.md’s draft, local testing and batching guidance.

On macOS, run browser tests via the [isolated Docker runner](scripts/local-browser/README.md).
Run browser-free tests with `bun test --no-env-file` and record any checks the guest cannot cover.

@AGENTS.md
