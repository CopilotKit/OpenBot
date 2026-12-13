# Business Intelligence Bot: eval

Checks that the Business Intelligence template's instructions (`BUSINESS_INTELLIGENCE_INSTRUCTIONS` in
`shared/bot-templates.ts`, imported here and never copied) work with real models. It checks two agents:
OpenBot's built-in engine, and a stock AG-UI agent that knows nothing about OpenBot.

## What it does

`eval/harness.ts` plays OpenBot's server for one Bot over plain AG-UI, as
[docs/agent-frameworks.md](../../docs/agent-frameworks.md) describes it:

- **What each run carries.** The Bot's role goes in the system message `standing-role:<bot id>`: the
  instructions, then `ROLE_SCOPE_GUIDANCE`, then today's date from the shared `todayGuidance`. What the
  Bot may use goes in `granted-tools:<bot id>`. The data app's tools are named `<app key>__<tool>`. The
  browser's tools, context and generative UI envelope are captured from OpenBot's own provider and
  catalog (`eval/capture.ts`).
- **The middleware.** Every run goes through CopilotKit's own `GenerativeUIMiddleware`, as in the
  product. It adds `render_ui`, with targets `chat` and `canvas`, and the generative UI guide. It checks
  each operation against the catalog and answers `render_ui`. The envelope is taken off before the run
  reaches the agent, as OpenBot does.
- **The loop.** A data tool call is run against the data app over MCP. The next run carries the result.
  A turn ends when the agent answers in words alone.

`eval/score.ts` scores each turn from what the runtime accepted onto the surfaces and what the data
app returned:

- **Figures.** Every drawn figure comes from a query result. The expected figures are drawn.
- **Components.** A `KpiCard` for a headline, with the right value and comparison. A horizontal bar
  `Chart` ranked largest first for a comparison or breakdown. Bars of changes may be ranked by size,
  biggest drop first. A line `Chart` in time order for a trend. A `Table`.
- **Drawing.** Each `render_ui` call is accepted the first time, with no part turned down. A canvas
  surface has its heading, a `Title` of size `xl`.
- **Source.** A `SourceNote` with source, date range and units.
- **Style.** No colours set, and native components rather than generated HTML.
- **Placement.** Data answers go to the `canvas`. A follow-up updates the same surface and creates no
  new one.
- **Empty or unreachable.** On an empty result or an unreachable app, nothing is drawn, and the reply
  says what is missing.

## The agents

- `engine`: OpenBot's built-in engine (`agent-langgraph-ts`), run as it ships (`node src/main.ts`).
- `stock`: `stock-agent/app.py`. Its only instruction is "You are a helpful assistant.", and it is
  served by Pydantic AI's own AG-UI adapter. Its one setting is `manage_system_prompt="client"`, as
  docs/agent-frameworks.md gives it. It needs [uv](https://docs.astral.sh/uv/).

## The data app

The live eval uses the sample RevOps data app at `http://127.0.0.1:3410/mcp` when it answers there.
The expected figures are that app's demo questions and their exact rows, and its "today" is
2026-12-01. When nothing answers there, the eval uses `eval/fixture-app.ts`, a real MCP server over
made-up SQLite data.

The Bot learns "today" the way OpenBot tells every Bot: from the date section at the end of its standing
role, set to the data app's today.

## Run it

The CI test is part of the root `bun run test`. Root `bun test` runs every `*.test.*` file outside
`agent-langgraph-ts/`. To run it alone, from the repository root:

```sh
bun test ./examples/business-intelligence/eval/eval.test.ts
```

It uses no network and no keys. The model is a script served by `@copilotkit/aimock`, which speaks the
providers' real APIs (`eval/scripted-model.ts`), and the data app is the fixture. The test checks three
things:

- The captured run carries the role, the tools, `render_ui` with the canvas, and OpenBot's guidance.
- An agent that answers right passes every measure.
- An agent that answers carelessly fails the right ones: an invented figure, a colour, no source, a
  second surface, and a drawing with no data.

It runs with CopilotKit's stock `BuiltInAgent`. It also runs with OpenBot's engine on the Anthropic and
OpenAI APIs where `agent-langgraph-ts/node_modules` is installed (`npm ci` there); without it, that part
is skipped.

The live eval, with real models, is opt-in and never runs in CI. From the repository root:

```sh
bun --env-file=/path/to/.env examples/business-intelligence/eval/live.ts \
  [--agent engine|stock] [--provider anthropic|openai] [--out report.json]
```

It runs each agent with each provider that has a key: Anthropic (`claude-sonnet-5-5`) and OpenAI
(`gpt-5.5`). Without a key it does nothing. It prints a scorecard and writes the full report: every
turn's tool calls, reply and surfaces. The report goes to `runs/` (ignored by git) unless `--out` says
otherwise. Every process it starts is stopped by its PID.

`--rescore report.json` scores a report again with the scoring and cases as they are now. It needs no
model and no key.

## What is the eval's own

Three things are written here and not taken from OpenBot's code:

- **The tool list wording.** The wording of the `granted-tools` message and of a data app's error is the
  harness's own, written plainly.
- **Stand-ins.** `eval/stand-ins.ts` stands in for whatever OpenBot's catalog does not have yet:
  `KpiCard`, `FilterBar` and `SourceNote`, and the canvas target's description. Where OpenBot's own
  declaration exists, that is used instead. Every report names the stand-ins it used.
- **Pydantic AI and the run's context.** Pydantic AI's AG-UI adapter does not show the run's `context`
  to the model, by design. So the stock agent sees `render_ui` and its description, but not the
  generative UI guide or OpenBot's native UI guidance that the engine sees.
