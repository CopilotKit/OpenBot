import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Server } from "bun";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import type { ApprovalQueueData, ApprovalSettingsData } from "@/lib/approvals";
import { TURN_CUT_OFF, TURN_INTERRUPTED } from "@/lib/copilot/stopped-turn";
import { personBody } from "./accounts-api";
import { approvalBody, approvalInboxResponse } from "./approvals-api";
import { botGrantsBody } from "./bot-grants-api";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { addStyle } from "./page-style";
import { endWaitsAfterAll } from "../../tests/support/wait-until";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";

/**
 * Continue while the server carries a turn on, in a real browser.
 *
 * FOUND ON OPENBOT CLOUD (Travis, dogfooding): the server running a turn went away, the page said
 * "The Bot stopped before it finished because OpenBot's backend stopped answering", with Continue,
 * and another server took the turn up. The notice stayed over a conversation the server was still
 * working in, and Continue did nothing: refused because the Bot had the turn, and dropped.
 *
 * Two scenes, each the real conversation in the app's frame (carried-turn.fixture.tsx) against a
 * real HTTP server on this machine that answers at the API's and the runtime's addresses, and says
 * what the app's socket would: the conversation's work, and that the approvals changed.
 *
 * - A turn cut off here, then carried on by the server: it reads as working with no notice or Carry
 *   on, and ends on its answer with nothing saying it stopped.
 * - The server running a turn dies: its run is cut off ("Runner connection dropped") while the
 *   server's queue still holds the turn, and the socket says nothing more. It reads as working with
 *   no notice while the conversation's own read lists the turn, follows the run another server
 *   carries it on in to its answer, and says it was interrupted only once the server lets it go.
 * - Continue pressed while the server still has the turn (carrying the conversation on after an
 *   approval): it waits, drawn as queued, and goes once, when the turn is over.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/carry-on-carried-turn-browser.test.tsx
 *
 * Chromium by default. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With OPENBOT_APP_SHOTS=<dir>
 * each step is saved as carry-on-<scene>-<step>-<engine>-<theme>-<width>.png, taken before the step
 * is checked, so a run that fails still shows what the screen said.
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
const THREAD = "launch-thread";
const BOT_PATH = `${ORGANIZATION}/bots/${BOT_ID}`;

const CARRY_ON = "Please carry on where you stopped.";
const ASKED = "Write the launch checklist to a file and tell me what's left.";
const ABOUT_TO = "I'll save the checklist first.";
const DONE =
  "The checklist is saved. Two things are left: the press kit and the demo.";
const DM_ASKED = "Send each organizer a DM with their meeting's decisions.";
const DIED_ASKED = "Draft the launch announcement.";
const DIED_PART = "Here's a first draft of the";
const DIED_GONE_ASKED = "Draft the launch announcement, short.";
const CARRIED_ON = "I sent Ana the decisions, and I'm on to the next meeting.";

const BOT = {
  ...getGetBotResponseMock().bot,
  id: BOT_ID,
  name: "General Assistant",
  mine: true,
  canManage: true,
  systemOwned: false,
  visibility: "private" as const,
};

/** The conversation's work while the server carries the person's turn on. */
const CARRYING = [
  {
    kind: "turn",
    key: "turn-1",
    botId: BOT_ID,
    botName: "General Assistant",
    since: "2026-12-02T06:00:00.000Z",
  },
];

/** Everything the test's server holds now. */
type Scene = {
  /** Every run asked of the runtime. */
  runs: { messages: { role: string; content?: unknown }[] }[];
  /** What a join replays. */
  recorded: unknown[];
  /** The thread's history, as the platform's read returns it. */
  stored: unknown[];
  /** The conversation's work, as the socket says it. */
  work: unknown[];
  /**
   * The conversation's work as its own read answers it now, when that differs from the socket's: a
   * server that died says nothing more over the socket, while the queue still holds its turn.
   */
  held: unknown[] | null;
  /** The thread's last run as a join token names it (`lastRun`); unsaid when undefined. */
  lastRun?: { id: string; outcome: string | null; endedAt: string | null };
  /** A join brings nothing and stays open (see the join's answer below). */
  joinStaysOpen?: boolean;
  /** Bumped when the person's approvals change, as the socket's hint says. */
  approvals: number;
  /** The run going on the thread, as a join token names it. */
  going: string | null;
  /** How each run ended, as the server keeps it. */
  endings: Map<string, "succeeded" | "failed">;
  /** The approval for the DM, at whatever it has reached. */
  status: "pending" | "approved" | "completed" | null;
  /** When it was decided: the server carries the conversation on for a while after. */
  decidedAt: string | null;
};

/** A scene with nothing in it yet: each test starts from its own. */
function freshScene(): Scene {
  return {
    runs: [],
    recorded: [],
    stored: [],
    work: [],
    held: null,
    approvals: 0,
    going: null,
    endings: new Map(),
    status: null,
    decidedAt: null,
  };
}

/** The person's approvals, as `scene` holds them now. */
function inbox(
  scene: Scene,
): ApprovalQueueData & Partial<ApprovalSettingsData> {
  return {
    enabled: true,
    requests:
      scene.status === null
        ? []
        : [
            {
              id: "approval-dm",
              status: scene.status,
              createdAt: "2026-12-02T05:15:00.000Z",
              decidedAt: scene.decidedAt,
              ...(scene.status === "pending" ? {} : { decision: "allow_once" }),
              action: {
                botId: BOT_ID,
                toolRef: "composio-slack/SLACK_SEND_DIRECT_MESSAGE",
                effect: "write",
                scope: "composio-slack",
                threadId: THREAD,
                toolCallId: "call-dm",
                args: { to: "@ana", text: "Decisions from Monday" },
                target: {},
                policy: {
                  behaviour: "ask",
                  source: "default",
                  reason: "This sends a message as you.",
                },
              },
            },
          ],
    rules: [],
    teamRules: [],
    questions: [],
  } as unknown as ApprovalQueueData & Partial<ApprovalSettingsData>;
}

const json = (body: unknown, status = 200) =>
  Response.json(body, {
    status,
    headers: { "cache-control": "private, no-store" },
  });
const sse = (events: unknown[]) =>
  new Response(
    events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
const said = (messageId: string, text: string) => [
  { type: "TEXT_MESSAGE_START", messageId, role: "assistant" },
  { type: "TEXT_MESSAGE_CONTENT", messageId, delta: text },
  { type: "TEXT_MESSAGE_END", messageId },
];

/** A run the page asks for. The first of the cut-off scene ends on a step this browser takes. */
function run(
  scene: Scene,
  input: {
    threadId: string;
    runId: string;
    messages: { id: string; role: string; content?: unknown }[];
  },
): Response {
  scene.runs.push(input);
  scene.endings.set(input.runId, "succeeded");
  const person = input.messages.filter((message) => message.role === "user");
  /*
   * The server running this turn dies mid-step, before the Bot has said anything, and another server
   * has already carried the turn to its answer and let it go by the time the page first asks: the
   * page never sees the turn held, nor the run that carried it going. A join of the thread then, with
   * no run going, brings nothing and stays open (as it did in the two-server kill test in WebKit); the
   * answer is in the stored thread.
   */
  if (person.at(-1)?.content === DIED_GONE_ASKED) {
    scene.stored = [
      ...person,
      { id: "done", role: "assistant", content: DONE },
    ];
    scene.endings.set("carried-on", "succeeded");
    scene.recorded = [];
    scene.joinStaysOpen = true;
    scene.lastRun = {
      id: "carried-on",
      outcome: "succeeded",
      endedAt: "2026-12-02T06:01:00.000Z",
    };
    scene.held = [];
    return sse([
      { type: "RUN_STARTED", threadId: input.threadId, runId: input.runId },
      { type: "RUN_ERROR", message: "Runner connection dropped" },
    ]);
  }
  /*
   * The server running this turn dies part way through the answer. The service that carries the
   * run's events, after its grace for the runner to come back, ends the run as it does in production;
   * the turn stays on the server's queue for another server to carry on.
   */
  if (person.at(-1)?.content === DIED_ASKED) {
    scene.stored = [...person];
    // Its server died: the run never ends on the server, so it is still the last run, with no outcome.
    scene.lastRun = { id: input.runId, outcome: null, endedAt: null };
    return sse([
      { type: "RUN_STARTED", threadId: input.threadId, runId: input.runId },
      { type: "TEXT_MESSAGE_START", messageId: "part", role: "assistant" },
      { type: "TEXT_MESSAGE_CONTENT", messageId: "part", delta: DIED_PART },
      { type: "RUN_ERROR", message: "Runner connection dropped" },
    ]);
  }
  if (person.at(-1)?.content === ASKED) {
    const events = [
      { type: "RUN_STARTED", threadId: input.threadId, runId: input.runId },
      ...said("about", ABOUT_TO),
      {
        type: "TOOL_CALL_START",
        toolCallId: "save",
        toolCallName: "fixture_step",
        parentMessageId: "about",
      },
      { type: "TOOL_CALL_ARGS", toolCallId: "save", delta: "{}" },
      { type: "TOOL_CALL_END", toolCallId: "save" },
      { type: "RUN_FINISHED", threadId: input.threadId, runId: input.runId },
    ];
    scene.recorded = events;
    scene.stored = [
      ...person,
      {
        id: "about",
        role: "assistant",
        content: ABOUT_TO,
        toolCalls: [
          {
            id: "save",
            type: "function",
            function: { name: "fixture_step", arguments: "{}" },
          },
        ],
      },
    ];
    return sse(events);
  }
  const messageId = `reply-${input.runId}`;
  scene.stored = [
    ...scene.stored,
    ...person.slice(-1),
    { id: messageId, role: "assistant", content: CARRIED_ON },
  ];
  return sse([
    { type: "RUN_STARTED", threadId: input.threadId, runId: input.runId },
    ...said(messageId, CARRIED_ON),
    { type: "RUN_FINISHED", threadId: input.threadId, runId: input.runId },
  ]);
}

/** What the server answers at the API's and the runtime's addresses, from the test's own scene. */
async function answer(
  request: Request,
  scene: Scene,
): Promise<Response | undefined> {
  const path = new URL(request.url).pathname;
  const approvals = approvalInboxResponse(path, inbox(scene));
  if (approvals) return approvals;
  if (path === `${ORGANIZATION}/people/me/approvals/approval-dm/decide`) {
    const { decision } = (await request.json()) as { decision: string };
    // Decided, and handed to the loop that carries the conversation on.
    scene.status = "approved";
    scene.decidedAt = new Date().toISOString();
    scene.approvals += 1;
    return json(approvalBody({ ...inbox(scene).requests[0], decision }));
  }
  if (path === "/api/copilotkit/info")
    return json({
      version: "fixture",
      agents: { [BOT_ID]: { description: "Fixture", capabilities: {} } },
      mode: "sse",
      telemetryDisabled: true,
    });
  if (path.endsWith("/connect")) {
    // The run the server carries the turn on in, joined while it goes: here whole, to its answer.
    if (scene.going === "carried-on") {
      scene.going = null;
      scene.endings.set("carried-on", "succeeded");
      return sse([
        { type: "RUN_STARTED", threadId: THREAD, runId: "carried-on" },
        { type: "MESSAGES_SNAPSHOT", messages: scene.stored },
        ...said("done", DONE),
        { type: "RUN_FINISHED", threadId: THREAD, runId: "carried-on" },
      ]);
    }
    /*
     * A join that brings nothing and stays open, as the run's event service holds one open with no run
     * going when the run cut off with its server was never closed there: it says neither that its
     * replay is done nor that the thread is idle.
     */
    if (scene.joinStaysOpen)
      return new Response(new ReadableStream({ start() {} }), {
        headers: { "content-type": "text/event-stream" },
      });
    return sse(scene.recorded);
  }
  if (path.endsWith("/run")) return run(scene, await request.json());
  if (path.startsWith(`${ORGANIZATION}/people/me/approval-modes/`))
    return json({ asksEveryStep: false });
  if (/\/agent\/[^/]+\/stop\//.test(path)) return json({ stopped: true });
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
        id: "sam",
        name: "Sam Rivera",
        email: "sam.rivera@northwind.example",
        role: "member",
      }),
      openbotVersion: "v1.2.0",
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
  if (/\/conversations\/[^/]+\/(activity|signal-busy)$/.test(path))
    return new Response(null, { status: 204 });
  if (/\/conversations\/[^/]+\/voice-sessions$/.test(path))
    return json({ sessions: [], nextCursor: null });
  if (/\/conversations\/[^/]+\/refused-turns$/.test(path))
    return json({ refusedTurns: [], nextCursor: null });
  // The conversation's own read, its work as the server holds it now.
  if (
    path === `${ORGANIZATION}/conversations/${CONVERSATION}` &&
    request.method === "GET"
  )
    return json({
      conversation: {
        id: CONVERSATION,
        name: "General Assistant",
        botIds: [BOT_ID],
        threadId: THREAD,
        active: true,
        lastMessageAt: "2026-11-25T18:00:00.000Z",
        work: scene.held ?? scene.work,
      },
    });
  if (path === `${ORGANIZATION}/conversations/${CONVERSATION}/join-tokens`)
    return json(
      {
        joinToken: "jt",
        expiresAt: "2026-12-02T06:20:30.000Z",
        threadId: THREAD,
        runId: scene.going,
        ...(scene.lastRun ? { lastRun: scene.lastRun } : {}),
        realtime: { clientUrl: "ws://127.0.0.1/client", topic: "thread" },
      },
      201,
    );
  const ran = path.match(
    new RegExp(`^${ORGANIZATION}/conversations/[^/]+/runs/([^/]+)$`),
  );
  if (ran) {
    const id = decodeURIComponent(ran[1] ?? "");
    const outcome = scene.endings.get(id) ?? null;
    return json({
      run: {
        id,
        outcome,
        endedAt: outcome ? "2026-12-02T06:01:00.000Z" : null,
      },
    });
  }
  if (/\/threads\/[^/]+\/messages$/.test(path))
    return json({ messages: scene.stored });
  return undefined;
}

/** The fixture bundled for the browser. `@/lib/marks` is Vite's `import.meta.glob`, so no marks. */
async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "carried-turn.fixture.tsx")],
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

/** The directory of an installed package, from the app or the repository root. */
function packageDir(name: string): string {
  const dir = [
    join(APP, "node_modules", name),
    join(APP, "..", "node_modules", name),
  ].find(existsSync);
  if (!dir) throw new Error(`no package ${name}`);
  return dir;
}

/** Where `@import "<package>[/<file>]"` lands, by the package's `style` export as Vite reads it. */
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
/** The fixture's bundle, built once for every test: read, never changed. */
let script: string;

/**
 * One test's server: its own port, and the scene it answers from. Each test has its own, so the
 * tests run side by side (`describe.concurrent`) without one's scene changing under another.
 */
type Lane = {
  origin: string;
  scene: Scene;
  stop: () => void;
};

/** A server of the test's own: the app's page, its API and runtime, and what its socket says. */
function serve(): Lane {
  const scene = freshScene();
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  const server: Server<undefined> = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === "/conversation.js")
        return new Response(script, {
          headers: { "content-type": "text/javascript" },
        });
      if (path === "/fixture/live")
        return json({ work: scene.work, approvals: scene.approvals });
      const font = join(inter, path.split("/").pop() ?? "");
      if (path.startsWith("/files/") && existsSync(font))
        return new Response(Bun.file(font));
      if (path.startsWith("/api/"))
        return (
          (await answer(request, scene)) ?? json({ detail: "Not found." }, 404)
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

/** Styled for everything now on the page. */
async function style(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await addStyle(page, await stylesheet([...new Set(classes)]));
}

async function shoot(page: Page, name: string) {
  await style(page);
  await still(page);
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

/**
 * WHETHER THE NOTICE OR A CARRY ON WAS EVER ON THE PAGE, at any moment from this call on, as the
 * person could have seen and pressed it. A look now and then misses a flash between two looks: the
 * two-server kill journey caught one, in WebKit, 50 ms of "stopped" and Continue between the run's
 * cut-off and the page's first read that the server held the turn, which every look here missed.
 * Every change to the page is looked at as it happens.
 */
async function watchForNotice(page: Page): Promise<() => Promise<boolean>> {
  await page.evaluate(() => {
    const flag = window as unknown as { noticeSeen?: boolean };
    flag.noticeSeen = false;
    const look = () => {
      if (
        document.querySelector('[data-testid="transcript-stopped"]') ||
        [...document.querySelectorAll("button")].some(
          (button) => button.textContent?.trim() === "Continue",
        )
      )
        flag.noticeSeen = true;
    };
    look();
    new MutationObserver(look).observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  });
  return () =>
    page.evaluate(
      () => (window as unknown as { noticeSeen?: boolean }).noticeSeen === true,
    );
}

/** Nothing drawn wider than the window. */
async function fits(page: Page) {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth > innerWidth,
    ),
  ).toBe(false);
}

const windows = [
  { width: 1280, height: 800 },
  { width: 390, height: 844 },
];

describe.concurrent.skipIf(!asked)(
  "Continue while the server carries a turn on",
  () => {
    endWaitsAfterAll();
    for (const engine of engines)
      for (const theme of ["light", "dark"] as const)
        for (const window of windows) {
          /** A page of the test's own, and the names of its shots, `shown` naming the scene. */
          const open = async (shown: string) => {
            const browser = browsers.get(engine);
            if (!browser) throw new Error(`no ${engine}`);
            const page = await browser.newPage({
              viewport: window,
              colorScheme: theme,
              reducedMotion: "reduce",
            });
            page.on("pageerror", (error) => console.error(error));
            const name = (step: string) =>
              `carry-on-${shown}-${step}-${engine}-${theme}-${window.width}`;
            return { page, name };
          };

          test(`a turn cut off here that the server carries on reads as working, then ends on its answer, in ${engine}, ${theme}, ${window.width}px`, async () => {
            const { origin, scene, stop } = serve();
            const { page, name } = await open("carried");
            // The page's next request, carrying the step's result: the server it went to is gone.
            let runsAsked = 0;
            await page.route("**/api/copilotkit/**/run", (route) => {
              runsAsked += 1;
              return runsAsked > 1 ? route.abort("failed") : route.continue();
            });
            try {
              await page.goto(
                `${origin}/channel/${CONVERSATION}?quietMs=400&theme=${theme}`,
              );
              const box = page.getByRole("textbox", { name: "Message" });
              await box.click();
              await box.fill(ASKED);
              await page.getByRole("button", { name: "Send message" }).click();

              const stopped = page.getByTestId("transcript-stopped");
              await stopped.waitFor({ timeout: 15_000 });
              await shoot(page, name("1-cut-off"));
              await expectSettled(() =>
                stopped.getByRole("alert").textContent(),
              ).toBe(TURN_CUT_OFF);
              await stopped
                .getByRole("button", { name: "Continue", exact: true })
                .waitFor();
              await fits(page);

              // Another server takes the turn up: the socket says the server is carrying it on.
              scene.work = CARRYING;
              await page
                .getByRole("button", { name: "Stop the Bot" })
                .waitFor({ timeout: 15_000 });
              // Put away while the server works; on main it stays, and the count below says so.
              // clock: a look for something that may not come, so it stops looking after this long.
              await page
                .getByTestId("transcript-stopped")
                .waitFor({ state: "detached", timeout: 5_000 })
                .catch(() => undefined);
              await shoot(page, name("2-carrying"));
              await expectSettled(() =>
                page.getByTestId("transcript-stopped").count(),
              ).toBe(0);
              await expectSettled(() =>
                page
                  .getByRole("button", { name: "Continue", exact: true })
                  .count(),
              ).toBe(0);
              await expectSettled(() =>
                page.getByRole("log").getAttribute("aria-busy"),
              ).toBe("true");
              await fits(page);

              // Its run starts, and streams in here to the answer; then the server is done.
              scene.stored = [
                ...scene.stored,
                {
                  id: "result-save",
                  role: "tool",
                  toolCallId: "save",
                  content: '{"ok":true}',
                },
              ];
              scene.going = "carried-on";
              // The Bot's words on its turn's line while it runs, and among its steps inside it.
              await page.getByText(DONE).first().waitFor({ timeout: 15_000 });
              // Once the server is done, the page asks how its last run here ended before it says
              // anything about the cut-off turn: that answer is what this step waits for.
              const ended = page.waitForResponse(
                (response) =>
                  /\/conversations\/[^/]+\/runs\/carried-on$/.test(
                    new URL(response.url()).pathname,
                  ),
                { timeout: 15_000 },
              );
              scene.work = [];
              await page
                .getByRole("button", { name: "Stop the Bot" })
                .waitFor({ state: "detached", timeout: 15_000 });
              await ended;
              // clock: a look for something that may not come, so it stops looking after this long.
              await page
                .getByTestId("transcript-stopped")
                .waitFor({ state: "detached", timeout: 5_000 })
                .catch(() => undefined);
              await shoot(page, name("3-answered"));
              await expectSettled(() =>
                page.getByTestId("transcript-stopped").count(),
              ).toBe(0);
              await expectSettled(() =>
                page
                  .getByRole("button", { name: "Continue", exact: true })
                  .count(),
              ).toBe(0);
              // Nothing asked of the Bot again from here.
              expect(scene.runs).toHaveLength(1);
              await fits(page);
            } finally {
              await page.close();
              stop();
            }
          }, 90_000);

          /*
           * THE SERVER RUNNING THE TURN DIES. Its run is cut off ("Runner connection dropped") and the
           * server's queue still holds the turn, but no run is going until another server sees the
           * first is gone and takes it up, and the server that died says nothing more over the socket.
           * The page used to ask once whether a run was going, hear none, and say the turn was
           * interrupted, with Continue, over a turn the server went on to answer.
           */
          test(`a turn whose server died reads as working while the server holds it, then follows the run that carries it on to its answer, in ${engine}, ${theme}, ${window.width}px`, async () => {
            const { origin, scene, stop } = serve();
            scene.held = CARRYING;
            const { page, name } = await open("died");
            try {
              await page.goto(
                `${origin}/channel/${CONVERSATION}?quietMs=400&theme=${theme}`,
              );
              const noticeEverShown = await watchForNotice(page);
              const box = page.getByRole("textbox", { name: "Message" });
              await box.click();
              await box.fill(DIED_ASKED);
              await page.getByRole("button", { name: "Send message" }).click();
              await page
                .getByText(DIED_PART)
                .first()
                .waitFor({ timeout: 15_000 });
              // The run was cut off: the page has asked whether one is going and been told none is.
              await page.waitForResponse(
                (response) =>
                  /\/conversations\/[^/]+\/join-tokens$/.test(
                    new URL(response.url()).pathname,
                  ),
                { timeout: 15_000 },
              );
              // A while into the gap: the page has read the conversation again and again, and still no
              // run is going, as while a real server's dead-server check runs.
              for (let read = 0; read < 3; read += 1)
                await page.waitForResponse(
                  (response) =>
                    new URL(response.url()).pathname ===
                      `${ORGANIZATION}/conversations/${CONVERSATION}` &&
                    response.request().method() === "GET",
                  { timeout: 15_000 },
                );
              await shoot(page, name("1-gap"));
              await expectSettled(() =>
                page.getByTestId("transcript-stopped").count(),
              ).toBe(0);
              await expectSettled(() =>
                page
                  .getByRole("button", { name: "Continue", exact: true })
                  .count(),
              ).toBe(0);
              await expectSettled(() =>
                page.getByRole("log").getAttribute("aria-busy"),
              ).toBe("true");
              await page
                .getByRole("button", { name: "Stop the Bot" })
                .waitFor();
              await fits(page);

              // Another server takes the turn up and redoes the cut-off answer, to its end.
              scene.going = "carried-on";
              await page.getByText(DONE).first().waitFor({ timeout: 15_000 });
              scene.held = [];
              await page
                .getByRole("button", { name: "Stop the Bot" })
                .waitFor({ state: "detached", timeout: 15_000 });
              await shoot(page, name("2-answered"));
              await expectSettled(() =>
                page.getByTestId("transcript-stopped").count(),
              ).toBe(0);
              await expectSettled(() =>
                page
                  .getByRole("button", { name: "Continue", exact: true })
                  .count(),
              ).toBe(0);
              // Not for a moment either: not between the cut-off and the page's first read.
              expect(await noticeEverShown()).toBe(false);
              // The person never sent it again: the one run this page asked for is the only one.
              expect(scene.runs).toHaveLength(1);
              await fits(page);
            } finally {
              await page.close();
              stop();
            }
          }, 90_000);

          test(`a turn whose server died says it was interrupted once the server no longer holds it, in ${engine}, ${theme}, ${window.width}px`, async () => {
            const { origin, scene, stop } = serve();
            scene.held = CARRYING;
            const { page, name } = await open("died-given-up");
            try {
              await page.goto(
                `${origin}/channel/${CONVERSATION}?quietMs=400&theme=${theme}`,
              );
              const box = page.getByRole("textbox", { name: "Message" });
              await box.click();
              await box.fill(DIED_ASKED);
              await page.getByRole("button", { name: "Send message" }).click();
              await page
                .getByText(DIED_PART)
                .first()
                .waitFor({ timeout: 15_000 });
              await page
                .getByRole("button", { name: "Stop the Bot" })
                .waitFor();
              // The server gives the turn up with no run carrying it on.
              scene.held = [];
              const stopped = page.getByTestId("transcript-stopped");
              await stopped.waitFor({ timeout: 15_000 });
              await shoot(page, name("1-interrupted"));
              await expectSettled(() =>
                stopped.getByRole("alert").textContent(),
              ).toBe(TURN_INTERRUPTED);
              await stopped
                .getByRole("button", { name: "Continue", exact: true })
                .waitFor();
              await fits(page);
            } finally {
              await page.close();
              stop();
            }
          }, 90_000);

          /*
           * THE RUN THAT CARRIES THE TURN ON COMES AND GOES BETWEEN TWO LOOKS. Found in the two-server
           * kill test, killed mid-step: the step's answer came from the step ledger, and the run that
           * carried the turn to its answer took 0.6 s, between two of the page's asks. The page heard
           * the turn let go with no run going and said it was interrupted, under the answer.
           */
          test(`a turn whose server died, carried to its answer between two looks, ends on its answer with no notice, in ${engine}, ${theme}, ${window.width}px`, async () => {
            const { origin, scene, stop } = serve();
            scene.held = CARRYING;
            const { page, name } = await open("died-quick");
            try {
              await page.goto(
                `${origin}/channel/${CONVERSATION}?quietMs=400&theme=${theme}`,
              );
              const noticeEverShown = await watchForNotice(page);
              const box = page.getByRole("textbox", { name: "Message" });
              await box.click();
              await box.fill(DIED_ASKED);
              await page.getByRole("button", { name: "Send message" }).click();
              await page
                .getByText(DIED_PART)
                .first()
                .waitFor({ timeout: 15_000 });
              // The page has read that the server holds the turn.
              await page.waitForResponse(
                (response) =>
                  new URL(response.url()).pathname ===
                    `${ORGANIZATION}/conversations/${CONVERSATION}` &&
                  response.request().method() === "GET",
                { timeout: 15_000 },
              );

              // Another server carries the turn to its answer and lets it go, all between two looks.
              scene.stored = [
                ...scene.stored,
                { id: "done", role: "assistant", content: DONE },
              ];
              scene.endings.set("carried-on", "succeeded");
              // What a join replays now: the run that carried the turn on, whole, from the thread.
              scene.recorded = [
                { type: "RUN_STARTED", threadId: THREAD, runId: "carried-on" },
                { type: "MESSAGES_SNAPSHOT", messages: scene.stored },
                { type: "RUN_FINISHED", threadId: THREAD, runId: "carried-on" },
              ];
              scene.lastRun = {
                id: "carried-on",
                outcome: "succeeded",
                endedAt: "2026-12-02T06:01:00.000Z",
              };
              scene.held = [];

              await page.getByText(DONE).first().waitFor({ timeout: 15_000 });
              await page
                .getByRole("button", { name: "Stop the Bot" })
                .waitFor({ state: "detached", timeout: 15_000 });
              await shoot(page, name("1-answered"));
              await expectSettled(() =>
                page.getByTestId("transcript-stopped").count(),
              ).toBe(0);
              // One answer: the half the cut-off run drew is not left above the one that was redone.
              await expectSettled(() => page.getByText(DIED_PART).count()).toBe(
                0,
              );
              await expectSettled(() =>
                page
                  .getByRole("button", { name: "Continue", exact: true })
                  .count(),
              ).toBe(0);
              expect(await noticeEverShown()).toBe(false);
              expect(scene.runs).toHaveLength(1);
              await fits(page);
            } finally {
              await page.close();
              stop();
            }
          }, 90_000);

          test(`a turn whose server died, carried to its answer before the page first looks, ends on its answer with no notice, in ${engine}, ${theme}, ${window.width}px`, async () => {
            const { origin, scene, stop } = serve();
            const { page, name } = await open("died-gone");
            try {
              // The app's own quiet period: a join that stays open is let go of only after it.
              await page.goto(
                `${origin}/channel/${CONVERSATION}?theme=${theme}`,
              );
              const noticeEverShown = await watchForNotice(page);
              const box = page.getByRole("textbox", { name: "Message" });
              await box.click();
              await box.fill(DIED_GONE_ASKED);
              await page.getByRole("button", { name: "Send message" }).click();
              // Read from the stored thread well inside the quiet period, though the join stays open.
              await page.getByText(DONE).first().waitFor({ timeout: 15_000 });
              // How the carrying run ended is asked once the page has heard the turn was let go.
              await page
                .waitForResponse(
                  (response) =>
                    /\/conversations\/[^/]+\/runs\/carried-on$/.test(
                      new URL(response.url()).pathname,
                    ),
                  { timeout: 15_000 },
                )
                .catch(() => undefined);
              await page
                .getByRole("button", { name: "Stop the Bot" })
                .waitFor({ state: "detached", timeout: 15_000 });
              await shoot(page, name("1-answered"));
              await expectSettled(() =>
                page.getByTestId("transcript-stopped").count(),
              ).toBe(0);
              await expectSettled(() =>
                page
                  .getByRole("button", { name: "Continue", exact: true })
                  .count(),
              ).toBe(0);
              await expectSettled(() => page.getByText(DIED_PART).count()).toBe(
                0,
              );
              expect(await noticeEverShown()).toBe(false);
              expect(scene.runs).toHaveLength(1);
              await fits(page);
            } finally {
              await page.close();
              stop();
            }
          }, 90_000);

          test(`Continue pressed while the server has the turn waits as queued and goes once, in ${engine}, ${theme}, ${window.width}px`, async () => {
            const { origin, scene, stop } = serve();
            scene.status = "pending";
            scene.stored = [
              { id: "ask", role: "user", content: DM_ASKED },
              {
                id: "sending",
                role: "assistant",
                content: "",
                toolCalls: [
                  {
                    id: "call-dm",
                    type: "function",
                    function: {
                      name: "SLACK_SEND_DIRECT_MESSAGE",
                      arguments: '{"to":"@ana","text":"Decisions from Monday"}',
                    },
                  },
                ],
              },
            ];
            // The thread's last run ended when the server running it went away, on the DM's approval.
            scene.recorded = [
              { type: "RUN_STARTED", threadId: THREAD, runId: "run-1" },
              { type: "MESSAGES_SNAPSHOT", messages: scene.stored },
              { type: "RUN_ERROR", message: "Runner connection dropped" },
            ];
            const { page, name } = await open("queued");
            try {
              await page.goto(
                `${origin}/channel/${CONVERSATION}?quietMs=400&theme=${theme}`,
              );
              const stopped = page.getByTestId("transcript-stopped");
              await stopped.waitFor({ timeout: 15_000 });
              await page
                .getByRole("button", { name: "Allow once" })
                .waitFor({ timeout: 15_000 });
              await shoot(page, name("1-interrupted"));
              await expectSettled(() =>
                stopped.getByRole("alert").textContent(),
              ).toBe(TURN_INTERRUPTED);

              // Allowed: the server carries the conversation on, and the Bot has the turn.
              await page.getByRole("button", { name: "Allow once" }).click();
              await page
                .locator(".tool-line-running")
                .first()
                .waitFor({ timeout: 15_000 });

              // Continue, pressed now, waits as a queued message.
              await page
                .getByTestId("transcript-stopped")
                .getByRole("button", { name: "Continue", exact: true })
                .click();
              const waiting = page.getByRole("button", {
                name: `Remove queued message: ${CARRY_ON}`,
              });
              // clock: a look for something that may not come, so it stops looking after this long.
              await waiting.waitFor({ timeout: 5_000 }).catch(() => undefined);
              await shoot(page, name("2-queued"));
              await expectSettled(() => waiting.count()).toBe(1);
              await expectSettled(() =>
                page
                  .getByRole("button", { name: "Continue", exact: true })
                  .count(),
              ).toBe(0);
              expect(scene.runs).toHaveLength(0);
              await fits(page);

              // The server finishes carrying the conversation on: the waiting Continue goes, once.
              scene.stored = [
                ...scene.stored,
                {
                  id: "sent",
                  role: "tool",
                  toolCallId: "call-dm",
                  content: "Sent.",
                },
              ];
              scene.recorded = [
                { type: "RUN_STARTED", threadId: THREAD, runId: "run-1" },
                { type: "MESSAGES_SNAPSHOT", messages: scene.stored },
                { type: "RUN_FINISHED", threadId: THREAD, runId: "run-1" },
              ];
              scene.status = "completed";
              scene.approvals += 1;
              await page.getByText(CARRIED_ON).waitFor({ timeout: 15_000 });
              await waiting.waitFor({ state: "detached", timeout: 15_000 });
              // Proves it went once: a second send of the queued words would have arrived by now.
              await page.waitForTimeout(1_000);
              await shoot(page, name("3-carried-on"));
              expect(scene.runs).toHaveLength(1);
              expect(scene.runs[0]?.messages.at(-1)).toMatchObject({
                role: "user",
                content: CARRY_ON,
              });
              await fits(page);
            } finally {
              await page.close();
              stop();
            }
          }, 90_000);
        }
  },
);
