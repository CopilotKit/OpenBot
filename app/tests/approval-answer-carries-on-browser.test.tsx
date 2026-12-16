import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Server } from "bun";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import type { ApprovalQueueData, ApprovalSettingsData } from "@/lib/approvals";
import { personBody } from "./accounts-api";
import { approvalBody, approvalInboxResponse } from "./approvals-api";
import { botGrantsBody } from "./bot-grants-api";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";

/**
 * An approval card in a long conversation, answered in a real browser: the answer picked is the one
 * sent, and the conversation goes on in front of the person after it, with no reload.
 *
 * Found in the parity runs on staging (round 2, 2026-12-04, build staging-20261205-79):
 *
 * - PX-08, PX-28: a click on "Allow once" picked "Allow for this conversation". The runner clicks an
 *   element by scrolling it into view and clicking where it then is. The conversation sat at its
 *   end, following, and took that scroll for the browser correcting a layout: it went back to the
 *   end, one row's height, before the click arrived, and the click landed on the row below. A
 *   screen reader or find in page moves the view the same way.
 * - PX-08, PX-28, PX-51: after the answer, the tab said "Thinking" and nothing else until the turn
 *   the server carried on was over; its steps, its words and the next card showed only on a reload,
 *   which joins the run going. On staging, three commands after Allow once took 38 seconds, with
 *   none of their steps in the tab that answered while a tab opened meanwhile streamed them.
 *
 * The real conversation in the app's frame (carried-turn.fixture.tsx), against a real HTTP server on
 * this machine that answers at the API's and the runtime's addresses. The runtime speaks plain
 * AG-UI, as any Bot connected to OpenBot does: run started, a snapshot, words, a tool call, run
 * finished. Nothing in it is OpenBot's own.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/approval-answer-carries-on-browser.test.tsx
 *
 * Chromium by default. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With OPENBOT_APP_SHOTS=<dir>
 * each step is saved as answer-<scene>-<step>-<engine>-<theme>-<width>.png before it is checked.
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

const ASKED = "Post the launch notes in #launch, then in #press.";
const POSTED = "Posted in #launch. Now the notes for #press.";

const BOT = {
  ...getGetBotResponseMock().bot,
  id: BOT_ID,
  name: "General Assistant",
  mine: true,
  canManage: true,
  systemOwned: false,
  visibility: "private" as const,
};

/** A long conversation before the ask, so the view scrolls and sits at its end. */
const EARLIER = Array.from({ length: 12 }, (_, at) => [
  {
    id: `earlier-ask-${at}`,
    role: "user",
    content: `What changed in the launch plan, part ${at + 1}?`,
  },
  {
    id: `earlier-reply-${at}`,
    role: "assistant",
    content: `Part ${at + 1}: the press kit moved to Thursday, the demo script has a new opening, and the partner list now includes the two retail accounts from last week's call.`,
  },
]).flat();

const post = (id: string, channel: string) => ({
  id: `a-${id}`,
  role: "assistant",
  content: "",
  toolCalls: [
    {
      id,
      type: "function",
      function: {
        name: "SLACK_SEND_MESSAGE",
        arguments: JSON.stringify({ channel, text: "Launch notes" }),
      },
    },
  ],
});

type Request = {
  id: string;
  toolCallId: string;
  channel: string;
  status: "pending" | "approved" | "consumed" | "completed";
  decision?: string;
  decidedAt: string | null;
};

/** Everything the test's server holds now. */
type Scene = {
  /** The thread's history, as the platform's read returns it. */
  stored: unknown[];
  /** What a join replays when no run is going. */
  recorded: unknown[];
  /** The approvals, as the inbox lists them. */
  requests: Request[];
  /** Bumped when the person's approvals change, as the socket's hint says. */
  approvals: number;
  /** The run going on the thread, as a join token names it. */
  going: string | null;
  /** Every answer sent, in order. */
  decided: string[];
  /** Every join of the run the server carries the conversation on in, held open while it goes. */
  carried: ReadableStreamDefaultController<Uint8Array>[];
};
let scene: Scene;

function freshScene(): Scene {
  const stored = [
    ...EARLIER,
    { id: "ask", role: "user", content: ASKED },
    post("call-launch", "#launch"),
  ];
  return {
    stored,
    recorded: [
      { type: "RUN_STARTED", threadId: THREAD, runId: "run-1" },
      { type: "MESSAGES_SNAPSHOT", messages: stored },
      { type: "RUN_FINISHED", threadId: THREAD, runId: "run-1" },
    ],
    requests: [
      {
        id: "approval-launch",
        toolCallId: "call-launch",
        channel: "#launch",
        status: "pending",
        decidedAt: null,
      },
    ],
    approvals: 0,
    going: null,
    decided: [],
    carried: [],
  };
}

/** Let go of every join still held, as the server does when a test ends. */
function letGo() {
  for (const controller of scene.carried) {
    try {
      controller.close();
    } catch {
      // Already closed by the page.
    }
  }
  scene.carried = [];
}

function inbox(): ApprovalQueueData & Partial<ApprovalSettingsData> {
  return {
    enabled: true,
    requests: scene.requests.map((request) => ({
      id: request.id,
      status: request.status,
      createdAt: "2026-12-05T06:00:00.000Z",
      decidedAt: request.decidedAt,
      ...(request.decision ? { decision: request.decision } : {}),
      action: {
        botId: BOT_ID,
        toolRef: "composio-slack/SLACK_SEND_MESSAGE",
        effect: "write",
        scope: "composio-slack",
        threadId: THREAD,
        toolCallId: request.toolCallId,
        args: { channel: request.channel, text: "Launch notes" },
        target: {},
        policy: {
          behaviour: "ask",
          source: "default",
          reason: "Sending something to other people asks you first.",
        },
      },
    })),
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
const frame = (event: unknown) =>
  new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`);
const sse = (events: unknown[]) =>
  new Response(
    events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
    {
      headers: { "content-type": "text/event-stream" },
    },
  );

/**
 * The run the server carries the conversation on in, as a join hears it: what it has done so far,
 * and then it goes on, held open here until the test lets it reach the next card. A join while it
 * goes hears it from its start, as the runtime replays a run in progress.
 */
function carriedRun(): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      scene.carried.push(controller);
      controller.enqueue(
        frame({ type: "RUN_STARTED", threadId: THREAD, runId: "carried-on" }),
      );
      controller.enqueue(
        frame({
          type: "MESSAGES_SNAPSHOT",
          messages: [
            ...scene.stored,
            {
              id: "result-launch",
              role: "tool",
              toolCallId: "call-launch",
              content: '{"ok":true,"channel":"#launch"}',
            },
          ],
        }),
      );
      controller.enqueue(
        frame({
          type: "TEXT_MESSAGE_START",
          messageId: "posted",
          role: "assistant",
        }),
      );
      controller.enqueue(
        frame({
          type: "TEXT_MESSAGE_CONTENT",
          messageId: "posted",
          delta: POSTED,
        }),
      );
      controller.enqueue(
        frame({ type: "TEXT_MESSAGE_END", messageId: "posted" }),
      );
    },
  });
  return new Response(stream, {
    headers: { "content-type": "text/event-stream" },
  });
}

/** The carried-on run reaches the next post, which asks, and ends there; the first is then done. */
function reachNextCard() {
  const joins = scene.carried;
  if (joins.length === 0) throw new Error("no carried-on run joined");
  scene.stored = [
    ...scene.stored,
    {
      id: "result-launch",
      role: "tool",
      toolCallId: "call-launch",
      content: '{"ok":true,"channel":"#launch"}',
    },
    { id: "posted", role: "assistant", content: POSTED },
    post("call-press", "#press"),
  ];
  scene.requests = [
    {
      id: "approval-press",
      toolCallId: "call-press",
      channel: "#press",
      status: "pending",
      decidedAt: null,
    },
    ...scene.requests,
  ];
  scene.approvals += 1;
  const rest = [
    {
      type: "TOOL_CALL_START",
      toolCallId: "call-press",
      toolCallName: "SLACK_SEND_MESSAGE",
      parentMessageId: "a-call-press",
    },
    {
      type: "TOOL_CALL_ARGS",
      toolCallId: "call-press",
      delta: JSON.stringify({ channel: "#press", text: "Launch notes" }),
    },
    { type: "TOOL_CALL_END", toolCallId: "call-press" },
    { type: "RUN_FINISHED", threadId: THREAD, runId: "carried-on" },
  ];
  for (const controller of joins) {
    try {
      for (const event of rest) controller.enqueue(frame(event));
      controller.close();
    } catch {
      // A join the page already let go of.
    }
  }
  scene.carried = [];
  scene.going = null;
  scene.recorded = [
    { type: "RUN_STARTED", threadId: THREAD, runId: "carried-on" },
    { type: "MESSAGES_SNAPSHOT", messages: scene.stored },
    { type: "RUN_FINISHED", threadId: THREAD, runId: "carried-on" },
  ];
  // The server finishes the first answer once its turn has stopped on the next card.
  const first = scene.requests.find(
    (request) => request.id === "approval-launch",
  );
  if (first) first.status = "completed";
  scene.approvals += 1;
}

/** What the server answers at the API's and the runtime's addresses. */
async function answer(
  request: globalThis.Request,
): Promise<Response | undefined> {
  const path = new URL(request.url).pathname;
  const approvals = approvalInboxResponse(path, inbox());
  if (approvals) return approvals;
  const decide = path.match(
    new RegExp(`^${ORGANIZATION}/people/me/approvals/([^/]+)/decide$`),
  );
  if (decide) {
    const { decision } = (await request.json()) as { decision: string };
    const decided = scene.requests.find((each) => each.id === decide[1]);
    if (!decided) return json({ detail: "Not found." }, 404);
    scene.decided.push(decision);
    decided.status = "approved";
    decided.decision = decision;
    decided.decidedAt = new Date().toISOString();
    scene.approvals += 1;
    // The server carries the action out, and then the conversation on, in a run of its own.
    const answeredIn = scene;
    if (decided.id === "approval-launch")
      setTimeout(() => {
        // Not into the next test's scene.
        if (scene !== answeredIn) return;
        decided.status = "consumed";
        scene.going = "carried-on";
      }, 300);
    return json(
      approvalBody(inbox().requests.find((each) => each.id === decided.id)),
    );
  }
  if (path === "/api/copilotkit/info")
    return json({
      version: "fixture",
      agents: { [BOT_ID]: { description: "Fixture", capabilities: {} } },
      mode: "sse",
      telemetryDisabled: true,
    });
  if (path.endsWith("/connect")) {
    if (scene.going === "carried-on") return carriedRun();
    return sse(scene.recorded);
  }
  if (path.endsWith("/run"))
    return json({ detail: "Nothing is sent in this test." }, 409);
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
  if (path === `${ORGANIZATION}/conversations/${CONVERSATION}/join-tokens`)
    return json(
      {
        joinToken: "jt",
        expiresAt: "2026-12-05T06:20:30.000Z",
        threadId: THREAD,
        runId: scene.going,
        realtime: { clientUrl: "ws://127.0.0.1/client", topic: "thread" },
      },
      201,
    );
  const ran = path.match(
    new RegExp(`^${ORGANIZATION}/conversations/[^/]+/runs/([^/]+)$`),
  );
  if (ran) {
    const id = decodeURIComponent(ran[1] ?? "");
    const over = id !== scene.going;
    return json({
      run: {
        id,
        outcome: over ? "succeeded" : null,
        endedAt: over ? "2026-12-05T06:01:00.000Z" : null,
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
let server: Server<undefined> | undefined;
let origin = "";

beforeAll(async () => {
  if (!asked) return;
  const script = await bundle();
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  server = Bun.serve({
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
        return json({ work: [], approvals: scene.approvals });
      const font = join(inter, path.split("/").pop() ?? "");
      if (path.startsWith("/files/") && existsSync(font))
        return new Response(Bun.file(font));
      if (path.startsWith("/api/"))
        return (await answer(request)) ?? json({ detail: "Not found." }, 404);
      const theme = new URL(request.url).searchParams.get("theme") ?? "light";
      return new Response(
        `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/conversation.js"></script></body></html>`,
        { headers: { "content-type": "text/html" } },
      );
    },
  });
  origin = `http://127.0.0.1:${server.port}`;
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
  await server?.stop(true);
}, BROWSER_TEARDOWN_MS);

/** Styled for everything now on the page. */
async function style(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
}

async function shoot(page: Page, name: string) {
  await style(page);
  await still(page);
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

/** Nothing drawn wider than the window. */
async function fits(page: Page) {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth > innerWidth,
    ),
  ).toBe(false);
}

/** The card waiting in the transcript. */
const card = (page: Page) =>
  page.getByRole("region", { name: "Waiting for your approval" });

/** Which answer the card has picked, and what its button says it will send. */
async function picked(page: Page) {
  return page.evaluate(() => {
    const region = document.querySelector(
      '[aria-label="Waiting for your approval"]',
    );
    const checked = region?.querySelector<HTMLInputElement>(
      'input[type="radio"]:checked',
    );
    return {
      radio: checked?.getAttribute("aria-label") ?? null,
      button:
        [...(region?.querySelectorAll("button") ?? [])]
          .map((button) => button.textContent?.trim() ?? "")
          .at(-1) ?? null,
    };
  });
}

const windows = [
  { width: 1280, height: 800 },
  { width: 390, height: 844 },
];

describe.skipIf(!asked)("An approval answered in a long conversation", () => {
  for (const engine of engines)
    for (const theme of ["light", "dark"] as const)
      for (const window of windows) {
        const open = async (name: string) => {
          const browser = browsers.get(engine);
          if (!browser) throw new Error(`no ${engine}`);
          const page = await browser.newPage({
            viewport: window,
            colorScheme: theme,
            reducedMotion: "reduce",
          });
          page.on("pageerror", (error) => console.error(error));
          await page.goto(
            `${origin}/channel/${CONVERSATION}?quietMs=400&theme=${theme}`,
          );
          await card(page)
            .getByRole("button", { name: "Allow once" })
            .waitFor({ timeout: 20_000 });
          await shoot(
            page,
            `answer-${name}-1-waiting-${engine}-${theme}-${window.width}`,
          );
          return page;
        };
        const shot = (name: string, step: string) =>
          `answer-${name}-${step}-${engine}-${theme}-${window.width}`;

        test(`a click on Allow once that first scrolls it into view picks Allow once, in ${engine}, ${theme}, ${window.width}px`, async () => {
          scene = freshScene();
          const page = await open("choice");
          try {
            expect(await picked(page)).toEqual({
              radio: "Allow once",
              button: "Allow once",
            });
            // Nothing in the conversation changes while it waits on the person.
            await page.waitForTimeout(1_200);
            /*
             * As the runner's tool clicks an element: into view first, and the click goes where it
             * then is. On staging that moved the view up by one row's height (58px), the distance
             * from "Allow once" to the row under it, so that is the move here, in any window. A
             * screen reader moving to it, or find in page, moves the view the same way.
             */
            const aim = await page.evaluate(() => {
              const radios = document.querySelectorAll<HTMLInputElement>(
                '[aria-label="Waiting for your approval"] input[type="radio"]',
              );
              const [once, next] = [...radios];
              const view = document.querySelector<HTMLElement>(
                "[data-slot=message-scroller-viewport]",
              );
              if (!once || !next || !view) throw new Error("no card or view");
              const row =
                next.getBoundingClientRect().y - once.getBoundingClientRect().y;
              const before = view.scrollTop;
              view.scrollBy({ top: -row, behavior: "instant" });
              const box = once.getBoundingClientRect();
              return {
                x: box.x + box.width / 2,
                y: box.y + box.height / 2,
                moved: before - view.scrollTop,
                row,
              };
            });
            // To the pixel: a browser scrolls by whole pixels.
            expect(Math.abs(aim.moved - aim.row)).toBeLessThan(1);
            // The view settles as the conversation would have it, and then the click arrives.
            await page.evaluate(
              () =>
                new Promise<void>((done) =>
                  requestAnimationFrame(() =>
                    requestAnimationFrame(() => done()),
                  ),
                ),
            );
            await page.mouse.click(aim.x, aim.y);
            await shoot(page, shot("choice", "2-clicked"));
            expect(await picked(page)).toEqual({
              radio: "Allow once",
              button: "Allow once",
            });
            await card(page)
              .getByRole("button", { name: "Allow once" })
              .click();
            await card(page).waitFor({ state: "detached", timeout: 15_000 });
            expect(scene.decided).toEqual(["allow_once"]);
            await fits(page);
          } finally {
            letGo();
            await page.close();
          }
        }, 90_000);

        test(`after Allow once the conversation goes on in front of the person, with the next card, in ${engine}, ${theme}, ${window.width}px`, async () => {
          scene = freshScene();
          const page = await open("live");
          try {
            await card(page)
              .getByRole("button", { name: "Allow once" })
              .click();
            await card(page).waitFor({ state: "detached", timeout: 15_000 });
            expect(scene.decided).toEqual(["allow_once"]);

            /*
             * The server carries the conversation on. Its words stream into this tab while the turn
             * goes on: the first answer is not finished, and the thread's history doesn't hold them.
             */
            // On the turn's line, the Bot's latest words, and among its steps inside it.
            await page.getByText(POSTED).first().waitFor();
            await shoot(page, shot("live", "2-carrying-on"));
            expect(
              scene.requests.find((request) => request.id === "approval-launch")
                ?.status,
            ).not.toBe("completed");
            expect(JSON.stringify(scene.stored)).not.toContain(POSTED);

            // It reaches the next post, which asks: the card is here, with no reload.
            reachNextCard();
            await card(page)
              .getByRole("button", { name: "Allow once" })
              .waitFor({ timeout: 15_000 });
            await shoot(page, shot("live", "3-next-card"));
            await expectSettled(() => card(page).textContent()).toContain(
              "#press",
            );
            // In view, where the person is looking: the conversation followed it in.
            expect(
              await card(page)
                .getByRole("button", { name: "Allow once" })
                .evaluate((button) => {
                  const view = button.closest<HTMLElement>(
                    "[data-slot=message-scroller-viewport]",
                  );
                  if (!view) return false;
                  const box = button.getBoundingClientRect();
                  const room = view.getBoundingClientRect();
                  return box.top >= room.top && box.bottom <= room.bottom;
                }),
            ).toBe(true);
            await expectSettled(() => page.getByText(POSTED).count()).toBe(1);
            expect(await picked(page)).toEqual({
              radio: "Allow once",
              button: "Allow once",
            });
            await fits(page);
          } finally {
            letGo();
            await page.close();
          }
        }, 90_000);
      }
});
