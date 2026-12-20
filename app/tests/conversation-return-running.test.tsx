import { isPhoenixFrame } from "./phoenix-frame";
import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import { atTestEnd, waitUntil } from "../../tests/support/wait-until";
import { personBody } from "./accounts-api";
import { botGrantsBody } from "./bot-grants-api";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { test } from "./renderer-crash";
import { browserBuild } from "./browser-bundle";

/**
 * Back in a conversation whose Bot is still running a command, the command reads as running from
 * the first frame, in a real browser, never as interrupted.
 *
 * Seen with the stored history drawn while a conversation joins its thread again (#2257): left while
 * its Bot ran a command and opened again, the conversation joined its thread with a new agent and
 * drew the stored copy while that join replayed the run. The stored copy has the command but not
 * yet its end, so the command read "Run a command, interrupted" until the replay caught up. The
 * conversation's agent is kept now (`lib/copilot/kept-agents.ts`), and when it is still joined, its
 * Bot still answering, the conversation takes it back as it is: live, the run going on.
 *
 * The real sidebar and conversation from conversation-kept's fixture, with the computer's tools
 * registered as the app registers them. The thread's gateway is a Phoenix socket served here, which
 * does what the real one does with a run going: a join is sent the run so far and kept open while it
 * runs. Its replay comes slowly, as a long thread's does, and the history read answers at once, so
 * a stored copy drawn while a join replays is on screen long enough to be seen.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/conversation-return-running.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each step is saved as conversation-return-running-<step>-<engine>-<theme>.png.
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
const origin = () => `http://127.0.0.1:${port}`;
const ORGANIZATION = "/api/v2/organizations/default";

/** How long a join of the work thread takes to replay the run so far. */
const REPLAY_MS = 1_500;

const PLAN_THREAD = "plan-thread";
const WORK_THREAD = "work-thread";
const PLAN_ANSWER = "The plan has three steps: write, review, ship.";
const WORK_COMMAND = "npm test";

function storedMessages(threadId: string): unknown[] {
  if (threadId !== WORK_THREAD)
    return [
      { id: "plan-asked", role: "user", content: "What is the plan?" },
      { id: "plan-answer", role: "assistant", content: PLAN_ANSWER },
    ];
  // The command, stored as the Bot asked for it: its result only once it has finished.
  return [
    { id: "work-asked", role: "user", content: "Run the tests, please." },
    {
      id: "work-answer",
      role: "assistant",
      content: "",
      toolCalls: [
        {
          id: "work-command",
          type: "function",
          function: {
            name: "computer_run_command",
            arguments: JSON.stringify({ command: WORK_COMMAND }),
          },
        },
      ],
    },
    ...(work.finished
      ? [
          {
            id: "work-result",
            role: "tool",
            toolCallId: "work-command",
            content: WORK_OUTPUT,
          },
          { id: "work-reply", role: "assistant", content: WORK_REPLY },
        ]
      : []),
  ];
}

/** Each join of the work thread in the current test: the cursor it named, and what it was sent. */
let workJoins: { cursor: string | null; replayed: number }[] = [];
/** How many times each thread has been joined in the current test. */
const joins = new Map<string, number>();
/** How many joins of the work thread have come back from their slow start with a replay. */
let workReplays = 0;

const WORK_RESULT = "All 42 tests passed.";
/** What the command tool answers, as the computer's runs it. */
const WORK_OUTPUT = JSON.stringify({
  ok: true,
  exitCode: 0,
  stdout: WORK_RESULT,
  stderr: "",
});
const WORK_REPLY = "The tests pass: all 42 of them.";

function workEvent(seq: number, fields: Record<string, unknown>) {
  return {
    ...fields,
    threadId: WORK_THREAD,
    runId: "work-run",
    run_id: "work-run",
    metadata: { cpki_event_id: `work-${seq}`, cpki_event_seq: seq },
  };
}
/** The run so far: started, and the command asked for. */
const RUN_SO_FAR = [
  workEvent(0, { type: "RUN_STARTED" }),
  workEvent(1, {
    type: "TOOL_CALL_START",
    toolCallId: "work-command",
    toolCallName: "computer_run_command",
    parentMessageId: "work-answer",
  }),
  workEvent(2, {
    type: "TOOL_CALL_ARGS",
    toolCallId: "work-command",
    delta: JSON.stringify({ command: WORK_COMMAND }),
  }),
  workEvent(3, { type: "TOOL_CALL_END", toolCallId: "work-command" }),
];
/** The rest of the run: the command's result, the Bot's reply, and the run's end. */
const RUN_END = [
  workEvent(4, {
    type: "TOOL_CALL_RESULT",
    messageId: "work-result",
    toolCallId: "work-command",
    content: WORK_OUTPUT,
  }),
  workEvent(5, {
    type: "TEXT_MESSAGE_START",
    messageId: "work-reply",
    role: "assistant",
  }),
  workEvent(6, {
    type: "TEXT_MESSAGE_CONTENT",
    messageId: "work-reply",
    delta: WORK_REPLY,
  }),
  workEvent(7, { type: "TEXT_MESSAGE_END", messageId: "work-reply" }),
  workEvent(8, { type: "RUN_FINISHED" }),
];
/** The work thread as the gateway holds it, and the joins still open to hear the rest. */
const work = {
  events: [...RUN_SO_FAR],
  finished: false,
  open: new Set<(name: string, payload: unknown) => void>(),
};
/** The run ends on the computer: its end goes down every join open on the thread. */
function finishWork() {
  work.events.push(...RUN_END);
  work.finished = true;
  for (const send of work.open) {
    for (const one of RUN_END) send("ag_ui_event", one);
    send("stream_idle", { latestEventId: "work-8" });
  }
  work.open.clear();
}

const BOT = {
  ...getGetBotResponseMock().bot,
  mine: true,
  canManage: true,
  systemOwned: false,
  visibility: "private" as const,
  hidden: false,
  builtIn: true,
  runsOnOpenBotModel: true,
  endpoint: null,
  framework: "OpenBot",
};
const BOTS = [
  { ...BOT, id: "plan-bot", name: "Plan Bot" },
  { ...BOT, id: "notes-bot", name: "Notes Bot" },
  { ...BOT, id: "work-bot", name: "Work Bot" },
];
const threadOfBot = (botId: string) =>
  botId === "work-bot" ? WORK_THREAD : PLAN_THREAD;

let port = 0;
let server: ReturnType<typeof Bun.serve> | undefined;

const sleep = (milliseconds: number) =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

function answer(path: string): { status?: number; json?: unknown } | undefined {
  if (path === "/api/copilotkit/info")
    return {
      json: {
        version: "fixture",
        agents: Object.fromEntries(
          BOTS.map((bot) => [
            bot.id,
            { description: "Fixture", capabilities: {} },
          ]),
        ),
        mode: "intelligence",
        intelligence: { wsUrl: `ws://127.0.0.1:${port}/client` },
        telemetryDisabled: true,
      },
    };
  const connect = path.match(/\/agent\/([^/]+)\/connect$/);
  if (connect) {
    const threadId = threadOfBot(connect[1] ?? "");
    return {
      json: {
        threadId,
        runId: null,
        joinToken: "join-token",
        realtime: {
          clientUrl: `ws://127.0.0.1:${port}/client`,
          topic: `thread:${threadId}`,
        },
      },
    };
  }
  // Whether a conversation still has a run going: the work one does, until its run is over.
  const joinToken = path.match(/\/conversations\/([^/]+)\/join-tokens$/);
  if (joinToken) {
    const threadId =
      joinToken[1] === "work-conversation" ? WORK_THREAD : PLAN_THREAD;
    return {
      status: 201,
      json: {
        joinToken: "join-token",
        expiresAt: new Date(Date.now() + 30_000).toISOString(),
        threadId,
        runId: threadId === WORK_THREAD && !work.finished ? "work-run" : null,
        realtime: {
          clientUrl: `ws://127.0.0.1:${port}/client`,
          topic: `thread:${threadId}`,
        },
      },
    };
  }
  const bot = path.match(/\/bots\/([^/]+)$/);
  if (bot)
    return { json: { bot: BOTS.find((one) => one.id === bot[1]) ?? BOT } };
  if (path === `${ORGANIZATION}/bots`)
    return { json: { bots: BOTS, nextCursor: null } };
  if (/\/bots\/[^/]+\/grants$/.test(path)) return { json: botGrantsBody() };
  if (/\/bots\/[^/]+\/components$/.test(path))
    return { json: { components: [], nextCursor: null } };
  if (/\/computers\/[^/]+\/control$/.test(path))
    return {
      json: {
        holder: "bot",
        since: "2026-11-30T15:00:00.000Z",
        requested: false,
      },
    };
  if (path === `${ORGANIZATION}/people/me/capabilities`)
    return { json: { capabilities: {}, enforced: false } };
  if (path === `${ORGANIZATION}/people/me`)
    return {
      json: {
        person: personBody({
          id: "dana",
          name: "Dana Reyes",
          email: "dana.reyes@northwind.example",
          role: "admin",
        }),
        openbotVersion: "v1.2.3",
      },
    };
  if (path === `${ORGANIZATION}/deployment`)
    return {
      json: {
        generativeUi: true,
        selfHostBanner: false,
        localEvaluation: false,
        edition: "team",
        authProviders: [],
        ssoConfigured: false,
        ssoRequired: false,
      },
    };
  if (/\/conversations\/[^/]+\/(activity|signal-busy)$/.test(path))
    return { status: 204 };
  if (/\/conversations\/[^/]+\/voice-sessions$/.test(path))
    return { json: { sessions: [], nextCursor: null } };
  const thread = path.match(/\/threads\/([^/]+)\/messages$/);
  if (thread)
    return {
      json: { messages: storedMessages(decodeURIComponent(thread[1] ?? "")) },
    };
  return undefined;
}

/**
 * What the gateway sends a join. The plan thread is at rest. The work thread's Bot is running a
 * command: after a slow start, the events after the cursor the join names (all of them when it
 * names none), and while the run goes on the join is kept open for the rest. Once it is over, the
 * join is told the thread is idle.
 */
async function gateway(
  topic: string,
  cursor: string | null,
  send: (name: string, payload: unknown) => void,
) {
  const threadId = topic.replace(/^thread:/, "");
  joins.set(threadId, (joins.get(threadId) ?? 0) + 1);
  if (threadId !== WORK_THREAD) {
    send("replay_complete", { latestEventId: null });
    send("stream_idle", { latestEventId: null });
    return;
  }
  await sleep(REPLAY_MS);
  workReplays += 1;
  const at =
    cursor === null
      ? -1
      : work.events.findIndex(
          (event) => event.metadata.cpki_event_id === cursor,
        );
  const after = work.events.slice(at + 1);
  workJoins.push({ cursor, replayed: after.length });
  for (const one of after) send("ag_ui_event", one);
  const latest = work.events[work.events.length - 1]?.metadata.cpki_event_id;
  send("replay_complete", { latestEventId: latest });
  if (work.finished) send("stream_idle", { latestEventId: latest });
  else work.open.add(send);
}

/** conversation-kept's fixture, bundled for the browser. `@/lib/marks` is Vite's, so no marks. */
async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "conversation-kept.fixture.tsx")],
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
  const dir = packageDir(name ?? id);
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const subpath = `.${id.slice((name ?? id).length)}`;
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
let script: string;

function html(theme: string): string {
  return `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/conversation.js"></script></body></html>`;
}

function reply(url: URL): Response {
  const path = url.pathname;
  if (path === "/conversation.js")
    return new Response(script, {
      headers: { "content-type": "text/javascript" },
    });
  if (path.startsWith("/files/")) {
    const font = join(
      packageDir("@fontsource-variable/inter"),
      "files",
      path.split("/").pop() ?? "",
    );
    if (existsSync(font)) return new Response(Bun.file(font));
  }
  if (path.startsWith("/api/")) {
    const said = answer(path);
    if (!said) return Response.json({ detail: "Not found." }, { status: 404 });
    return said.json === undefined
      ? new Response(null, { status: said.status ?? 200 })
      : Response.json(said.json, { status: said.status ?? 200 });
  }
  return new Response(html(url.searchParams.get("theme") ?? "light"), {
    headers: { "content-type": "text/html" },
  });
}

beforeAll(async () => {
  if (!asked) return;
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request, bun) {
      const url = new URL(request.url);
      if (request.headers.get("upgrade") === "websocket")
        return bun.upgrade(request, { data: {} })
          ? undefined
          : new Response("upgrade failed", { status: 400 });
      return reply(url);
    },
    websocket: {
      message(socket, message) {
        if (!isPhoenixFrame(message)) return;
        const [joinRef, ref, topic, name, payload] = JSON.parse(
          String(message),
        ) as [string | null, string | null, string, string, unknown];
        socket.send(
          JSON.stringify([
            joinRef,
            ref,
            topic,
            "phx_reply",
            { status: "ok", response: {} },
          ]),
        );
        if (name !== "phx_join") return;
        const params = (payload ?? {}) as { last_seen_event_id?: unknown };
        const cursor =
          typeof params.last_seen_event_id === "string"
            ? params.last_seen_event_id
            : null;
        void gateway(topic, cursor, (event, sent) => {
          if (socket.readyState === 1)
            socket.send(JSON.stringify([joinRef, null, topic, event, sent]));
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

/** The app's stylesheet for everything now on the page. */
async function style(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
}

async function shoot(page: Page, step: string, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await style(page);
  await sleep(400);
  await page.screenshot({
    path: join(shots, `conversation-return-running-${step}-${name}.png`),
  });
}

/** The conversation's words as drawn. */
async function words(page: Page): Promise<string> {
  const main = page.locator("main").last();
  if ((await main.count()) === 0) return "";
  return (await main.innerText()).replace(/\s+/g, " ");
}

async function switchTo(page: Page, summary: string) {
  await page
    .getByRole("link", { name: new RegExp(summary) })
    .first()
    .click();
}

/**
 * The conversation's words, every frame for `ms`, each with when it was read (for the log) and how
 * many of the work thread's joins had come back with a replay by then (for the test).
 */
async function framesFor(page: Page, ms: number) {
  const seen: { at: number; text: string; replays: number }[] = [];
  const start = Date.now();
  // Clock-bound on purpose: a hold, every frame for a set window must read as running, never interrupted.
  while (Date.now() - start < ms) {
    const text = await words(page);
    // Counted after the read, so a replay that landed during it counts against the frame.
    seen.push({ at: Date.now() - start, text, replays: workReplays });
    await sleep(16);
  }
  return seen;
}

describe.skipIf(!asked)(
  "back in a conversation whose Bot is running a command",
  () => {
    for (const engine of engines)
      for (const theme of ["light", "dark"] as const)
        test(`the command reads as running from the first frame, never interrupted, in ${engine}, ${theme}`, async () => {
          joins.clear();
          workJoins = [];
          work.events = [...RUN_SO_FAR];
          work.finished = false;
          work.open.clear();
          const name = `${engine}-${theme}`;
          const browser = browsers.get(engine);
          if (!browser) throw new Error(`no ${engine}`);
          const page = await browser.newPage({
            viewport: { width: 1280, height: 800 },
            colorScheme: theme,
            reducedMotion: "reduce",
          });
          // Closed when the test ends, however it ends: a wait that never ends never reaches a `finally`.
          atTestEnd(() => page.close());
          page.on("pageerror", (error) => console.error(error));
          await page.goto(
            `${origin()}/channel/work-conversation?theme=${theme}`,
          );
          await page
            .getByText("Running a command")
            .first()
            .waitFor({ timeout: 15_000 });
          await shoot(page, "opened", name);

          await switchTo(page, "Launch plan");
          await page.getByText(PLAN_ANSWER).waitFor({ timeout: 15_000 });

          // Back while the command still runs: every frame says so, from the first.
          const replaysBefore = workReplays;
          await switchTo(page, "Test run");
          const frames = await framesFor(page, REPLAY_MS + 1_500);
          await shoot(page, "back", name);
          const misread = frames.filter(
            (frame) =>
              frame.text.includes("interrupted") ||
              frame.text.includes("Not completed"),
          );
          console.log(
            `[${name}] frames misread: ${misread.length} of ${frames.length}, first at ${misread[0]?.at ?? "-"} ms; work joins: ${joins.get(WORK_THREAD)}`,
          );
          expect(misread).toEqual([]);
          expect(await words(page)).toContain("Running a command");
          // From early on, not only once a join caught up: it read as running before any join made
          // after coming back had its replay (each waits REPLAY_MS first). Told by order, not by the
          // milliseconds, which a loaded runner stretches.
          const running = frames.find((frame) =>
            frame.text.includes("Running a command"),
          );
          expect(running).toBeDefined();
          expect(running?.replays).toBe(replaysBefore);

          // The command finishes on the computer: its result and the reply come in, each once.
          finishWork();
          await page.getByText(WORK_REPLY).waitFor();
          await waitUntil(
            () => workJoins.length >= 2,
            () =>
              `the second join of the work conversation (so far ${JSON.stringify(workJoins)})`,
            { every: 100 },
          );
          await sleep(1_000);
          await shoot(page, "finished", name);
          const finished = await words(page);
          console.log(`[${name}] work joins: ${JSON.stringify(workJoins)}`);
          expect(finished.split(WORK_REPLY).length - 1).toBe(1);
          expect(finished).not.toContain("interrupted");
          expect(finished).not.toContain("Not completed");
          // The screen took the agent's open join back, and once it was over joined from where it
          // left off: sent nothing it had already had.
          expect(workJoins).toEqual([
            { cursor: null, replayed: RUN_SO_FAR.length },
            { cursor: "work-8", replayed: 0 },
          ]);
        }, 90_000);
  },
);
