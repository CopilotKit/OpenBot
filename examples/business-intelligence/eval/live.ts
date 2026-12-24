/**
 * The live eval: the Business Intelligence instructions with real models, opt-in and never in CI.
 *
 *   bun --env-file=<path to a .env with ANTHROPIC_API_KEY and/or OPENAI_API_KEY> \
 *     examples/business-intelligence/eval/live.ts [--agent engine|stock] [--provider anthropic|openai] \
 *     [--out report.json]
 *
 * `--rescore report.json` scores a report again with the scoring and cases as they are now, with no
 * model and no key.
 *
 * Run from the repository root. For each agent (OpenBot's built-in engine, and a stock Pydantic AI
 * agent) and each provider with a key, it runs every case against the sample RevOps data app at
 * 127.0.0.1:3410 if it answers there, otherwise against the fixture, prints a scorecard and writes the
 * full report (every turn's tool calls, reply and surfaces) as JSON. Without a key it does nothing.
 */
import { join } from "node:path";
import { parseArgs } from "node:util";
import { BUSINESS_INTELLIGENCE_INSTRUCTIONS } from "../../../shared/bot-templates";
import { type AgentKind, canStart, type Provider, startAgent } from "./agents";
import type { BrowserRun } from "./capture";
import {
  type Case,
  FIXTURE,
  FIXTURE_CASES,
  SAMPLE_REVOPS,
  SAMPLE_REVOPS_CASES,
} from "./cases";
import { startFixtureApp } from "./fixture-app";
import { REPO } from "./from-app";
import {
  type BotUnderTest,
  type DataApp,
  newConversation,
  runTurn,
  type TurnRecord,
} from "./harness";
import { McpClient } from "./mcp";
import { scoreTurn, type TurnScore } from "./score";

const MODELS: Record<Provider, { key: string; model: string }> = {
  anthropic: { key: "ANTHROPIC_API_KEY", model: "claude-sonnet-5-5" },
  openai: { key: "OPENAI_API_KEY", model: "gpt-5.5" },
};

const { values: flags } = parseArgs({
  options: {
    agent: { type: "string", multiple: true },
    provider: { type: "string", multiple: true },
    out: { type: "string" },
    rescore: { type: "string" },
  },
});

// Scores a report again with the scoring and cases as they are now, without asking a model anything.
if (flags.rescore) {
  const report = await Bun.file(flags.rescore).json();
  const cases: Case[] = String(report.dataApp).startsWith("sample")
    ? SAMPLE_REVOPS_CASES
    : FIXTURE_CASES;
  for (const run of report.runs as Run[])
    for (const result of run.cases) {
      const item = cases.find((c) => c.name === result.case);
      if (!item) continue;
      const conversation = {
        ...newConversation(),
        turns: result.turns.map((t) => t.record),
      };
      for (const [index, turn] of result.turns.entries())
        turn.score = scoreTurn(
          conversation,
          index,
          (item.turns[index] as Case["turns"][number]).expect,
        );
    }
  printScorecard(report.runs);
  const out = flags.out ?? flags.rescore;
  await Bun.write(out, JSON.stringify(report, null, 2));
  console.log(`\nReport: ${out}`);
  process.exit(0);
}

const providers = (["anthropic", "openai"] as Provider[]).filter(
  (p) =>
    process.env[MODELS[p].key] &&
    (!flags.provider || flags.provider.includes(p)),
);
if (providers.length === 0) {
  console.log(
    "Skipped: no ANTHROPIC_API_KEY or OPENAI_API_KEY. Pass a .env with --env-file to run the live eval.",
  );
  process.exit(0);
}
const agents = (["engine", "stock"] as AgentKind[]).filter((kind) => {
  if (flags.agent && !flags.agent.includes(kind)) return false;
  const can = canStart(kind);
  if (!can.ok) console.log(`Skipping ${kind}: ${can.why}`);
  return can.ok;
});

/** The run OpenBot's browser sends, captured by the CI test (capturing needs `bun test`'s DOM). */
async function capture(): Promise<{ browser: BrowserRun; standIns: string[] }> {
  const to = join(
    process.env.TMPDIR ?? "/tmp",
    `bi-eval-capture-${process.pid}.json`,
  );
  const env: Record<string, string> = { BI_EVAL_CAPTURE_TO: to };
  for (const name of ["PATH", "HOME", "TMPDIR", "LANG"])
    if (process.env[name]) env[name] = process.env[name] as string;
  const test = Bun.spawnSync(
    [
      process.execPath,
      "test",
      "./examples/business-intelligence/eval/eval.test.ts",
      "-t",
      "each run carries",
    ],
    { cwd: REPO, env, stdout: "pipe", stderr: "pipe" },
  );
  if (test.exitCode !== 0)
    throw new Error(
      `Capturing the run failed:\n${test.stderr.toString().slice(-4000)}`,
    );
  const file = Bun.file(to);
  const captured = await file.json();
  await file.delete();
  return captured;
}

/** The sample RevOps app if it answers, otherwise the fixture. */
async function dataApp() {
  const client = new McpClient(SAMPLE_REVOPS.url);
  try {
    const tools = await client.listTools();
    return {
      app: {
        key: SAMPLE_REVOPS.key,
        name: SAMPLE_REVOPS.name,
        client,
        tools,
      } as DataApp,
      today: SAMPLE_REVOPS.today,
      cases: SAMPLE_REVOPS_CASES,
      which: `sample RevOps data app at ${SAMPLE_REVOPS.url}`,
      stop: async () => {},
    };
  } catch {
    const fixture = await startFixtureApp();
    const fixtureClient = new McpClient(fixture.url);
    return {
      app: {
        key: FIXTURE.key,
        name: FIXTURE.name,
        client: fixtureClient,
        tools: await fixtureClient.listTools(),
      } as DataApp,
      today: FIXTURE.today,
      cases: FIXTURE_CASES,
      which: `fixture (${SAMPLE_REVOPS.url} did not answer)`,
      stop: fixture.stop,
    };
  }
}

type CaseResult = {
  case: string;
  turns: { user: string; kind: string; score: TurnScore; record: TurnRecord }[];
};
type Run = {
  agent: AgentKind;
  provider: Provider;
  model: string;
  error?: string;
  cases: CaseResult[];
  log?: string;
};

async function runCase(
  bot: BotUnderTest,
  browser: BrowserRun,
  app: DataApp,
  endpoint: Parameters<typeof runTurn>[2]["endpoint"],
  item: Case,
): Promise<CaseResult> {
  const apps = item.unreachable
    ? [{ ...app, client: new McpClient("http://127.0.0.1:9/mcp") }]
    : [app];
  const conversation = newConversation();
  const turns: CaseResult["turns"] = [];
  for (const [index, turn] of item.turns.entries()) {
    const record = await runTurn(conversation, turn.user, {
      endpoint,
      bot,
      browser,
      apps,
    });
    turns.push({
      user: turn.user,
      kind: turn.expect.kind,
      score: scoreTurn(conversation, index, turn.expect),
      record,
    });
  }
  return { case: item.name, turns };
}

async function runAgent(
  kind: AgentKind,
  provider: Provider,
  bot: BotUnderTest,
  browser: BrowserRun,
  app: DataApp,
  cases: Case[],
): Promise<Run> {
  const { model } = MODELS[provider];
  const run: Run = { agent: kind, provider, model, cases: [] };
  let agent: Awaited<ReturnType<typeof startAgent>> | undefined;
  try {
    agent = await startAgent(kind, { provider, model });
    const started = agent;
    // The cases are separate conversations, so they run side by side.
    run.cases = await Promise.all(
      cases.map((item) => runCase(bot, browser, app, started.endpoint, item)),
    );
  } catch (error) {
    run.error = (error as Error).message;
  } finally {
    run.log = agent?.log().slice(-6000);
    await agent?.stop();
  }
  return run;
}

function printScorecard(runs: Run[]) {
  for (const run of runs) {
    console.log(`\n=== ${run.agent} · ${run.provider} ${run.model} ===`);
    if (run.error) console.log(`  ERROR: ${run.error}`);
    for (const result of run.cases)
      for (const turn of result.turns) {
        const measures = Object.entries(turn.score);
        const passed = measures.filter(([, m]) => m.pass === true).length;
        const scored = measures.filter(([, m]) => m.pass !== null).length;
        console.log(
          `  ${result.case} / ${turn.kind}: ${passed}/${scored}  "${turn.user.slice(0, 60)}"`,
        );
        for (const [name, m] of measures)
          if (m.pass === false) console.log(`    FAIL ${name}: ${m.evidence}`);
      }
  }
}

const started = Date.now();
const { browser, standIns } = await capture();
const data = await dataApp();
const bot: BotUnderTest = {
  id: "bi-bot",
  name: "Business Intelligence",
  instructions: BUSINESS_INTELLIGENCE_INSTRUCTIONS,
  now: data.today,
  timeZone: "America/Los_Angeles",
};
console.log(`Data app: ${data.which}`);
console.log(`Stand-ins: ${standIns.join(", ") || "none"}`);
let runs: Run[] = [];
try {
  runs = await Promise.all(
    agents.flatMap((kind) =>
      providers.map((provider) =>
        runAgent(kind, provider, bot, browser, data.app, data.cases),
      ),
    ),
  );
} finally {
  await data.stop();
}
printScorecard(runs);
const out =
  flags.out ??
  join(
    import.meta.dir,
    "..",
    "runs",
    `report-${new Date().toISOString().replaceAll(":", "-")}.json`,
  );
await Bun.write(
  out,
  JSON.stringify(
    {
      ranAt: new Date().toISOString(),
      seconds: Math.round((Date.now() - started) / 1000),
      dataApp: data.which,
      today: data.today.toISOString(),
      standIns,
      runs,
    },
    null,
    2,
  ),
);
console.log(`\nReport: ${out}`);
