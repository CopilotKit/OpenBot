# Bringing your Claude Code, Codex and claude.ai setup into OpenBot

`scripts/import-agent-config.ts` reads what you built up in other coding assistants on your own
computer and creates the same things in OpenBot through the public API. It only reads; nothing on
your computer changes.

## Run it

```sh
bun scripts/import-agent-config.ts --code-root ~/code               # look only: prints the plan
bun scripts/import-agent-config.ts --code-root ~/code --plan plan.json  # and writes it to edit
OPENBOT_URL=https://openbot.example.com OPENBOT_API_KEY=obk_... \
  bun scripts/import-agent-config.ts --plan-in plan.json --apply    # import it
```

Make the key under Settings → API keys. It acts as you, so everything is created as yours.

| Option | What it does |
| --- | --- |
| `--home <dir>` | Where to look for `.claude`, `.codex` and `.agents` (default: your home folder). |
| `--code-root <dir>` | Also scan repositories under it for project files. Off unless given. |
| `--claude-ai-export <dir>` | An unzipped claude.ai data export (Settings → Privacy → Export data). |
| `--only skills,memories,...` | Import only these kinds. |
| `--org <id or slug>` | The organization (default `default`). |
| `--overwrite` | Rewrite a skill that already has the same command. |
| `--plan <file>` / `--plan-in <file>` | Write the plan to review or edit, then apply that file. |

## What goes where

| Found | Becomes |
| --- | --- |
| `~/.claude/skills/*/SKILL.md`, `~/.agents/skills`, `~/.codex/skills`, plugin skills | Skills |
| `~/.claude/commands/*.md`, `~/.codex/prompts/*.md`, project `.claude/commands` | Skills, the command name as the slug |
| `~/.claude/CLAUDE.md`, `~/.codex/AGENTS.md` | Your standing instructions, added after what is there |
| `~/.claude/projects/*/memory/*.md`, `agent-memory/`, `~/.codex/memories` | Memories, each saying where it came from |
| `~/.claude/agents/*.md` | Private Bots that run on the subagent's prompt |
| MCP servers with a public `https` address (`~/.claude.json`, `.mcp.json`, `~/.codex/config.toml`) | Apps added by address, with no key |
| Project `CLAUDE.md` / `AGENTS.md`, `rules/`, output styles, claude.ai projects | Documents |

It never reads credential files (`.credentials.json`, `auth.json`, `.env`, keys) or session
transcripts, and never sends a header, env value or token. An app that needs a key or a sign-in is
added without one: connect it on Apps.

Some things have no place in OpenBot and are listed under "Not imported" with the reason: MCP servers
that run as a command on your computer, servers on a private address or with a key in it, hooks,
permission rules, and past conversations.

Running it again is safe. A skill with the same command, a Bot with the same name, an app with the
same address and a memory with the same words are left as they are, and every write carries an
`Idempotency-Key`.
