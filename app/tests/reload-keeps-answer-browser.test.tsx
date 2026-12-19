import { isPhoenixFrame } from "./phoenix-frame";
import { afterAll, beforeAll, describe, expect } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import { personBody } from "./accounts-api";
import { approvalInboxResponse } from "./approvals-api";
import { botGrantsBody } from "./bot-grants-api";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { test } from "./renderer-crash";
import { browserBuild } from "./browser-bundle";

/**
 * A conversation reloaded a moment after its Bot answered an approved change keeps the answer, in a
 * real browser. The same race as reload-keeps-answer.test.tsx, found by the stock AG-UI approval
 * journey: the page joins its thread twice as it opens (StrictMode, in development), the sidebar's
 * list arrives and reads the store before the second join has replayed anything, and that join's
 * replay is cut at its deadline after the thread's first run. The answer was on screen for half a
 * second, then gone.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/reload-keeps-answer-browser.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> the page is saved as reload-keeps-answer-<load>-<engine>.png.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((engine) => engine.trim())
  .filter((engine) => engine === "chromium" || engine === "webkit") as (
  | "chromium"
  | "webkit"
)[];

const ORGANIZATION = "/api/v2/organizations/default";
const THREAD = "seed-thread";
const TOPIC = `thread:${THREAD}`;
const ASKED =
  "Place an order at the Fernhill Seed Shop for 2 packets of Moonglow tomato, then tell me the order number.";
const ORDER_NUMBER = "FS-61907";
const ANSWER = `I placed the order for 2 packets of Moonglow tomato. The order number is ${ORDER_NUMBER}.`;
const TOOL = "mcp__fernhill-seed-shop__place_seed_order";
const ARGS = JSON.stringify({ variety: "Moonglow tomato", packets: 2 });

const user = { id: "asked", role: "user", content: ASKED };
const step = {
  id: "step",
  role: "assistant",
  content: "",
  toolCalls: [
    {
      id: "call-1",
      type: "function",
      function: { name: TOOL, arguments: ARGS },
    },
  ],
};
const granted = {
  id: "granted-tools:seed-bot",
  role: "system",
  content: "You can use these apps for the person you are working with.",
};
const result = {
  id: "approval:request-1",
  role: "tool",
  toolCallId: "call-1",
  content: "Ran: the app made this change. Do not make it again.",
};
const answer = { id: "answer", role: "assistant", content: ANSWER };

function event(run: string, seq: number, fields: Record<string, unknown>) {
  return {
    ...fields,
    threadId: THREAD,
    thread_id: THREAD,
    runId: run,
    run_id: run,
    metadata: { cpki_event_id: `${run}-${seq}`, cpki_event_seq: seq },
  };
}
/** The run that asked for the change and stopped for approval. */
const FIRST_RUN = [
  event("run-1", 1, {
    type: "RUN_STARTED",
    input: { threadId: THREAD, runId: "run-1", messages: [user] },
  }),
  event("run-1", 2, {
    type: "TOOL_CALL_START",
    toolCallId: "call-1",
    toolCallName: TOOL,
    parentMessageId: "step",
  }),
  event("run-1", 3, {
    type: "TOOL_CALL_ARGS",
    toolCallId: "call-1",
    delta: ARGS,
  }),
  event("run-1", 4, { type: "TOOL_CALL_END", toolCallId: "call-1" }),
  event("run-1", 5, {
    type: "MESSAGES_SNAPSHOT",
    messages: [granted, user, step],
  }),
  event("run-1", 6, { type: "RUN_FINISHED" }),
];
/** The run after Allow once: the change made, and the answer. */
const SECOND_RUN = [
  event("run-2", 1, {
    type: "RUN_STARTED",
    input: { threadId: THREAD, runId: "run-2", messages: [granted, result] },
  }),
  event("run-2", 2, {
    type: "TEXT_MESSAGE_START",
    messageId: "answer",
    role: "assistant",
  }),
  event("run-2", 3, {
    type: "TEXT_MESSAGE_CONTENT",
    messageId: "answer",
    delta: ANSWER,
  }),
  event("run-2", 4, { type: "TEXT_MESSAGE_END", messageId: "answer" }),
  event("run-2", 5, {
    type: "MESSAGES_SNAPSHOT",
    messages: [granted, user, step, result, answer],
  }),
  event("run-2", 6, { type: "RUN_FINISHED" }),
];

const BOT = {
  ...getGetBotResponseMock().bot,
  id: "seed-bot",
  name: "Fernhill Scout",
  mine: true,
  canManage: true,
  systemOwned: false,
  visibility: "private" as const,
  hidden: false,
  builtIn: false,
  endpoint: null,
  framework: "LangChain",
};

let port = 0;
let server: ReturnType<typeof Bun.serve> | undefined;
const sleep = (milliseconds: number) =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

function answerApi(path: string): Response | undefined {
  const json = (body: unknown, status = 200) => Response.json(body, { status });
  if (path === "/api/copilotkit/info")
    return json({
      version: "fixture",
      agents: { "seed-bot": { description: "Fixture", capabilities: {} } },
      mode: "intelligence",
      intelligence: { wsUrl: `ws://127.0.0.1:${port}/client` },
      telemetryDisabled: true,
    });
  if (/\/agent\/seed-bot\/connect$/.test(path))
    return json({
      threadId: THREAD,
      runId: null,
      joinToken: "join-token",
      realtime: { clientUrl: `ws://127.0.0.1:${port}/client`, topic: TOPIC },
    });
  if (/\/conversations\/[^/]+\/join-tokens$/.test(path))
    return json(
      {
        joinToken: "join-token",
        expiresAt: new Date(Date.now() + 30_000).toISOString(),
        threadId: THREAD,
        runId: null,
        realtime: { clientUrl: `ws://127.0.0.1:${port}/client`, topic: TOPIC },
      },
      201,
    );
  if (path === `${ORGANIZATION}/bots`)
    return json({ bots: [BOT], nextCursor: null });
  if (/\/bots\/[^/]+\/grants$/.test(path)) return json(botGrantsBody());
  if (/\/bots\/[^/]+\/components$/.test(path))
    return json({ components: [], nextCursor: null });
  if (/\/bots\/[^/]+$/.test(path)) return json({ bot: BOT });
  if (path === `${ORGANIZATION}/people/me/capabilities`)
    return json({ capabilities: {}, enforced: false });
  if (path === `${ORGANIZATION}/people/me`)
    return json({
      person: personBody({
        id: "dana",
        name: "Dana Reyes",
        email: "dana.reyes@northwind.example",
        role: "admin",
      }),
      openbotVersion: "v1.2.4",
    });
  if (path === `${ORGANIZATION}/deployment`)
    return json({
      generativeUi: true,
      selfHostBanner: false,
      localEvaluation: false,
      edition: "team",
      authProviders: [],
      ssoConfigured: false,
      ssoRequired: false,
    });
  const approvals = approvalInboxResponse(path, {
    enabled: true,
    requests: [],
    rules: [],
    teamRules: [],
    questions: [],
  });
  if (approvals) return approvals;
  if (/\/conversations\/[^/]+\/(activity|signal-busy|mark-read)$/.test(path))
    return new Response(null, { status: 204 });
  if (/\/conversations\/[^/]+\/voice-sessions$/.test(path))
    return json({ sessions: [], nextCursor: null });
  if (/\/threads\/[^/]+\/messages$/.test(path))
    return json({ messages: [user, step, granted, result, answer] });
  return undefined;
}

/**
 * What the gateway sends a join of the thread: the first run a moment later, and the second only
 * after the join's deadline, as a replay running slow does.
 */
async function replay(send: (name: string, payload: unknown) => void) {
  await sleep(400);
  for (const one of FIRST_RUN) send("ag_ui_event", one);
  await sleep(2_500);
  for (const one of SECOND_RUN) send("ag_ui_event", one);
  send("replay_complete", { latestEventId: "run-2-6" });
  send("stream_idle", { latestEventId: "run-2-6" });
}

/** The fixture, bundled for the browser in development, where StrictMode runs effects twice. */
async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "reload-keeps-answer.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("development") },
    plugins: [
      {
        name: "no-marks",
        setup(build) {
          build.onResolve({ filter: /^@\/lib\/marks$/ }, () => ({
            path: "marks",
            namespace: "no-marks",
          }));
          build.onLoad({ filter: /.*/, namespace: "no-marks" }, () => ({
            contents: "export const markFor = () => null;",
            loader: "js",
          }));
        },
      },
    ],
  });
  if (!built.success) throw new AggregateError(built.logs, "bundle failed");
  const script = built.outputs.find((output) => output.kind === "entry-point");
  if (!script) throw new Error("bundle has no entry point");
  return script.text();
}

let script = "";
const browsers = new Map<string, Browser>();

function reply(url: URL): Response {
  if (url.pathname === "/conversation.js")
    return new Response(script, {
      headers: { "content-type": "text/javascript" },
    });
  if (url.pathname.startsWith("/api/"))
    return (
      answerApi(url.pathname) ??
      Response.json({ detail: "Not found." }, { status: 404 })
    );
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="/conversation.js"></script></body></html>`,
    { headers: { "content-type": "text/html" } },
  );
}

beforeAll(async () => {
  if (!asked) return;
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request, bun) {
      if (request.headers.get("upgrade") === "websocket")
        return bun.upgrade(request, { data: {} })
          ? undefined
          : new Response("upgrade failed", { status: 400 });
      return reply(new URL(request.url));
    },
    websocket: {
      message(socket, message) {
        if (!isPhoenixFrame(message)) return;
        const [joinRef, ref, topic, name] = JSON.parse(String(message)) as [
          string | null,
          string | null,
          string,
          string,
          unknown,
        ];
        socket.send(
          JSON.stringify([
            joinRef,
            ref,
            topic,
            "phx_reply",
            { status: "ok", response: {} },
          ]),
        );
        if (name !== "phx_join" || topic !== TOPIC) return;
        void replay((event, payload) => {
          if (socket.readyState === 1)
            socket.send(JSON.stringify([joinRef, null, topic, event, payload]));
        });
      },
    },
  });
  port = server.port ?? 0;
  script = await bundle();
  const playwright = await import("playwright-core");
  for (const engine of engines) {
    const type: BrowserType = playwright[engine];
    browsers.set(
      engine,
      // The CI job installs full Chromium without the headless shell.
      await type.launch(engine === "chromium" ? { channel: "chromium" } : {}),
    );
  }
}, 120_000);

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
  server?.stop(true);
}, BROWSER_TEARDOWN_MS);

/** The conversation's words as drawn. */
async function words(page: Page): Promise<string> {
  return (await page.locator("main").innerText()).replace(/\s+/g, " ");
}

async function shoot(page: Page, load: string, engine: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({
    path: join(shots, `reload-keeps-answer-${load}-${engine}.png`),
  });
}

describe.skipIf(!asked)(
  "a conversation reloaded a moment after its Bot answered",
  () => {
    for (const engine of engines)
      test(`keeps the answer, in ${engine}`, async () => {
        const browser = browsers.get(engine);
        if (!browser) throw new Error(`no ${engine}`);
        const page = await browser.newPage({
          viewport: { width: 1280, height: 800 },
          reducedMotion: "reduce",
        });
        page.on("pageerror", (error) => console.error(error));
        try {
          for (const load of ["opened", "reloaded"]) {
            if (load === "opened") await page.goto(`http://127.0.0.1:${port}/`);
            else await page.reload();
            // Past the join's deadline and the reads after it, the answer is there, and stays.
            await page
              .getByText(ORDER_NUMBER)
              .first()
              .waitFor({ timeout: 15_000 });
            await sleep(5_000);
            await shoot(page, load, engine);
            const shown = await words(page);
            console.log(`[${engine}, ${load}] ${shown.slice(0, 240)}`);
            expect(shown).toContain(ORDER_NUMBER);
            expect(shown).toContain(ASKED);
          }
        } finally {
          await page.close();
        }
      }, 90_000);
  },
);
