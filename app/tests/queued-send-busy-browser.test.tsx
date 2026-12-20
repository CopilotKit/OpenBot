import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Server } from "bun";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import type { ApprovalQueueData, ApprovalSettingsData } from "@/lib/approvals";
import { personBody } from "./accounts-api";
import { approvalInboxResponse } from "./approvals-api";
import { botGrantsBody } from "./bot-grants-api";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";

/**
 * A message sent while the conversation still has a run going waits, then goes by itself, and one
 * taken back while it waits never goes and is never drawn as sent. In a real browser.
 *
 * FOUND ON OPENBOT CLOUD, 2026-12-05. A person queued a message while the Bot worked and pressed
 * Send now. The turn stopped here at once, but the stopped run went on holding the conversation on
 * the server for a moment, and the message was sent into that and refused. The conversation said
 * "Thread <id> is locked" under the message, kept the message on screen as sent, and showed a
 * second copy waiting as queued. Removing that copy left the first looking sent, and nothing ran
 * until the person typed it again.
 *
 * The leaders' way (Claude Code, GitHub Copilot's SDK, Codex, Open WebUI): a message sent while a
 * turn is going waits as queued, drawn as not started, and goes once the turn is over without
 * another press; taking it back means it is never sent.
 *
 * The real conversation in the app's frame (carried-turn.fixture.tsx) against a real HTTP server on
 * this machine, which answers as the runtime does: while a run holds the thread, a run asked for is
 * refused with the runtime's own RUN_ERROR (`THREAD_ALREADY_RUNNING`), and a join token names the
 * run still going. A stopped run lets go of the thread a moment after the browser stops it.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/queued-send-busy-browser.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> each step is saved as queued-busy-<scene>-<step>-<engine>-<theme>-<width>.png.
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

const ASKED = "Draft the launch plan for the spring release.";
const WORKING = "Working through the launch plan";
const FOLLOW = "Use the March numbers instead.";
const ANSWERED = "Done. The plan now uses the March numbers.";

const BOT = {
  ...getGetBotResponseMock().bot,
  id: BOT_ID,
  name: "General Assistant",
  mine: true,
  canManage: true,
  systemOwned: false,
  visibility: "private" as const,
};

type Scene = {
  /** Every run the server took, in order. */
  runs: { messages: { role: string; content?: unknown }[] }[];
  /** The person's words of every run refused because the thread was held. */
  refused: unknown[];
  /** The run a join token names: still going on the server. */
  going: string | null;
  /** The thread is held by a run: a run asked for now is refused. */
  locked: boolean;
  /** After a stop: how long the run is still going, and how long the thread stays held. */
  goingAfterStopMs: number;
  lockedAfterStopMs: number;
  /** Whether the stopped run has started letting go. */
  stopping: boolean;
  /** Ends the long run's stream, as a Stop does. */
  endHeld?: (() => void) | undefined;
  stored: unknown[];
};
let scene: Scene;

function freshScene(goingAfterStopMs: number, lockedAfterStopMs: number) {
  return {
    runs: [],
    refused: [],
    going: null,
    locked: false,
    goingAfterStopMs,
    lockedAfterStopMs,
    stopping: false,
    stored: [],
  } satisfies Scene as Scene;
}

/** The stopped run lets go: first it ends, then the thread is free. */
function letGo() {
  if (scene.stopping || !scene.locked) return;
  scene.stopping = true;
  const own = scene;
  setTimeout(() => {
    own.going = null;
  }, own.goingAfterStopMs);
  setTimeout(() => {
    own.locked = false;
  }, own.lockedAfterStopMs);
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
const encoder = new TextEncoder();

function run(
  input: {
    threadId: string;
    runId: string;
    messages: { id: string; role: string; content?: unknown }[];
  },
  signal: AbortSignal,
): Response {
  const person = input.messages.filter((message) => message.role === "user");
  const last = person.at(-1)?.content;
  // What the runtime answers a run while another holds the thread (`sse-response.ts`).
  if (scene.locked) {
    scene.refused.push(last);
    return sse([
      {
        type: "RUN_ERROR",
        message: "Thread already running",
        code: "THREAD_ALREADY_RUNNING",
      },
    ]);
  }
  scene.runs.push(input);
  if (last === ASKED) {
    // A long turn: it streams until the browser stops it, and holds the thread until it lets go.
    scene.going = input.runId;
    scene.locked = true;
    // What the thread keeps of it: the message, and the reply as far as it got.
    scene.stored = [
      ...person,
      { id: "working", role: "assistant", content: WORKING },
    ];
    let ticking: ReturnType<typeof setInterval> | undefined;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        const send = (event: unknown) =>
          controller.enqueue(
            encoder.encode(`data: ${JSON.stringify(event)}\n\n`),
          );
        send({
          type: "RUN_STARTED",
          threadId: input.threadId,
          runId: input.runId,
        });
        send({
          type: "TEXT_MESSAGE_START",
          messageId: "working",
          role: "assistant",
        });
        send({
          type: "TEXT_MESSAGE_CONTENT",
          messageId: "working",
          delta: WORKING,
        });
        ticking = setInterval(() => {
          try {
            send({
              type: "TEXT_MESSAGE_CONTENT",
              messageId: "working",
              delta: ".",
            });
          } catch {
            clearInterval(ticking);
          }
        }, 250);
        const end = () => {
          clearInterval(ticking);
          letGo();
          try {
            controller.close();
          } catch {
            // Already closed.
          }
        };
        signal.addEventListener("abort", end);
        // Stopped as the runtime stops a run: it ends cancelled, and its stream closes.
        scene.endHeld = () => {
          try {
            send({ type: "TEXT_MESSAGE_END", messageId: "working" });
            send({
              type: "RUN_FINISHED",
              threadId: input.threadId,
              runId: input.runId,
              outcome: { type: "cancelled" },
            });
          } catch {
            // Already closed.
          }
          end();
        };
      },
      cancel() {
        clearInterval(ticking);
        letGo();
      },
    });
    return new Response(body, {
      headers: { "content-type": "text/event-stream" },
    });
  }
  const messageId = `reply-${input.runId}`;
  scene.stored = [
    ...scene.stored,
    ...person.slice(-1),
    { id: messageId, role: "assistant", content: ANSWERED },
  ];
  return sse([
    { type: "RUN_STARTED", threadId: input.threadId, runId: input.runId },
    { type: "TEXT_MESSAGE_START", messageId, role: "assistant" },
    { type: "TEXT_MESSAGE_CONTENT", messageId, delta: ANSWERED },
    { type: "TEXT_MESSAGE_END", messageId },
    { type: "RUN_FINISHED", threadId: input.threadId, runId: input.runId },
  ]);
}

const inbox = () =>
  ({
    enabled: true,
    requests: [],
    rules: [],
    teamRules: [],
    questions: [],
  }) as unknown as ApprovalQueueData & Partial<ApprovalSettingsData>;

/** What the server answers at the API's and the runtime's addresses. */
async function answer(request: Request): Promise<Response | undefined> {
  const path = new URL(request.url).pathname;
  const approvals = approvalInboxResponse(path, inbox());
  if (approvals) return approvals;
  if (path === "/api/copilotkit/info")
    return json({
      version: "fixture",
      agents: { [BOT_ID]: { description: "Fixture", capabilities: {} } },
      mode: "sse",
      telemetryDisabled: true,
    });
  if (path.endsWith("/connect")) return sse([]);
  if (path.endsWith("/run")) return run(await request.json(), request.signal);
  if (/\/agent\/[^/]+\/stop\//.test(path)) {
    const end = scene.endHeld;
    scene.endHeld = undefined;
    end?.();
    letGo();
    return json({ stopped: Boolean(end) });
  }
  if (path.startsWith(`${ORGANIZATION}/people/me/approval-modes/`))
    return json({ asksEveryStep: false });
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
        expiresAt: "2026-12-05T21:20:30.000Z",
        threadId: THREAD,
        runId: scene.going,
        realtime: { clientUrl: "ws://127.0.0.1/client", topic: "thread" },
      },
      201,
    );
  const ran = path.match(
    new RegExp(`^${ORGANIZATION}/conversations/[^/]+/runs/([^/]+)$`),
  );
  if (ran)
    return json({
      run: {
        id: decodeURIComponent(ran[1] ?? ""),
        outcome: "succeeded",
        endedAt: "2026-12-05T21:01:00.000Z",
      },
    });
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
      if (path === "/fixture/live") return json({ work: [], approvals: 0 });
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

/** Upstream's words for a held thread, or an id, anywhere on the page. */
async function rawWords(page: Page) {
  const text = (await page.locator("body").textContent()) ?? "";
  return {
    locked: /is locked|already running/i.test(text),
    id: /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i.test(
      text,
    ),
  };
}

const windows = [
  { width: 1280, height: 800 },
  { width: 390, height: 844 },
];

describe.skipIf(!asked)("A message sent while a run is still going", () => {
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
            `${origin}/channel/${CONVERSATION}?quietMs=5000&theme=${theme}`,
          );
          const box = page.getByRole("textbox", { name: "Message" });
          await box.click();
          await box.fill(ASKED);
          await page.getByRole("button", { name: "Send message" }).click();
          await page.getByText(WORKING).first().waitFor({ timeout: 15_000 });
          // Typed while the Bot works: it waits as queued.
          await box.click();
          await box.fill(FOLLOW);
          await page.getByRole("button", { name: "Queue message" }).click();
          await page
            .getByRole("button", { name: `Remove queued message: ${FOLLOW}` })
            .waitFor();
          return {
            page,
            name: (step: string) =>
              `queued-busy-${name}-${step}-${engine}-${theme}-${window.width}`,
          };
        };

        test(`Send now into a run still letting go waits, with no error, and goes once by itself, in ${engine}, ${theme}, ${window.width}px`, async () => {
          // The stopped run ends 0.3s after the stop, and holds the thread till 2.5s: what is sent
          // in between is refused, as the runtime refuses it.
          scene = freshScene(300, 2_500);
          const { page, name } = await open("send-now");
          try {
            await shoot(page, name("1-queued"));
            await page
              .getByRole("button", {
                name: `Send queued message now: ${FOLLOW}`,
              })
              .click();
            // The turn stops here at once; the run on the server is still letting go.
            await page
              .getByRole("button", { name: `Remove queued message: ${FOLLOW}` })
              .waitFor();
            await shoot(page, name("2-waiting"));
            expect(await rawWords(page)).toEqual({ locked: false, id: false });
            await expectSettled(() =>
              page.getByTestId("transcript-stopped").count(),
            ).toBe(0);
            await fits(page);

            // Past the first refusal: still nothing said about it.
            await page.waitForTimeout(1_500);
            await shoot(page, name("3-refused"));
            expect(await rawWords(page)).toEqual({ locked: false, id: false });
            await expectSettled(() =>
              page.getByTestId("transcript-stopped").count(),
            ).toBe(0);

            // Once the thread is free, it goes by itself, once.
            await page.getByText(ANSWERED).waitFor({ timeout: 20_000 });
            await page
              .getByRole("button", { name: `Remove queued message: ${FOLLOW}` })
              .waitFor({ state: "detached" });
            await page.waitForTimeout(1_000);
            await shoot(page, name("4-answered"));
            // It was refused at least once while the thread was held, and never said so.
            expect(scene.refused.length).toBeGreaterThan(0);
            expect(new Set(scene.refused)).toEqual(new Set([FOLLOW]));
            expect(scene.runs).toHaveLength(2);
            expect(scene.runs[1]?.messages.at(-1)).toMatchObject({
              role: "user",
              content: FOLLOW,
            });
            // Drawn once, as the turn it is, and nothing about the refusal said anywhere.
            await expectSettled(() =>
              page.getByText(FOLLOW, { exact: true }).count(),
            ).toBe(1);
            expect(await rawWords(page)).toEqual({ locked: false, id: false });
            await expectSettled(() =>
              page.getByTestId("transcript-stopped").count(),
            ).toBe(0);
            await fits(page);
          } finally {
            await page.close();
          }
        }, 90_000);

        test(`Remove on a message waiting for a run to let go means it never goes and never shows as sent, in ${engine}, ${theme}, ${window.width}px`, async () => {
          // A run that takes a while to let go after its stop.
          scene = freshScene(3_000, 3_500);
          const { page, name } = await open("remove");
          try {
            await page
              .getByRole("button", {
                name: `Send queued message now: ${FOLLOW}`,
              })
              .click();
            const waiting = page.getByRole("button", {
              name: `Remove queued message: ${FOLLOW}`,
            });
            await waiting.waitFor();
            await page.waitForTimeout(500);
            await waiting.waitFor();
            await waiting.click();
            await waiting.waitFor({ state: "detached" });
            // Past the run letting go, and a few more tries' worth.
            await page.waitForTimeout(6_000);
            await shoot(page, name("1-removed"));
            expect(scene.runs).toHaveLength(1);
            expect(
              scene.runs.map((taken) => taken.messages.at(-1)?.content),
            ).toEqual([ASKED]);
            // Not drawn as sent anywhere, and nothing about a refusal said.
            await expectSettled(() => page.getByText(FOLLOW).count()).toBe(0);
            expect(await rawWords(page)).toEqual({ locked: false, id: false });
            /*
             * The turn Send now stopped stays stopped, with nothing sent in its place: said at most
             * as a stop, quietly (a status), never as a failure (turn-ending-notice.test.tsx).
             */
            await expectSettled(() =>
              page
                .locator(
                  '[data-testid="transcript-stopped"]:not([data-ending="stopped"])',
                )
                .count(),
            ).toBe(0);
            await expectSettled(() =>
              page.getByTestId("transcript-stopped").getByRole("alert").count(),
            ).toBe(0);
            await fits(page);
          } finally {
            await page.close();
          }
        }, 90_000);
      }
});
