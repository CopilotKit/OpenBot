# Stock agent

A stock [Pydantic AI](https://ai.pydantic.dev) agent served over AG-UI. Its only instruction is
"You are a helpful assistant." It has no tools of its own and knows nothing about OpenBot, business
intelligence, A2UI, `render_ui`, charts or data.

## What this proves

A Bot someone connects to OpenBot gets the same generative UI as OpenBot's built-in Bots, with no
private channel. Everything it needs arrives in the AG-UI run input:

- `tools`: the Bot's granted tools (a data connector's `execute_query`, say) and `render_ui`, which
  CopilotKit's runtime builds from the browser's component catalog. Pydantic AI exposes them to the
  model as external tools: a call streams back to OpenBot, the run ends, and OpenBot runs the tool and
  starts the next run with the result.
- a system message at the start of `messages`: the Bot's role, as written in OpenBot.
- `context`: an entry described "Generative UI guide: available components, functions, targets, and
  how to call render_ui." holding the guide: rules, targets, every component and its props.

Given those, this agent answers "What were bookings by region last quarter?" by querying with
`execute_query` and then drawing a KPI card and a bar chart with `render_ui` (see
[Live check](#live-check)).

## What Pydantic AI's AG-UI adapter passes on, as shipped

Read from `pydantic-ai-slim` 2.70.0 (`pydantic_ai/ui/_adapter.py` and `pydantic_ai/ui/ag_ui/_adapter.py`):

| Run input | Reaches the model? | Where |
| --- | --- | --- |
| `tools` | Yes, as external tools. | `AGUIAdapter.toolset` builds `_AGUIFrontendToolset` from `run_input.tools`; `UIAdapter.run_stream_native` adds it to the run. |
| System messages | **No, by default.** | `load_messages` turns them into `SystemPromptPart`s (`_load_system_message`), then `UIAdapter.sanitize_messages` strips them, with a warning, because `manage_system_prompt` defaults to `'server'`. |
| `context` | **No.** | Nothing in `pydantic_ai.ui` reads `RunAgentInput.context`. |

So the adapter with its defaults hands the model the tools but neither the Bot's role nor the
generative UI guide. `test_the_adapter_as_shipped_drops_the_role_and_the_guide` pins this.

`app.py` adds two lines of generic AG-UI handling, the kind any AG-UI agent does, and nothing that
names OpenBot:

- `manage_system_prompt="client"`: Pydantic AI's own switch for "the client owns the system prompt".
  The client's system messages are kept. The agent's `instructions` are still sent on every request.
- `context_instructions`: each `context` entry is appended to the run's instructions under a heading
  of its `description`. That is what the AG-UI `Context` type is for ("a named piece of ambient
  information given to the agent for the run").

This is a generic AG-UI convention, not OpenBot knowledge. The same agent behind any AG-UI client
would read that client's system messages and context the same way.

## Run it

Python 3.11+ and [uv](https://docs.astral.sh/uv). From this directory:

```sh
uv run --env-file ../../../.env app.py --port 4610
```

It listens on `http://127.0.0.1:4610/ag-ui` and answers `GET /health`. `--port` wins over `$PORT`;
pass it when the env file sets `PORT` for something else (the repo's `.env` sets it for OpenBot).

| Variable            | Default                                             | Meaning |
| ------------------- | --------------------------------------------------- | ------- |
| `ANTHROPIC_API_KEY` |                                                     | Read by Pydantic AI's Anthropic provider. |
| `OPENAI_API_KEY`    |                                                     | Read by Pydantic AI's OpenAI provider. |
| `BOT_MODEL`         | `anthropic:claude-opus-5-5` with an Anthropic key, else `openai:gpt-5.5` | Any Pydantic AI model string. |
| `PORT`              | `4610`                                              | Port, unless `--port` is given. |
| `REQUIRE_KEY`       | unset                                               | When set, a run whose `authorization` header doesn't match is refused. Set it whenever the endpoint is on the internet. |
| `RUNS_DIR`          | `runs/`                                             | Where run inputs are recorded. |

Tests (no keys, no network; a recording fake model behind the real endpoint):

```sh
uv run pytest -q
```

## Expose it to a hosted OpenBot

A hosted OpenBot can't reach `127.0.0.1`. A Cloudflare quick tunnel gives the local port a public
HTTPS URL:

```sh
cloudflared tunnel --url http://127.0.0.1:4610
```

It prints a `https://<random>.trycloudflare.com` URL. Set `REQUIRE_KEY` before you open the tunnel.

## Add it in OpenBot

1. Open **Bots**, then **New Bot**.
2. Choose **Connect your own agent**.
3. For the AG-UI endpoint URL, give the tunnel URL ending in `/ag-ui`, for example
   `https://<random>.trycloudflare.com/ag-ui`.
4. Write the Bot's role (it arrives as the system message), give it a data connector, and ask it a
   question.

## Read the recorded run

Before the agent sees a run, `app.py` writes the run input (the request body, never its headers) to
`runs/<timestamp>-<runId>.json`. That file is exactly what OpenBot offered. Summarise it:

```sh
uv run inspect_run.py                       # the newest run
uv run inspect_run.py runs/<file>.json      # one run
```

It prints the tool names, `render_ui`'s target enum, the guide's Targets and Components (names only),
every context entry with its size, and the first 400 characters of each system message.

`runs/` is gitignored: a recorded run holds the conversation.

## Live check

Opt-in, not CI; it spends real model tokens. With the agent running:

```sh
uv run live_check.py                        # AGENT_URL or PORT to point it elsewhere
```

It posts a synthetic run shaped like OpenBot's (`synthetic.py`: the role as a system message, the
question, `execute_query` and `render_ui`, a short guide listing Card, Column, Row, Text, Badge and
Chart with target `chat`), answers each `execute_query` with bookings by region, and stops at the
`render_ui` call, printing its A2UI operations. The synthetic `execute_query` returns the same rows
for any query, so a model that first explores the schema gets bookings back and may say so on the card.

## Files

- `app.py`: the agent, the recorder and the two generic AG-UI lines.
- `inspect_run.py`: summarises a recorded run.
- `synthetic.py`: the synthetic OpenBot-shaped run input.
- `live_check.py`: drives the running agent through the tool loop to a `render_ui` call.
- `test_stock_agent.py`: what reaches the model, through the real endpoint, with a fake model.

Versions are pinned exactly in `pyproject.toml`, and `exclude-newer` keeps every transitive release at
least two weeks old; `uv.lock` holds the full tree.
