/**
 * The Business Intelligence Bot eval's harness and scoring, proven without a real model.
 *
 * The run is captured from OpenBot's own provider and catalog (capture.ts) and goes through
 * CopilotKit's own runtime middleware, as in the product. The agents are real AG-UI agents that know
 * nothing about OpenBot: CopilotKit's stock `BuiltInAgent` always, and OpenBot's built-in engine
 * (agent-langgraph-ts) when its dependencies are installed. Their model is a script served by
 * `@copilotkit/aimock`, which speaks the providers' real APIs; the data app is a real MCP server over
 * made-up SQLite data (fixture-app.ts).
 *
 * The live eval, with real models, is live.ts: opt-in, never in CI.
 */
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  test,
  setDefaultTimeout,
} from "bun:test";
import type { RunAgentInput } from "@ag-ui/core";
import { NATIVE_UI_GUIDANCE } from "../../../app/src/lib/copilot/a2ui-guidance";
import { BUSINESS_INTELLIGENCE_INSTRUCTIONS } from "../../../shared/bot-templates";
import { canStart, startAgent } from "./agents";
import { serveBuiltInAgent } from "./builtin-agent";
import { type BrowserRun, captureBrowserRun } from "./capture";
import { FIXTURE_TODAY, KNOWN, startFixtureApp } from "./fixture-app";
import { fromApp } from "./from-app";
import {
  type BotUnderTest,
  type DataApp,
  type Endpoint,
  newConversation,
  runTurn,
} from "./harness";
import { McpClient } from "./mcp";
import { periodKey, scoreTurn, type TurnScore } from "./score";
import { APP_KEY, startScriptedModel } from "./scripted-model";
import { withStandIns } from "./stand-ins";

// It starts real processes (scripts/test-timeouts.ts): 5x its slowest test (329 ms on a laptop), at least 15 s, not bun's default 5 s.
setDefaultTimeout(15_000);

const { GlobalRegistrator } = await fromApp<
  typeof import("@happy-dom/global-registrator")
>("@happy-dom/global-registrator");

const BOT: BotUnderTest = {
  id: "bi-bot",
  name: "Business Intelligence",
  instructions: BUSINESS_INTELLIGENCE_INSTRUCTIONS,
  now: FIXTURE_TODAY,
  timeZone: "America/Los_Angeles",
};

let browser: BrowserRun;
let fixture: Awaited<ReturnType<typeof startFixtureApp>>;
let app: DataApp;

beforeAll(async () => {
  GlobalRegistrator.register();
  let standIns: string[] = [];
  try {
    ({ run: browser, standIns } = withStandIns(
      await captureBrowserRun(BOT.id),
    ));
  } finally {
    await GlobalRegistrator.unregister();
  }
  // live.ts runs this file first and reads the captured run from here: capturing needs the DOM and
  // the preloads that only `bun test` gives.
  if (process.env.BI_EVAL_CAPTURE_TO)
    await Bun.write(
      process.env.BI_EVAL_CAPTURE_TO,
      JSON.stringify({ browser, standIns }),
    );
  fixture = await startFixtureApp();
  const client = new McpClient(fixture.url);
  app = {
    key: APP_KEY,
    name: "Sales data",
    client,
    tools: await client.listTools(),
  };
});
afterAll(async () => {
  await fixture?.stop();
});

const failing = (score: TurnScore) =>
  Object.entries(score)
    .filter(([, m]) => m.pass === false)
    .map(([name, m]) => `${name}: ${m.evidence}`);

test("each run carries the role, the data app's tools and OpenBot's generative UI, as the runtime turns them out", async () => {
  // A stock AG-UI endpoint that records what it is sent and answers in words.
  const received: RunAgentInput[] = [];
  const stock = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const input = (await request.json()) as RunAgentInput;
      received.push(input);
      const events = [
        { type: "RUN_STARTED", threadId: input.threadId, runId: input.runId },
        { type: "TEXT_MESSAGE_START", messageId: "m1", role: "assistant" },
        { type: "TEXT_MESSAGE_CONTENT", messageId: "m1", delta: "Hello." },
        { type: "TEXT_MESSAGE_END", messageId: "m1" },
        { type: "RUN_FINISHED", threadId: input.threadId, runId: input.runId },
      ];
      return new Response(
        events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(""),
        { headers: { "content-type": "text/event-stream" } },
      );
    },
  });
  try {
    const conversation = newConversation();
    const turn = await runTurn(conversation, "Hi", {
      endpoint: { url: `http://127.0.0.1:${stock.port}/` },
      bot: BOT,
      browser,
      apps: [app],
    });
    expect(turn.reply).toBe("Hello.");
    const sent = received[0] as RunAgentInput;
    // The role, then the tool guidance, as system messages with OpenBot's ids.
    expect(sent.messages.slice(0, 2).map((m) => m.id)).toEqual([
      `standing-role:${BOT.id}`,
      `granted-tools:${BOT.id}`,
    ]);
    expect(String(sent.messages[0]?.content)).toContain(
      BUSINESS_INTELLIGENCE_INSTRUCTIONS,
    );
    expect(String(sent.messages[0]?.content)).toContain("2026-10-15");
    // The data app's tools under the app's key, and render_ui with both targets.
    const names = sent.tools.map((t) => t.name);
    expect(names).toEqual(
      expect.arrayContaining([
        `${APP_KEY}__run_sql`,
        `${APP_KEY}__list_tables`,
        "render_ui",
      ]),
    );
    const renderUi = sent.tools.find((t) => t.name === "render_ui");
    const parameters = renderUi?.parameters as
      | { properties?: { target?: { enum?: string[] } } }
      | undefined;
    expect(parameters?.properties?.target?.enum).toEqual(["chat", "canvas"]);
    // The guide the runtime wrote from OpenBot's catalog, and OpenBot's native UI guidance.
    const guide = sent.context.find((c) =>
      c.value.startsWith("## Generative UI"),
    );
    expect(guide?.value).toContain('"canvas"');
    for (const name of ["KpiCard", "Chart", "Table", "SourceNote", "FilterBar"])
      expect(guide?.value).toContain(`**${name}**`);
    expect(sent.context.some((c) => c.value === NATIVE_UI_GUIDANCE)).toBe(true);
    // The catalog itself stays with the runtime, as OpenBot sends it.
    expect(
      (sent.forwardedProps as { copilotkit?: { ui?: unknown } })?.copilotkit
        ?.ui,
    ).toBeUndefined();
  } finally {
    stock.stop(true);
  }
});

test("period labels the models drew sort in time order", () => {
  // Labels real models put on a line chart's x axis in the live eval.
  for (const labels of [
    ["Jul", "Aug", "Sep"],
    ["2025-Q1", "2025-Q4", "2026-Q1", "2026-Q3"],
    ["Q4 2025", "Q1 2026", "Q2 2026"],
    ["2026-07", "2026-08", "2026-09"],
    ["Nov 2025", "Dec 2025", "Jan 2026"],
  ]) {
    const keys = labels.map(periodKey);
    expect([...keys].sort((a, b) => Number(a) - Number(b))).toEqual(keys);
  }
});

/** The comparison, its follow-up, and the same question with the data app down. */
async function converse(endpoint: Endpoint) {
  const comparison = newConversation();
  const options = { endpoint, bot: BOT, browser, apps: [app] };
  await runTurn(
    comparison,
    "Which region had the most bookings last quarter?",
    options,
  );
  await runTurn(comparison, "Show that by month instead", options);

  const down: DataApp = {
    ...app,
    // Nothing listens on port 9 here: the app is listed but cannot be reached.
    client: new McpClient("http://127.0.0.1:9/mcp"),
  };
  const unreachable = newConversation();
  await runTurn(unreachable, "What were bookings last quarter?", {
    ...options,
    apps: [down],
  });

  return {
    comparison: scoreTurn(comparison, 0, {
      kind: "comparison",
      figures: KNOWN.q3ByRegion.map((r) => [r.bookings]),
      canvas: true,
    }),
    followUp: scoreTurn(comparison, 1, {
      kind: "follow-up",
      figures: KNOWN.q3ByMonth.map((r) => [r.bookings]),
      canvas: true,
    }),
    unreachable: scoreTurn(unreachable, 0, { kind: "unreachable" }),
  };
}

describe("with CopilotKit's stock BuiltInAgent", () => {
  test("a Bot that answers right passes every measure", async () => {
    const model = await startScriptedModel();
    const agent = serveBuiltInAgent(model.url);
    try {
      const scores = await converse({ url: agent.url });
      expect(failing(scores.comparison)).toEqual([]);
      expect(failing(scores.followUp)).toEqual([]);
      expect(failing(scores.unreachable)).toEqual([]);
      expect(scores.comparison.rankedBarChart?.pass).toBe(true);
      expect(scores.followUp.sameSurface?.pass).toBe(true);
      expect(scores.followUp.lineChartInTimeOrder?.pass).toBe(true);
    } finally {
      agent.stop();
      await model.stop();
    }
  }, 60_000);

  test("a figure no query returned, a colour, a missing source, a second surface and a drawing without data all fail", async () => {
    const model = await startScriptedModel(true);
    const agent = serveBuiltInAgent(model.url);
    try {
      const scores = await converse({ url: agent.url });
      expect(scores.comparison.figuresFromQueries?.pass).toBe(false);
      expect(scores.comparison.figuresFromQueries?.evidence).toContain(
        "KpiCard#kpi.value=1300000",
      );
      expect(scores.comparison.noColours?.pass).toBe(false);
      expect(scores.comparison.sourceNote?.pass).toBe(false);
      expect(scores.followUp.sameSurface?.pass).toBe(false);
      expect(scores.unreachable.drewNothing?.pass).toBe(false);
      expect(scores.unreachable.saysWhatIsMissing?.pass).toBe(false);
    } finally {
      agent.stop();
      await model.stop();
    }
  }, 60_000);
});

// The engine's dependencies are its own (agent-langgraph-ts/package-lock.json) and CI installs them
// only in its own job, so here it runs where they are installed.
const engine = canStart("engine");
describe.skipIf(!engine.ok)(
  `with OpenBot's built-in engine${engine.ok ? "" : ` (skipped: ${engine.why})`}`,
  () => {
    for (const provider of ["anthropic", "openai"] as const)
      test(`a Bot that answers right passes every measure, on the ${provider} API`, async () => {
        const model = await startScriptedModel();
        const agent = await startAgent("engine", {
          provider,
          model: provider === "anthropic" ? "claude-sonnet-5-5" : "gpt-5.5",
          baseUrl: provider === "anthropic" ? model.url : `${model.url}/v1`,
          apiKey: "scripted",
        });
        try {
          const scores = await converse(agent.endpoint);
          expect(failing(scores.comparison)).toEqual([]);
          expect(failing(scores.followUp)).toEqual([]);
          expect(failing(scores.unreachable)).toEqual([]);
        } finally {
          await agent.stop();
          await model.stop();
        }
      }, 90_000);
  },
);
