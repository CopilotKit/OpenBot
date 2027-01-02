import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { getGetBotDelegationResponseMock } from "@/lib/api/generated/agents/agents.msw";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import { RUN_ENDED_UNHEARD } from "@/lib/copilot/quiet-run";
import { MAY_HAVE_STARTED } from "@/lib/copilot/stopped-turn";
import { FIRST_MODEL_CALL } from "../../shared/tests/run-work-cases";
import { expectSettled } from "../../tests/support/settled-read";
import { endWaitsAfterAll } from "../../tests/support/wait-until";
import { personBody } from "./accounts-api";
import { botGrantsBody } from "./bot-grants-api";
import { browserBuild } from "./browser-bundle";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { addStyle } from "./page-style";
import { test } from "./renderer-crash";

/**
 * A turn that ended in an error says so, with Continue, however the person comes back to it: in a
 * real browser, with the real conversation, against a real HTTP server on this machine that answers
 * at the API's and the runtime's addresses.
 *
 * FOUND ON OPENBOT CLOUD, 2026-12-04. A person asked a Bot on GPT-6.2 Sol to check his calendar and
 * draft two messages. It said what it would do, took fifteen steps, said "I'll check options for
 * both days so the drafts are clear.", took five more, and then its model's stream broke: the run
 * ended with a RUN_ERROR two minutes in. He had gone to start another conversation meanwhile, on
 * his phone. When he came back the conversation ended on the Bot's promise, with no notice, no
 * Continue and nothing working: "bot says it will do additional work, but actually, it stopped
 * doing work. It just got stuck there." He typed "Still running?" to find out.
 *
 * The RUN_ERROR is not in the thread's stored messages, only in the run's events. The agent kept for
 * the conversation heard it, but a failure was said again only from a join that finished, and the
 * join that resumed the thread took longer than its deadline (1.5 s, on a phone), so the
 * conversation came back with nothing said. A reload on a slow link was the same, with no agent
 * kept to have heard anything: the server now names the thread's last run and how it ended in the
 * conversation's run status (`lastRun`), so a last run that failed is said there too.
 *
 * Most of each test is waiting: for a run to break while the person is elsewhere, and for a notice
 * that may still come (`settled`). So each test has a thread and a server of its own (`stage`), and
 * they wait side by side: one after another they took 2.8 minutes, past the 2.5 a file may take
 * (scripts/browser-timings.ts, MAX_FILE_MINUTES).
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/stopped-turn-return-browser.test.tsx
 *
 * Chromium by default. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With OPENBOT_APP_SHOTS=<dir>
 * each step is saved as stopped-turn-return-<case>-<step>-<engine>-<theme>-<width>.png.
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

const APP = join(import.meta.dir, "..");
const ORGANIZATION = "/api/v2/organizations/default";
const BOT_ID = "general-assistant";
const CONVERSATION = "launch-conversation";
const BOT_PATH = `${ORGANIZATION}/bots/${BOT_ID}`;
const HERE = `/channel/${CONVERSATION}`;

const ASKED =
  "Do I have any time to speak to Eli tomorrow? Draft the messages here first; don't send anything.";
const PROMISE =
  "I found the Ely invite and the flight conflict. I'll check options for both days so the drafts are clear.";
const TOOL = "GOOGLECALENDAR_FREE_BUSY_QUERY";

/** The server's sentence for a model connection that dropped part way (provider-refusal.ts). */
const DROPPED = "The connection to OpenAI dropped. Ask the Bot to carry on.";

/** Its sentence for a request the provider refuses every time (provider-refusal.ts). */
const REFUSED =
  "Claude couldn't read this conversation. Start a new conversation to keep going.";
/** And for a model that declined to answer. */
const DECLINED = "Claude declined to answer this.";

const BOT = {
  ...getGetBotResponseMock().bot,
  id: BOT_ID,
  name: "General Assistant",
  mine: true,
  canManage: true,
  systemOwned: false,
  visibility: "private" as const,
};
const DELEGATION = { ...getGetBotDelegationResponseMock(), botId: BOT_ID };

/**
 * What the runtime keeps of the thread (every run's events, and the messages said), the sentence
 * the next run ends with, how long a join waits before its replay starts, and how long a run works
 * before its model's stream breaks.
 */
type Scene = {
  runs: number;
  recorded: unknown[];
  stored: unknown[];
  /** The sentence the run fails with, or null for a run the person stopped. */
  ending: string | null;
  replayAfterMs: number;
  breaksAfterMs: number;
  /** Whether the server names the thread's last run in its run status (`lastRun`), as one from 1.2.12 does. */
  saysLastRun: boolean;
  /** Whether it says why a run failed (getConversationRun's `failure`), as one from 1.3.3 does. */
  saysWhy: boolean;
  /** What the run's RUN_ERROR says of its refusal (`metadata.refusalKind`), if anything. */
  refusalKind: string | null;
  /** The last run, as the server keeps it. */
  last: { id: string; outcome: "failed" | "cancelled" | "succeeded" } | null;
  /** The run going as the page opens, of which nothing but its start is heard before Stop. */
  opening: Opening | null;
  /** Whether the next run finishes, rather than ending in `ending`. */
  finishes: boolean;
  /**
   * Whether the run ends as soon as it begins, before it does anything: in `ending`, or, where it
   * `finishes`, with the Bot's one-line answer (`ANSWERED`).
   */
  atOnce: boolean;
  /** What a run `atOnce` says before it fails, with nothing of it on screen. */
  first: readonly unknown[];
  /** Holds every join's replay back until it resolves, as a slow link does. */
  replayHeld: PromiseWithResolvers<void> | null;
  /** The joins asked for while `replayHeld` was set, in order, and whether each is over or let go. */
  heldJoins: { over: boolean }[];
  /** How many joins from now are answered with a server error, bringing none of the run's events. */
  joinsFailing: number;
};
/**
 * A step of the Bot's own, as one connected over AG-UI does its work inside one with nothing on
 * screen: it may have started on the work.
 */
const OWN_STEP = [
  { type: "STEP_STARTED", stepName: "assistant" },
  { type: "STEP_FINISHED", stepName: "assistant" },
];
/** A conversation opened while its Bot works: what was asked, Stop, and its history, held back. */
type Opening = {
  runId: string;
  going: boolean;
  stopped: PromiseWithResolvers<void>;
  history: PromiseWithResolvers<void>;
  /** The thread so far, which a join brings before what the run says; null while it is held back. */
  thread: readonly unknown[] | null;
  /** What the run says as it ends, where it isn't stopped. */
  says: readonly unknown[];
};
const opened = (): Opening => ({
  runId: "run-going",
  going: true,
  stopped: Promise.withResolvers<void>(),
  history: Promise.withResolvers<void>(),
  thread: null,
  says: [],
});
const fresh = (over: Partial<Scene> = {}): Scene => ({
  runs: 0,
  recorded: [],
  stored: [],
  ending: DROPPED,
  replayAfterMs: 0,
  breaksAfterMs: 0,
  saysLastRun: true,
  saysWhy: true,
  refusalKind: null,
  last: null,
  opening: null,
  finishes: false,
  atOnce: false,
  first: [],
  replayHeld: null,
  heldJoins: [],
  joinsFailing: 0,
  ...over,
});

/** The Bot's answer to a run that `finishes` `atOnce`. */
const ANSWERED = "You're free 10:00-10:30 and 13:00-13:30 tomorrow.";

const json = (body: unknown, status = 200) =>
  Response.json(body, {
    status,
    headers: { "cache-control": "private, no-store" },
  });
const frame = (event: unknown) => `data: ${JSON.stringify(event)}\n\n`;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A stream of events, the first `at` of them at once and the rest after `ms`. */
function stream(events: unknown[], at: number, ms: number): Response {
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream({
      async start(controller) {
        controller.enqueue(
          encoder.encode(events.slice(0, at).map(frame).join("")),
        );
        if (ms > 0) await sleep(ms);
        controller.enqueue(
          encoder.encode(events.slice(at).map(frame).join("")),
        );
        controller.close();
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );
}

/** The join of a conversation whose run is going: its start, and nothing more until it is stopped. */
function joinGoing(opening: Opening): Response {
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream({
      async start(controller) {
        controller.enqueue(
          encoder.encode(
            frame({
              type: "RUN_STARTED",
              threadId: "launch-thread",
              runId: opening.runId,
            }),
          ),
        );
        if (opening.thread)
          controller.enqueue(
            encoder.encode(
              frame({ type: "MESSAGES_SNAPSHOT", messages: opening.thread }),
            ),
          );
        await opening.stopped.promise;
        // Gone already where the page let go of the join as it stopped the run.
        try {
          controller.enqueue(encoder.encode(opening.says.map(frame).join("")));
          controller.close();
        } catch {}
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );
}

/**
 * The Bot's run: it says what it will do, takes a step, says what it found and what it will do
 * next, starts its next step, and its model's stream breaks, so the run ends in the scene's
 * sentence. Recorded as the runtime records it, for the join to replay.
 */
function run(
  scene: Scene,
  input: {
    threadId: string;
    runId: string;
    messages: { id: string; role: string }[];
  },
): Response {
  scene.runs += 1;
  const { threadId, runId } = input;
  if (scene.atOnce) {
    // The runtime keeps a message once by its id (`persistedInputMessages`), whatever the run comes to.
    const seen = new Set(
      scene.stored.map((message) => (message as { id: string }).id),
    );
    const asked = input.messages.filter(
      (message) => message.role === "user" && !seen.has(message.id),
    );
    const reply = `answer-${runId}`;
    const events = [
      { type: "RUN_STARTED", threadId, runId },
      ...(scene.finishes
        ? [
            { type: "TEXT_MESSAGE_START", messageId: reply, role: "assistant" },
            { type: "TEXT_MESSAGE_CONTENT", messageId: reply, delta: ANSWERED },
            { type: "TEXT_MESSAGE_END", messageId: reply },
            { type: "RUN_FINISHED", threadId, runId },
          ]
        : [
            ...scene.first,
            {
              type: "RUN_ERROR",
              message: scene.ending,
              ...(scene.refusalKind
                ? { metadata: { refusalKind: scene.refusalKind } }
                : {}),
            },
          ]),
    ];
    scene.recorded.push(...events);
    scene.last = {
      id: runId,
      outcome: scene.finishes ? "succeeded" : "failed",
    };
    scene.stored = [
      ...scene.stored,
      ...asked,
      ...(scene.finishes
        ? [{ id: reply, role: "assistant", content: ANSWERED }]
        : []),
    ];
    return stream(events, events.length, 0);
  }
  const opening = `opening-${runId}`;
  const promise = `promise-${runId}`;
  const step = `step-${runId}`;
  const call = `call-${runId}`;
  const next = `call-next-${runId}`;
  const events = [
    { type: "RUN_STARTED", threadId, runId },
    { type: "TEXT_MESSAGE_START", messageId: opening, role: "assistant" },
    {
      type: "TEXT_MESSAGE_CONTENT",
      messageId: opening,
      delta: "I'll check your calendar, then draft the messages here.",
    },
    { type: "TEXT_MESSAGE_END", messageId: opening },
    {
      type: "TOOL_CALL_START",
      toolCallId: call,
      toolCallName: TOOL,
      parentMessageId: step,
    },
    { type: "TOOL_CALL_ARGS", toolCallId: call, delta: '{"day":"Friday"}' },
    { type: "TOOL_CALL_END", toolCallId: call },
    {
      type: "TOOL_CALL_RESULT",
      messageId: `result-${runId}`,
      toolCallId: call,
      content: "Busy 14:00-15:00 (Ely), flight 14:03.",
    },
    { type: "TEXT_MESSAGE_START", messageId: promise, role: "assistant" },
    { type: "TEXT_MESSAGE_CONTENT", messageId: promise, delta: PROMISE },
    { type: "TEXT_MESSAGE_END", messageId: promise },
    {
      type: "TOOL_CALL_START",
      toolCallId: next,
      toolCallName: TOOL,
      parentMessageId: `next-${runId}`,
    },
    { type: "TOOL_CALL_ARGS", toolCallId: next, delta: '{"day":"Saturday"}' },
    { type: "TOOL_CALL_END", toolCallId: next },
    {
      type: "TOOL_CALL_RESULT",
      messageId: `result-next-${runId}`,
      toolCallId: next,
      content: "Free 10:00-10:30 and 13:00-13:30.",
    },
    scene.finishes
      ? { type: "RUN_FINISHED", threadId, runId }
      : scene.ending === null
        ? {
            type: "RUN_FINISHED",
            threadId,
            runId,
            outcome: { type: "cancelled" },
          }
        : {
            type: "RUN_ERROR",
            message: scene.ending,
            ...(scene.refusalKind
              ? { metadata: { refusalKind: scene.refusalKind } }
              : {}),
          },
  ];
  scene.recorded.push(...events);
  scene.last = {
    id: runId,
    outcome: scene.finishes
      ? "succeeded"
      : scene.ending === null
        ? "cancelled"
        : "failed",
  };
  const known = new Set(
    scene.stored.map((message) => (message as { id: string }).id),
  );
  scene.stored = [
    ...scene.stored,
    ...input.messages.filter(
      (message) => message.role === "user" && !known.has(message.id),
    ),
    {
      id: opening,
      role: "assistant",
      content: "I'll check your calendar, then draft the messages here.",
    },
    {
      id: step,
      role: "assistant",
      content: "",
      toolCalls: [
        {
          id: call,
          type: "function",
          function: { name: TOOL, arguments: '{"day":"Friday"}' },
        },
      ],
    },
    {
      id: `result-${runId}`,
      role: "tool",
      toolCallId: call,
      content: "Busy 14:00-15:00 (Ely), flight 14:03.",
    },
    { id: promise, role: "assistant", content: PROMISE },
    {
      id: `next-${runId}`,
      role: "assistant",
      content: "",
      toolCalls: [
        {
          id: next,
          type: "function",
          function: { name: TOOL, arguments: '{"day":"Saturday"}' },
        },
      ],
    },
    {
      id: `result-next-${runId}`,
      role: "tool",
      toolCallId: next,
      content: "Free 10:00-10:30 and 13:00-13:30.",
    },
  ];
  // Everything up to the promise at once; the rest, and the break, once the run has worked a while.
  return stream(events, 11, scene.breaksAfterMs);
}

/** What the server answers at the API's and the runtime's addresses. */
async function answer(
  scene: Scene,
  request: Request,
): Promise<Response | undefined> {
  const path = new URL(request.url).pathname;
  if (path === "/api/copilotkit/info")
    return json({
      version: "fixture",
      agents: { [BOT_ID]: { description: "Fixture", capabilities: {} } },
      mode: "sse",
      telemetryDisabled: true,
    });
  // Joining the thread replays every run's events, as the runtime's runners do: here as slowly
  // as the scene says, as a long thread's replay reaches a phone.
  if (path.endsWith("/connect")) {
    if (scene.joinsFailing > 0) {
      scene.joinsFailing -= 1;
      return json({ error: "Bad gateway" }, 502);
    }
    if (scene.opening?.going) return joinGoing(scene.opening);
    if (scene.replayAfterMs > 0) await sleep(scene.replayAfterMs);
    if (scene.replayHeld) {
      const gone = Promise.withResolvers<void>();
      request.signal.addEventListener("abort", () => gone.resolve());
      const join = { over: false };
      scene.heldJoins.push(join);
      await Promise.race([scene.replayHeld.promise, gone.promise]);
      join.over = true;
    }
    return stream(scene.recorded, scene.recorded.length, 0);
  }
  if (path.endsWith("/run")) return run(scene, await request.json());
  if (path.startsWith(`${ORGANIZATION}/people/me/approval-modes/`))
    return json({ asksEveryStep: false });
  if (/\/agent\/[^/]+\/stop\//.test(path)) {
    if (scene.opening) {
      scene.opening.going = false;
      scene.last = { id: scene.opening.runId, outcome: "cancelled" };
      scene.opening.stopped.resolve();
    }
    return json({ stopped: true });
  }
  if (path === `${BOT_PATH}/delegation`) return json(DELEGATION);
  if (path === BOT_PATH) return json({ bot: BOT });
  if (path === `${ORGANIZATION}/bots`)
    return json({ bots: [BOT], nextCursor: null });
  if (path === `${BOT_PATH}/grants`) return json(botGrantsBody());
  if (path === `${BOT_PATH}/components`)
    return json({ components: [], nextCursor: null });
  if (path === `${ORGANIZATION}/people/me/capabilities`)
    return json({ capabilities: {}, enforced: false });
  if (path === `${ORGANIZATION}/people/me`)
    return json({
      person: personBody({
        id: "atlas",
        name: "Ari Atlas",
        email: "ari.atlas@northwind.example",
        role: "member",
      }),
      openbotVersion: "v1.2.11",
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
  if (/\/conversations\/[^/]+\/(activity|signal-busy|mark-read)$/.test(path))
    return new Response(null, { status: 204 });
  if (/\/conversations\/[^/]+\/voice-sessions$/.test(path))
    return json({ sessions: [], nextCursor: null });
  if (/\/conversations\/[^/]+\/refused-turns$/.test(path))
    return json({ refusedTurns: [], nextCursor: null });
  if (/\/conversations\/[^/]+\/work$/.test(path)) return json({ work: [] });
  // No run going in the conversation, but for one it was opened during.
  if (
    request.method === "GET" &&
    path === `${ORGANIZATION}/conversations/${CONVERSATION}/run-status`
  )
    return json({
      runId: scene.opening?.going ? scene.opening.runId : null,
      // The thread's last run and how it ended, from a server that says it.
      ...(scene.saysLastRun
        ? {
            lastRun: scene.last
              ? { ...scene.last, endedAt: new Date().toISOString() }
              : null,
          }
        : {}),
    });
  // How each run ended, as the server keeps it.
  const ran = path.match(
    new RegExp(`^${ORGANIZATION}/conversations/${CONVERSATION}/runs/([^/]+)$`),
  );
  if (ran)
    return json({
      run: {
        id: decodeURIComponent(ran[1] ?? ""),
        outcome: scene.last?.outcome ?? "failed",
        endedAt: new Date().toISOString(),
        // Why it failed, from a server that says it.
        ...(scene.saysWhy && scene.last?.outcome === "failed"
          ? { failure: { message: scene.ending, code: scene.refusalKind } }
          : {}),
      },
    });
  if (/\/threads\/[^/]+\/messages$/.test(path)) {
    await scene.opening?.history.promise;
    return json({ messages: scene.stored });
  }
  return undefined;
}

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "stopped-turn-return.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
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

function packageDir(name: string): string {
  const dir = [
    join(APP, "node_modules", name),
    join(APP, "..", "node_modules", name),
  ].find(existsSync);
  if (!dir) throw new Error(`no package ${name}`);
  return dir;
}

function packageStylesheet(id: string): string {
  const parts = id.split("/");
  const name = id.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
  const dir = packageDir(name);
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const subpath = `.${id.slice(name.length)}`;
  const entry = pkg.exports?.[subpath];
  const file =
    typeof entry === "string"
      ? entry
      : (entry?.style ?? entry?.default ?? pkg.main ?? "index.css");
  return join(dir, file);
}

/** The app's stylesheet, built by Tailwind for these classes, as the app's build does. */
async function stylesheet(classes: string[]): Promise<string> {
  const tailwind = dirname(Bun.resolveSync("tailwindcss/package.json", APP));
  const entry = join(APP, "src", "styles.css");
  const compiler = await compile(readFileSync(entry, "utf8"), {
    base: dirname(entry),
    loadStylesheet: async (id, base) => {
      const path =
        id === "tailwindcss"
          ? join(tailwind, "index.css")
          : id.startsWith(".")
            ? join(base, id)
            : packageStylesheet(id);
      return { path, base: dirname(path), content: readFileSync(path, "utf8") };
    },
  });
  return compiler.build(classes);
}

const browsers = new Map<string, Browser>();
let script = "";
let inter = "";

/**
 * A test's own thread, and a server of its own answering for it: the page, and the API's and the
 * runtime's addresses. No test reads or resets another's, so they run side by side.
 */
function stage(over: Partial<Scene> = {}) {
  const scene = fresh(over);
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === "/conversation.js")
        return new Response(script, {
          headers: { "content-type": "text/javascript" },
        });
      const font = join(inter, path.split("/").pop() ?? "");
      if (path.startsWith("/files/") && existsSync(font))
        return new Response(Bun.file(font));
      if (path.startsWith("/api/"))
        return (
          (await answer(scene, request)) ?? json({ detail: "Not found." }, 404)
        );
      const theme = new URL(request.url).searchParams.get("theme") ?? "light";
      return new Response(
        `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/conversation.js"></script></body></html>`,
        { headers: { "content-type": "text/html" } },
      );
    },
  });
  return {
    origin: `http://127.0.0.1:${server.port}`,
    scene,
    stop: () => server.stop(true),
  };
}

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  inter = join(packageDir("@fontsource-variable/inter"), "files");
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
}, BROWSER_TEARDOWN_MS);

async function shoot(page: Page, name: string) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await addStyle(page, await stylesheet([...new Set(classes)]));
  await still(page);
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

/** The message box, once the conversation is open and has stopped working. */
async function composer(page: Page) {
  const box = page.getByRole("textbox", { name: "Message" });
  await box.waitFor({ timeout: 15_000 });
  await page
    .getByRole("button", { name: "Stop the Bot" })
    .waitFor({ state: "detached", timeout: 15_000 });
  return box;
}

async function send(page: Page, text: string) {
  const box = await composer(page);
  await box.click();
  await page.keyboard.type(text);
  await page.getByRole("button", { name: "Send message" }).click();
}

const go = (page: Page, to: string) =>
  page.evaluate(
    (path) =>
      (window as unknown as { go: (to: string) => Promise<void> }).go(path),
    to,
  );

/**
 * The conversation, opened and settled: its history is in, nothing is working, and a notice that
 * was coming has come (a join's replay and the reads after it are over).
 */
async function settled(page: Page) {
  await composer(page);
  await page.getByText(PROMISE).first().waitFor({ timeout: 15_000 });
  // Past the join's deadline, its replay, the history read and the server's answer on the run.
  await sleep(4_000);
}

/** The notice under the turn, and its Continue. */
async function notice(page: Page) {
  const stopped = page.getByTestId("transcript-stopped");
  return {
    count: await stopped.count(),
    said:
      (await stopped.count()) > 0
        ? await stopped.getByRole("alert").textContent()
        : null,
    carryOn:
      (await stopped.count()) > 0
        ? await stopped
            .getByRole("button", { name: "Continue", exact: true })
            .count()
        : 0,
  };
}

/** The notice under a turn that was stopped: its kind, its roles, and whether it offers Continue. */
async function quietStop(page: Page) {
  const stopped = page.getByTestId("transcript-stopped");
  const ending = page.getByRole("group", { name: "How the turn ended" });
  return {
    count: await stopped.count(),
    ending:
      (await ending.count()) > 0
        ? await ending.first().getAttribute("data-ending")
        : null,
    statuses: await stopped.getByRole("status").count(),
    alerts: await stopped.getByRole("alert").count(),
    carryOn: await stopped
      .getByRole("button", { name: "Continue", exact: true })
      .count(),
  };
}

describe.concurrent.skipIf(!asked)("a turn that ended in an error", () => {
  endWaitsAfterAll();
  for (const engine of engines)
    for (const theme of ["light", "dark"] as const)
      for (const window of [
        { width: 390, height: 844 },
        { width: 1280, height: 800 },
      ])
        test(`says so with Continue when the person comes back after it failed, the join slow, and after a reload, in ${engine}, ${theme}, ${window.width}px`, async () => {
          // The model's stream breaks three seconds into the run, while the person is elsewhere.
          const { origin, scene, stop } = stage({ breaksAfterMs: 3_000 });
          const browser = browsers.get(engine);
          if (!browser) throw new Error(`no ${engine}`);
          const page = await browser.newPage({
            viewport: window,
            colorScheme: theme,
            reducedMotion: "reduce",
          });
          page.on("pageerror", (error) => console.error(error));
          const name = (step: string) =>
            `stopped-turn-return-${step}-${engine}-${theme}-${window.width}`;
          try {
            await page.goto(`${origin}${HERE}?quietMs=400&theme=${theme}`);
            await send(page, ASKED);
            await page.getByText(PROMISE).first().waitFor({ timeout: 15_000 });

            // The person goes to start another conversation while the Bot works.
            await go(page, "/channel/new");
            await page.getByText("Somewhere else in OpenBot").waitFor();
            await sleep(4_500);

            // And comes back once the run has failed: the long thread replays slowly.
            scene.replayAfterMs = 2_500;
            await go(page, HERE);
            await settled(page);
            await shoot(page, name("1-came-back"));
            expect(await notice(page)).toEqual({
              count: 1,
              said: DROPPED,
              carryOn: 1,
            });

            // Opened again from nothing: the join replays the run's end, and it says the same.
            scene.replayAfterMs = 0;
            await page.goto(`${origin}${HERE}?quietMs=400&theme=${theme}`);
            await settled(page);
            await shoot(page, name("2-reloaded"));
            expect(await notice(page)).toEqual({
              count: 1,
              said: DROPPED,
              carryOn: 1,
            });

            // Opened again from nothing on a slow link, the replay past the join's deadline: the
            // server says the last run failed and why, and the turn says the same again.
            scene.replayAfterMs = 2_500;
            await page.goto(`${origin}${HERE}?quietMs=400&theme=${theme}`);
            await settled(page);
            await shoot(page, name("3-reloaded-slow"));
            expect(await notice(page)).toEqual({
              count: 1,
              said: DROPPED,
              carryOn: 1,
            });
          } finally {
            await page.close();
            await stop();
          }
        }, 120_000);

  /*
   * SEEN IN REAL USE. A run began, then failed before it did anything (a read it could
   * have gone without), and the words went back in the box; sent again, the turn held the message
   * twice. The message stays once, the box stays empty, and the notice's Try again runs the same
   * message again, as ChatGPT's Regenerate does.
   */
  const PROVIDER_FAILED =
    "The model's provider had a problem, so the Bot stopped.";
  for (const engine of engines)
    for (const window of [
      { width: 390, height: 844 },
      { width: 1280, height: 800 },
    ])
      test(`a turn that failed before it did anything keeps its message once with the box empty, and Try again runs it again, in ${engine}, ${window.width}px`, async () => {
        const { origin, scene, stop } = stage({
          atOnce: true,
          ending: PROVIDER_FAILED,
        });
        const browser = browsers.get(engine);
        if (!browser) throw new Error(`no ${engine}`);
        const page = await browser.newPage({
          viewport: window,
          colorScheme: "light",
          reducedMotion: "reduce",
        });
        page.on("pageerror", (error) => console.error(error));
        const name = (step: string) =>
          `failed-at-once-${step}-${engine}-${window.width}`;
        try {
          await page.goto(`${origin}${HERE}?quietMs=400&theme=light`);
          await send(page, ASKED);
          const stopped = page.getByTestId("transcript-stopped");
          await stopped.waitFor({ timeout: 15_000 });
          const box = await composer(page);
          await shoot(page, name("1-failed"));
          // at once: the turn is over (Stop gone) and shot, so the page no longer changes.
          expect((await box.innerText()).trim()).toBe("");
          // at once: the same settled page.
          expect(await page.getByText(ASKED).count()).toBe(1);
          const again = stopped.getByRole("button", { name: "Try again" });
          // at once: the same settled page.
          expect(await again.count()).toBe(1);

          scene.finishes = true;
          await again.click();
          await page.getByText(ANSWERED).first().waitFor({ timeout: 15_000 });
          await composer(page);
          await shoot(page, name("2-tried-again"));
          // at once: the answer is in and Stop is gone, so the page no longer changes.
          expect(await page.getByText(ASKED).count()).toBe(1);
          // at once: the same settled page.
          expect(await page.getByTestId("transcript-stopped").count()).toBe(0);
          expect(
            scene.stored.filter(
              (message) => (message as { role: string }).role === "user",
            ),
          ).toHaveLength(1);
        } finally {
          await page.close();
          await stop();
        }
      }, 120_000);

  /*
   * A turn whose Bot started a step of its own before it failed may have done the work (sent the
   * email). OpenBot's server turns its message away sent again, so the notice says to check, with no
   * Try again, live and after a reload.
   */
  for (const engine of engines)
    for (const window of [
      { width: 390, height: 844 },
      { width: 1280, height: 800 },
    ])
      test(`a turn that started a step of its own and then failed says to check, with no Try again, in ${engine}, ${window.width}px`, async () => {
        const { origin, stop } = stage({
          atOnce: true,
          first: OWN_STEP,
          ending: PROVIDER_FAILED,
        });
        const browser = browsers.get(engine);
        if (!browser) throw new Error(`no ${engine}`);
        const page = await browser.newPage({
          viewport: window,
          colorScheme: "light",
          reducedMotion: "reduce",
        });
        page.on("pageerror", (error) => console.error(error));
        try {
          await page.goto(`${origin}${HERE}?quietMs=400&theme=light`);
          await send(page, ASKED);
          const stopped = page.getByTestId("transcript-stopped");
          await stopped.waitFor({ timeout: 15_000 });
          await composer(page);
          await expectSettled(() => stopped.innerText()).toContain(
            MAY_HAVE_STARTED,
          );
          await shoot(page, `may-have-started-${engine}-${window.width}`);
          // at once: the notice is settled and shot, so the page no longer changes.
          expect(
            await stopped.getByRole("button", { name: "Try again" }).count(),
          ).toBe(0);
          // at once: the same settled page.
          expect(await page.getByText(ASKED).count()).toBe(1);

          await page.reload();
          const back = page.getByTestId("transcript-stopped");
          await back.waitFor({ timeout: 15_000 });
          await expectSettled(() => back.innerText()).toContain(
            MAY_HAVE_STARTED,
          );
          // at once: the notice is settled, so the page no longer changes.
          expect(
            await back.getByRole("button", { name: "Try again" }).count(),
          ).toBe(0);
        } finally {
          await page.close();
          await stop();
        }
      }, 120_000);

  /** A page for the checks below, which hold at any size: phone width, light. */
  async function phone(engine: string, theme: "light" | "dark" = "light") {
    const browser = browsers.get(engine);
    if (!browser) throw new Error(`no ${engine}`);
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
      colorScheme: theme,
      reducedMotion: "reduce",
    });
    page.on("pageerror", (error) => console.error(error));
    return page;
  }

  /*
   * FOUND ON OPENBOT CLOUD, 22 DEC 2026. The provider refused each of a conversation's runs. Live, the
   * turn said why. Opened again on a slow link, it said only "The Bot stopped before it finished",
   * with Continue, which sent the same conversation to be refused again. The same turn reads the
   * same live, after a reload, and after a reload on a slow link.
   */
  for (const engine of engines)
    for (const theme of ["light", "dark"] as const)
      for (const [kind, ending, refusalKind, drawn] of [
        ["refused", REFUSED, "malformed", "failed"],
        ["declined", DECLINED, "declined", "declined"],
      ] as const)
        test(`a run its provider ${kind} says why, live and after a slow reload, in ${engine}, ${theme}`, async () => {
          const { origin, scene, stop } = stage({ ending, refusalKind });
          const page = await phone(engine, theme);
          const shown = async () => ({
            ...(await notice(page)),
            ending: (await quietStop(page)).ending,
            // The way on its sentence asks for, where it asks for one.
            newConversation: await page
              .getByTestId("transcript-stopped")
              .getByRole("link", { name: "New conversation" })
              .count(),
          });
          const why = {
            count: 1,
            said: ending,
            carryOn: 0,
            ending: drawn,
            newConversation: kind === "refused" ? 1 : 0,
          };
          try {
            await page.goto(`${origin}${HERE}?quietMs=400&theme=${theme}`);
            await send(page, ASKED);
            await settled(page);
            await shoot(page, `run-says-why-${kind}-1-live-${engine}-${theme}`);
            expect(await shown()).toEqual(why);
            for (const [step, replayAfterMs] of [
              ["2-reloaded", 0],
              ["3-reloaded-slow", 2_500],
            ] as const) {
              scene.replayAfterMs = replayAfterMs;
              await page.goto(`${origin}${HERE}?quietMs=400&theme=${theme}`);
              await settled(page);
              await shoot(
                page,
                `run-says-why-${kind}-${step}-${engine}-${theme}`,
              );
              expect(await shown()).toEqual(why);
            }
          } finally {
            await page.close();
            await stop();
          }
        }, 120_000);

  /*
   * ON A SLOW LINK THE PAGE ASKS THE SERVER WHY THE RUN FAILED, and the answer never says whether it did
   * anything first. Taken as nothing done, a turn that had done its work offered to run it again, and
   * Try again took the place of the New conversation its sentence asked for. Until the run's own events
   * are in, the turn says to check; once they are, they decide.
   */
  const LIMITED =
    "Claude is limiting how often this account can ask. Wait a minute, then try again.";
  const UNREADABLE =
    "OpenBot hit an error while sending this conversation to Claude. This is a problem in OpenBot, and it has been reported. Start a new conversation to keep going.";
  const CHECK = { says: true, tryAgain: 0, newConversation: 0 };
  const TRY_AGAIN = { says: false, tryAgain: 1, newConversation: 0 };
  const START_NEW = { says: false, tryAgain: 0, newConversation: 1 };
  for (const engine of engines)
    for (const [name, over, unheard, heard] of [
      [
        "had done work",
        { ending: LIMITED, refusalKind: "rate_limit", first: OWN_STEP },
        CHECK,
        CHECK,
      ],
      [
        "had started a helper Bot",
        {
          ending: LIMITED,
          refusalKind: "rate_limit",
          first: [
            {
              type: "SUBAGENT_STARTED",
              subagentRunId: "run-helper",
              name: "helper",
            },
          ],
        },
        CHECK,
        CHECK,
      ],
      [
        "did nothing",
        {
          ending: LIMITED,
          refusalKind: "rate_limit",
          first: FIRST_MODEL_CALL,
        },
        CHECK,
        TRY_AGAIN,
      ],
      [
        "did nothing, from a connected AG-UI Bot that says only that it failed",
        { ending: LIMITED, refusalKind: "rate_limit", first: [] },
        CHECK,
        TRY_AGAIN,
      ],
      [
        "can only go on in a new conversation",
        {
          ending: UNREADABLE,
          refusalKind: "malformed_request",
          first: FIRST_MODEL_CALL,
        },
        START_NEW,
        START_NEW,
      ],
    ] as const)
      test(`a refused turn that ${name} says the right way on, live, reloaded, and on a slow link before and after its events arrive, in ${engine}`, async () => {
        const { origin, scene, stop } = stage({ atOnce: true, ...over });
        const page = await phone(engine);
        const stopped = page.getByTestId("transcript-stopped");
        const shown = async () => ({
          says: (await stopped.innerText()).includes(MAY_HAVE_STARTED),
          tryAgain: await stopped
            .getByRole("button", { name: "Try again" })
            .count(),
          newConversation: await stopped
            .getByRole("link", { name: "New conversation" })
            .count(),
        });
        const shot = (step: string) =>
          shoot(page, `way-on-${name.replaceAll(" ", "-")}-${step}-${engine}`);
        const opens = async () => {
          await page.goto(`${origin}${HERE}?quietMs=400&theme=light`);
          await stopped.waitFor({ timeout: 20_000 });
          await composer(page);
        };
        try {
          await page.goto(`${origin}${HERE}?quietMs=400&theme=light`);
          await send(page, ASKED);
          await stopped.waitFor({ timeout: 15_000 });
          await composer(page);
          await expectSettled(shown).toEqual(heard);
          await shot("1-live");

          await opens();
          await expectSettled(shown).toEqual(heard);
          await shot("2-reloaded");

          // The join's replay never comes: the server's word is all the page has.
          scene.replayHeld = Promise.withResolvers<void>();
          await opens();
          await expectSettled(shown).toEqual(unheard);
          await shot("3-slow");

          // And then it comes.
          scene.replayHeld.resolve();
          await expectSettled(shown).toEqual(heard);
          await shot("4-slow-then-heard");
          await expectSettled(() => page.getByText(ASKED).count()).toBe(1);
        } finally {
          scene.replayHeld?.resolve();
          await page.close();
          await stop();
        }
      }, 120_000);

  /*
   * LISTENING FOR THE RUN DRAWS NOTHING AND RUNS NOTHING. The thread has an answer already, so a second
   * copy of it would show; and the listening stops when the person goes elsewhere or sends a message.
   */
  for (const engine of engines)
    test(`listening for a run on a slow link draws no reply twice, starts no run, and ends when the person leaves or sends, in ${engine}`, async () => {
      const { origin, scene, stop } = stage({ atOnce: true, finishes: true });
      const page = await phone(engine);
      const stopped = page.getByTestId("transcript-stopped");
      const AGAIN = "And on Sunday?";
      const tries = () =>
        stopped.getByRole("button", { name: "Try again" }).count();
      const drawn = async () => ({
        answers: await page.getByText(ANSWERED).count(),
        first: await page.getByText(ASKED).count(),
        second: await page.getByText(AGAIN).count(),
      });
      const opensSlow = async () => {
        scene.replayHeld = Promise.withResolvers<void>();
        scene.heldJoins = [];
        await page.goto(`${origin}${HERE}?quietMs=400&theme=light`);
        await stopped.waitFor({ timeout: 20_000 });
        await composer(page);
        // The conversation's own join, cut at its deadline, then the one that listens.
        await expectSettled(() => scene.heldJoins.length).toBe(2);
        await expectSettled(() => stopped.innerText()).toContain(
          MAY_HAVE_STARTED,
        );
        expect(await tries()).toBe(0);
      };
      const once = { answers: 1, first: 1, second: 1 };
      try {
        await page.goto(`${origin}${HERE}?quietMs=400&theme=light`);
        await send(page, ASKED);
        await page.getByText(ANSWERED).waitFor({ timeout: 15_000 });
        scene.finishes = false;
        scene.ending = LIMITED;
        scene.refusalKind = "rate_limit";
        scene.first = FIRST_MODEL_CALL;
        await send(page, AGAIN);
        await stopped.waitFor({ timeout: 15_000 });
        expect(scene.runs).toBe(2);

        await opensSlow();
        expect(await drawn()).toEqual(once);
        scene.replayHeld?.resolve();
        await expectSettled(tries).toBe(1);
        expect(await drawn()).toEqual(once);
        // At once: the page has settled, and asked for no join but those two.
        expect(scene.heldJoins).toHaveLength(2);

        // Somewhere else in OpenBot: nothing is left listening.
        await opensSlow();
        await go(page, "/somewhere-else");
        await expectSettled(() => scene.heldJoins[1]?.over).toBe(true);

        // A message sent: it goes, and the turn before it is no longer listened for.
        await opensSlow();
        expect(scene.runs).toBe(2);
        scene.finishes = true;
        await send(page, "Never mind, thanks.");
        await expectSettled(() => scene.runs).toBe(3);
        await expectSettled(() => page.getByText(ANSWERED).count()).toBe(2);
        await expectSettled(() => scene.heldJoins[1]?.over).toBe(true);
      } finally {
        scene.replayHeld?.resolve();
        await page.close();
        await stop();
      }
    }, 180_000);

  /*
   * THE JOIN FAILS ON A RELOAD, after a run that took a tool step and was then refused with a sentence
   * that asks for a new conversation. The server says why the run failed, not what it did, so the page
   * can't tell it did work and doesn't remind the person to check. It still offers the sentence's own
   * way on, and never to run the work again.
   */
  for (const engine of engines)
    test(`a refused turn that took a tool step, its join failing on a reload, offers New conversation and never Try again, in ${engine}`, async () => {
      const toolCallId = "call-before-refusal";
      const { origin, scene, stop } = stage({
        atOnce: true,
        ending: UNREADABLE,
        refusalKind: "malformed_request",
        first: [
          ...FIRST_MODEL_CALL,
          { type: "TOOL_CALL_START", toolCallId, toolCallName: TOOL },
          { type: "TOOL_CALL_ARGS", toolCallId, delta: '{"day":"Friday"}' },
          { type: "TOOL_CALL_END", toolCallId },
        ],
      });
      const page = await phone(engine);
      const stopped = page.getByTestId("transcript-stopped");
      const ways = async () => ({
        tryAgain: await stopped
          .getByRole("button", { name: "Try again" })
          .count(),
        newConversation: await stopped
          .getByRole("link", { name: "New conversation" })
          .count(),
      });
      const wayOn = { tryAgain: 0, newConversation: 1 };
      try {
        await page.goto(`${origin}${HERE}?quietMs=400&theme=light`);
        await send(page, ASKED);
        await stopped.waitFor({ timeout: 15_000 });
        await composer(page);
        await expectSettled(ways).toEqual(wayOn);
        await shoot(page, `way-on-join-fails-1-live-${engine}`);

        scene.joinsFailing = Number.POSITIVE_INFINITY;
        await page.goto(`${origin}${HERE}?quietMs=400&theme=light`);
        await stopped.waitFor({ timeout: 20_000 });
        await composer(page);
        await expectSettled(ways).toEqual(wayOn);
        await expectSettled(() => stopped.innerText()).toContain(
          "Start a new conversation to keep going.",
        );
        await shoot(page, `way-on-join-fails-2-reloaded-${engine}`);
      } finally {
        await page.close();
        await stop();
      }
    }, 120_000);

  /*
   * The join fails on a reload with a run still going, after one that had failed. The page asks the
   * server how the last run ended, and that is no word on the one going: nothing is said to have
   * failed, and the run is picked up by a join of its own, to its answer.
   */
  for (const engine of engines)
    test(`a run still going when the join fails on a reload is never said to have failed, and is followed to its answer, in ${engine}`, async () => {
      const { origin, scene, stop } = stage({
        atOnce: true,
        ending: LIMITED,
        refusalKind: "rate_limit",
      });
      const page = await phone(engine);
      const stopped = page.getByTestId("transcript-stopped");
      const working = page.getByRole("button", { name: "Stop the Bot" });
      try {
        await page.goto(`${origin}${HERE}?quietMs=400&theme=light`);
        await send(page, ASKED);
        await stopped.waitFor({ timeout: 15_000 });

        const opening = opened();
        opening.history.resolve();
        opening.thread = scene.stored;
        scene.opening = opening;
        scene.joinsFailing = 1;
        // Any notice drawn from here on, however briefly.
        await page.addInitScript(() => {
          const seen = window as unknown as { saidStopped: number };
          seen.saidStopped = 0;
          new MutationObserver(() => {
            if (document.querySelector('[data-testid="transcript-stopped"]'))
              seen.saidStopped += 1;
          }).observe(document, { childList: true, subtree: true });
        });
        await page.goto(`${origin}${HERE}?quietMs=400&theme=light`);
        await working.waitFor({ timeout: 20_000 });
        expect(scene.joinsFailing).toBe(0);
        await shoot(page, `join-fails-run-going-1-working-${engine}`);

        const reply = "answer-going";
        opening.says = [
          { type: "TEXT_MESSAGE_START", messageId: reply, role: "assistant" },
          { type: "TEXT_MESSAGE_CONTENT", messageId: reply, delta: ANSWERED },
          { type: "TEXT_MESSAGE_END", messageId: reply },
          {
            type: "RUN_FINISHED",
            threadId: "launch-thread",
            runId: opening.runId,
          },
        ];
        opening.going = false;
        scene.last = { id: opening.runId, outcome: "succeeded" };
        scene.stored = [
          ...scene.stored,
          { id: reply, role: "assistant", content: ANSWERED },
        ];
        opening.stopped.resolve();
        await page.getByText(ANSWERED).waitFor({ timeout: 15_000 });
        await composer(page);
        await expectSettled(() => page.getByText(ASKED).count()).toBe(1);
        await expectSettled(() => stopped.count()).toBe(0);
        expect(
          await page.evaluate(
            () => (window as unknown as { saidStopped: number }).saidStopped,
          ),
        ).toBe(0);
        // The one the person sent: picking a run up starts none.
        expect(scene.runs).toBe(1);
        await shoot(page, `join-fails-run-going-2-answered-${engine}`);
      } finally {
        scene.opening?.stopped.resolve();
        await page.close();
        await stop();
      }
    }, 120_000);

  /* A server from before it said why a run failed: the turn says it stopped part way, as before. */
  for (const engine of engines)
    test(`against a server that doesn't say why, a slow reload says the turn stopped part way, in ${engine}`, async () => {
      const { origin, scene, stop } = stage({ saysWhy: false });
      const page = await phone(engine);
      try {
        await page.goto(`${origin}${HERE}?quietMs=400&theme=light`);
        await send(page, ASKED);
        await settled(page);
        scene.replayAfterMs = 2_500;
        await page.goto(`${origin}${HERE}?quietMs=400&theme=light`);
        await settled(page);
        expect(await notice(page)).toEqual({
          count: 1,
          said: RUN_ENDED_UNHEARD,
          carryOn: 1,
        });
      } finally {
        await page.close();
        await stop();
      }
    }, 120_000);

  /*
   * A run stopped on the server ends the turn stopped, and says so once, quietly: a status, never an
   * alert, and no Continue. It said nothing before, which left a turn that ended part way with no
   * word of why (one notice for every way a turn ends).
   */
  for (const engine of engines)
    test(`a run that was stopped says so quietly, live and after a slow reload, in ${engine}`, async () => {
      const { origin, scene, stop } = stage({ ending: null });
      const page = await phone(engine);
      try {
        await page.goto(`${origin}${HERE}?quietMs=400&theme=light`);
        await send(page, ASKED);
        await settled(page);
        expect(await quietStop(page)).toEqual({
          count: 1,
          ending: "stopped",
          statuses: 1,
          alerts: 0,
          carryOn: 0,
        });
        scene.replayAfterMs = 2_500;
        await page.goto(`${origin}${HERE}?quietMs=400&theme=light`);
        await settled(page);
        await shoot(page, `stopped-turn-return-stopped-slow-${engine}`);
        expect(await quietStop(page)).toEqual({
          count: 1,
          ending: "stopped",
          statuses: 1,
          alerts: 0,
          carryOn: 0,
        });
      } finally {
        await page.close();
        await stop();
      }
    }, 120_000);

  /*
   * STOP PRESSED BEFORE THE CONVERSATION'S MESSAGES ARE IN. Opened again while its Bot works, a
   * conversation has Stop up before anything is drawn. Pressed then, the Stop reached the run and the
   * turn ended part way with nothing said, because the page had no message yet to say it under.
   */
  const PART = "I found the Ely invite and I'm checking";
  const midTurn = () =>
    stage({
      opening: opened(),
      // Nor does the server name the last run, which would say the stop by itself.
      saysLastRun: false,
      stored: [
        { id: "asked-before", role: "user", content: ASKED },
        { id: "part", role: "assistant", content: PART },
      ],
    });
  /** Opens the conversation and presses Stop with none of its messages on the page. */
  async function stopUnread(page: Page, origin: string) {
    await page.goto(`${origin}${HERE}?quietMs=400&theme=light`);
    const stop = page.getByRole("button", { name: "Stop the Bot" });
    await stop.waitFor({ timeout: 15_000 });
    // at once: what is proven is that Stop is up with no message drawn yet, the history held back.
    expect(await page.getByText(ASKED).count()).toBe(0);
    await stop.click();
    await composer(page);
    // at once: the history is held back still, so Stop was pressed with no message on the page.
    expect(await page.getByText(ASKED).count()).toBe(0);
  }
  for (const engine of engines) {
    test(`a Stop pressed before the messages are in is said under the turn it ended, in ${engine}`, async () => {
      const { origin, scene, stop } = midTurn();
      const page = await phone(engine);
      try {
        await stopUnread(page, origin);
        scene.opening?.history.resolve();
        await page.getByText(PART).first().waitFor({ timeout: 15_000 });
        await sleep(4_000);
        await shoot(page, `stopped-turn-return-stopped-unread-${engine}`);
        expect(await quietStop(page)).toEqual({
          count: 1,
          ending: "stopped",
          statuses: 1,
          alerts: 0,
          carryOn: 0,
        });
      } finally {
        await page.close();
        await stop();
      }
    }, 120_000);

    test(`a Stop pressed before the messages are in is never said under the next turn, in ${engine}`, async () => {
      const { origin, scene, stop } = midTurn();
      const page = await phone(engine);
      try {
        await stopUnread(page, origin);
        scene.finishes = true;
        await send(page, "Never mind, only check Friday.");
        scene.opening?.history.resolve();
        await settled(page);
        expect(scene.runs).toBe(1);
        expect((await quietStop(page)).count).toBe(0);
      } finally {
        await page.close();
        await stop();
      }
    }, 120_000);
  }

  /*
   * A server from before `lastRun` (an app is often newer than its server): coming back to the
   * conversation in the same page still says the failure the page heard, and a slow reload, which
   * nothing can tell about the last run, opens on the history as before.
   */
  for (const engine of engines)
    test(`against a server that doesn't name the last run, coming back still says so, in ${engine}`, async () => {
      const { origin, scene, stop } = stage({
        breaksAfterMs: 3_000,
        saysLastRun: false,
      });
      const page = await phone(engine);
      try {
        await page.goto(`${origin}${HERE}?quietMs=400&theme=light`);
        await send(page, ASKED);
        await page.getByText(PROMISE).first().waitFor({ timeout: 15_000 });
        await go(page, "/channel/new");
        await page.getByText("Somewhere else in OpenBot").waitFor();
        await sleep(4_500);
        scene.replayAfterMs = 2_500;
        await go(page, HERE);
        await settled(page);
        expect(await notice(page)).toEqual({
          count: 1,
          said: DROPPED,
          carryOn: 1,
        });
        await page.goto(`${origin}${HERE}?quietMs=400&theme=light`);
        await settled(page);
        expect((await notice(page)).count).toBe(0);
      } finally {
        await page.close();
        await stop();
      }
    }, 120_000);
});
