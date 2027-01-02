import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Server } from "bun";
import type { Browser, BrowserType, Page } from "playwright-core";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import type { ApprovalQueueData, ApprovalSettingsData } from "@/lib/approvals";
import { expectSettled } from "../../tests/support/settled-read";
import { atTestEnd, waitUntil } from "../../tests/support/wait-until";
import { personBody } from "./accounts-api";
import { approvalInboxResponse } from "./approvals-api";
import { botGrantsBody } from "./bot-grants-api";
import { browserBuild } from "./browser-bundle";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { style } from "./page-style";
import { test } from "./renderer-crash";

/**
 * A message queued while the Bot works stays queued when the person looks at another Bot and comes
 * back, or reloads, and goes as the follow-up turn once the Bot's turn ends, including when it ends
 * while they are looking at the other Bot. In a real browser, with the real conversations.
 *
 * FOUND BY JORDAN, 2026-12-08, in #openbot-dogfooding: "When I enter in a prompt and it is queued
 * to send, but it hasn't sent yet, if I switch between bots, away and back, the prompt appears to be
 * lost." The queue was the conversation view's state, so switching unmounted it with the queued
 * message, while the Bot's turn went on in the tab: he came back to Stop still showing and his
 * message gone, and it never ran.
 *
 * The leaders' way: Claude Code moves what was queued with a session sent to the background and
 * sends it there; Codex keeps a queue on its thread; Open WebUI keeps a chat's queue by chat id when
 * you leave it and sends it when you come back.
 *
 * The two conversations in the app's frame (queue-survives-switch.fixture.tsx) against a real HTTP
 * server on this machine that answers at the API's and the runtime's addresses. The Bot's first
 * turn streams until the test ends it; any later turn answers at once.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/queue-survives-switch-browser.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> each step is saved as queue-switch-<case>-<step>-<engine>-<theme>-<width>.png.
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
const LAUNCH = "launch-conversation";
const RESEARCH = "research-conversation";

const ASKED = "Draft the launch plan for the spring release.";
const WORKING = "Working through the launch plan";
const FINISHED = "Here is the launch plan.";
const FOLLOW = "Use the March numbers instead.";
const ANSWERED = "Done. The plan now uses the March numbers.";

const bot = (id: string, name: string) => ({
  ...getGetBotResponseMock().bot,
  id,
  name,
  mine: true,
  canManage: true,
  systemOwned: false,
  visibility: "private" as const,
});
const BOTS = [
  bot("general-assistant", "General Assistant"),
  bot("research-assistant", "Research Assistant"),
];

type Message = { id: string; role: string; content?: unknown };
type Scene = {
  /** Every run the server took, in order: its thread and the person's last words. */
  runs: { threadId: string; said: unknown }[];
  /** The run still going on the launch thread. */
  going: string | null;
  /** What each thread keeps. */
  stored: Record<string, Message[]>;
  /** Ends the first turn, as the Bot finishing does. */
  finish?: (() => void) | undefined;
};
let scene: Scene;
const fresh = (): Scene => ({
  runs: [],
  going: null,
  stored: { "launch-thread": [], "research-thread": [] },
});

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
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function run(
  input: { threadId: string; runId: string; messages: Message[] },
  signal: AbortSignal,
): Response {
  const person = input.messages.filter((message) => message.role === "user");
  const last = person.at(-1);
  scene.runs.push({ threadId: input.threadId, said: last?.content });
  const stored = scene.stored[input.threadId] ?? [];
  if (last?.content === ASKED) {
    // The long turn: it streams until the test finishes it, or the page goes.
    scene.going = input.runId;
    scene.stored[input.threadId] = [
      ...stored,
      last,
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
          scene.going = null;
          try {
            controller.close();
          } catch {
            // Already closed.
          }
        };
        signal.addEventListener("abort", end);
        scene.finish = () => {
          scene.stored[input.threadId] = [
            ...(scene.stored[input.threadId] ?? []).filter(
              (message) => message.id !== "working",
            ),
            { id: "working", role: "assistant", content: FINISHED },
          ];
          try {
            send({
              type: "TEXT_MESSAGE_CONTENT",
              messageId: "working",
              delta: ` ${FINISHED}`,
            });
            send({ type: "TEXT_MESSAGE_END", messageId: "working" });
            send({
              type: "RUN_FINISHED",
              threadId: input.threadId,
              runId: input.runId,
            });
          } catch {
            // Already closed.
          }
          end();
        };
      },
      cancel() {
        clearInterval(ticking);
        scene.going = null;
      },
    });
    return new Response(body, {
      headers: { "content-type": "text/event-stream" },
    });
  }
  const messageId = `reply-${input.runId}`;
  scene.stored[input.threadId] = [
    ...stored,
    ...(last ? [last] : []),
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
      agents: Object.fromEntries(
        BOTS.map((each) => [
          each.id,
          { description: "Fixture", capabilities: {} },
        ]),
      ),
      mode: "sse",
      telemetryDisabled: true,
    });
  if (path.endsWith("/connect")) return sse([]);
  if (path.endsWith("/run")) return run(await request.json(), request.signal);
  if (/\/agent\/[^/]+\/stop\//.test(path)) return json({ stopped: false });
  if (path.startsWith(`${ORGANIZATION}/people/me/approval-modes/`))
    return json({ asksEveryStep: false });
  for (const each of BOTS) {
    const at = `${ORGANIZATION}/bots/${each.id}`;
    if (path === at) return json({ bot: each });
    if (path === `${at}/grants`) return json(botGrantsBody());
    if (path === `${at}/components`)
      return json({ components: [], nextCursor: null });
  }
  if (path === `${ORGANIZATION}/bots`)
    return json({ bots: BOTS, nextCursor: null });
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
      openbotVersion: "v1.2.14",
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
  const status = path.match(
    new RegExp(`^${ORGANIZATION}/conversations/([^/]+)/run-status$`),
  );
  if (status && request.method === "GET") {
    const conversation = decodeURIComponent(status[1] ?? "");
    return json({ runId: conversation === LAUNCH ? scene.going : null });
  }
  const ran = path.match(
    new RegExp(`^${ORGANIZATION}/conversations/[^/]+/runs/([^/]+)$`),
  );
  if (ran)
    return json({
      run: {
        id: decodeURIComponent(ran[1] ?? ""),
        outcome: scene.going ? undefined : "succeeded",
        endedAt: scene.going ? null : new Date().toISOString(),
      },
    });
  const thread = path.match(/\/threads\/([^/]+)\/messages$/);
  if (thread)
    return json({
      messages: scene.stored[decodeURIComponent(thread[1] ?? "")] ?? [],
    });
  return undefined;
}

/** The fixture bundled for the browser. `@/lib/marks` is Vite's `import.meta.glob`, so no marks. */
async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "queue-survives-switch.fixture.tsx")],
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

async function shoot(page: Page, name: string) {
  await style(page);
  await still(page);
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

const go = (page: Page, to: string) =>
  page.evaluate(
    (path) =>
      (window as unknown as { go: (to: string) => Promise<void> }).go(path),
    to,
  );

/** The queued row for FOLLOW, by its Remove button. */
const queuedRow = (page: Page) =>
  page.getByRole("button", { name: `Remove queued message: ${FOLLOW}` });

/** The runs that carried FOLLOW, on the launch thread. */
const followUps = () =>
  scene.runs.filter(
    (each) => each.threadId === "launch-thread" && each.said === FOLLOW,
  );

/** Asks the launch Bot something long, and queues FOLLOW while it works. */
async function queueWhileWorking(page: Page) {
  const box = page.getByRole("textbox", { name: "Message" });
  await box.waitFor({ timeout: 15_000 });
  await box.click();
  await box.fill(ASKED);
  await page.getByRole("button", { name: "Send message" }).click();
  await page.getByText(WORKING).first().waitFor({ timeout: 15_000 });
  await box.click();
  await box.fill(FOLLOW);
  await page.getByRole("button", { name: "Queue message" }).click();
  await queuedRow(page).waitFor();
}

/** Over to the Research Assistant's conversation, open and ready. */
async function toResearch(page: Page) {
  await go(page, `/channel/${RESEARCH}`);
  await page
    .getByRole("textbox", { name: "Message" })
    .waitFor({ timeout: 15_000 });
  await page.getByText(WORKING).first().waitFor({ state: "detached" });
}

const windows = [
  { theme: "light", width: 1280, height: 800 },
  { theme: "dark", width: 390, height: 844 },
] as const;

describe.skipIf(!asked)("A message queued while the Bot works", () => {
  for (const engine of engines)
    for (const window of windows) {
      const open = async () => {
        const browser = browsers.get(engine);
        if (!browser) throw new Error(`no ${engine}`);
        const page = await browser.newPage({
          viewport: { width: window.width, height: window.height },
          colorScheme: window.theme,
          reducedMotion: "reduce",
        });
        // Closed once the test ends, however it ends: a wait that never comes true never reaches
        // the test's own `finally`. A page already closed closes again quietly.
        atTestEnd(() => page.close());
        page.on("pageerror", (error) => console.error(error));
        await page.goto(
          `${origin}/channel/${LAUNCH}?quietMs=5000&theme=${window.theme}`,
        );
        return page;
      };
      const shot = (scene: string, step: string) =>
        `queue-switch-${scene}-${step}-${engine}-${window.theme}-${window.width}`;

      test(`is still queued after switching to another Bot and back, and goes when the turn ends, in ${engine}, ${window.theme}, ${window.width}px`, async () => {
        scene = fresh();
        const page = await open();
        try {
          await queueWhileWorking(page);
          await shoot(page, shot("back", "1-queued"));

          await toResearch(page);
          await shoot(page, shot("back", "2-other-bot"));
          await expectSettled(() => queuedRow(page).count()).toBe(0);

          // Back while the Bot still works: the message is still queued, and waits for the turn.
          await go(page, `/channel/${LAUNCH}`);
          await queuedRow(page).waitFor();
          await page.getByText(WORKING).first().waitFor();
          await shoot(page, shot("back", "3-back-still-queued"));
          await expectSettled(() =>
            page.getByText("Queued", { exact: true }).count(),
          ).toBe(1);
          expect(followUps()).toHaveLength(0);

          // The turn ends: the queued message goes, once, as the next turn.
          scene.finish?.();
          await page.getByText(ANSWERED).waitFor({ timeout: 20_000 });
          await queuedRow(page).waitFor({ state: "detached" });
          await sleep(1_000);
          await shoot(page, shot("back", "4-sent"));
          expect(followUps()).toHaveLength(1);
          await expectSettled(() =>
            page.getByText(FOLLOW, { exact: true }).count(),
          ).toBe(1);
        } finally {
          await page.close();
        }
      }, 90_000);

      test(`goes when the turn ends while the person is looking at another Bot, in ${engine}, ${window.theme}, ${window.width}px`, async () => {
        scene = fresh();
        const page = await open();
        try {
          await queueWhileWorking(page);
          await toResearch(page);

          // The Bot's turn ends while the person is with the other Bot: the queued message goes.
          scene.finish?.();
          // The server's side of a run is not on the page: waited for at the server.
          await waitUntil(
            () => followUps().length > 0,
            "the queued message sent as the next turn",
            { every: 100 },
          );
          expect(followUps()).toHaveLength(1);
          expect(page.url()).toEndWith(`/channel/${RESEARCH}`);

          await go(page, `/channel/${LAUNCH}`);
          await page.getByText(ANSWERED).waitFor({ timeout: 20_000 });
          await sleep(1_500);
          await shoot(page, shot("away", "1-came-back"));
          await expectSettled(() => queuedRow(page).count()).toBe(0);
          expect(followUps()).toHaveLength(1);
        } finally {
          await page.close();
        }
      }, 90_000);

      for (const away of [false, true])
        test(`waits through a page departure ${away ? "while away" : "while open"} and goes once when the page returns, in ${engine}, ${window.theme}, ${window.width}px`, async () => {
          scene = fresh();
          const page = await open();
          try {
            await queueWhileWorking(page);
            if (away) await toResearch(page);
            // Hold open the gap a reload races through, from beforeunload to the new page.
            await page.evaluate(() =>
              globalThis.dispatchEvent(new Event("beforeunload")),
            );
            const finished = page.waitForResponse(
              (response) =>
                response.url().endsWith(`/${LAUNCH}/signal-busy`) &&
                response.request().postDataJSON().busy === false,
            );
            scene.finish?.();
            await finished;
            // This tab's queue is still the only owner, even when another chat is open.
            const queued = await page.evaluate(() =>
              Object.entries(sessionStorage)
                .filter(([key]) => key.startsWith("openbot:queued:"))
                .flatMap(([, value]) => JSON.parse(value))
                .map((message) => message.text),
            );
            expect(queued).toEqual([FOLLOW]);
            expect(followUps()).toHaveLength(0);
            // A page restored from the back-forward cache resumes the same queue.
            await page.evaluate(() =>
              globalThis.dispatchEvent(new Event("pageshow")),
            );
            if (away) {
              await waitUntil(
                () => followUps().length > 0,
                "the queued message sent from the restored page",
                { every: 100 },
              );
              await go(page, `/channel/${LAUNCH}`);
            }
            await page.getByText(ANSWERED).waitFor({ timeout: 20_000 });
            await queuedRow(page).waitFor({ state: "detached" });
            expect(followUps()).toHaveLength(1);
          } finally {
            await page.close();
          }
        }, 90_000);

      test(`is still queued after a reload, and goes once the conversation is free, in ${engine}, ${window.theme}, ${window.width}px`, async () => {
        scene = fresh();
        const page = await open();
        try {
          await queueWhileWorking(page);
          // The reload cuts the turn's stream; the run ends with it.
          await page.reload();
          await page.getByText(ANSWERED).waitFor({ timeout: 20_000 });
          await sleep(1_000);
          await shoot(page, shot("reload", "1-sent"));
          expect(followUps()).toHaveLength(1);
          await expectSettled(() => queuedRow(page).count()).toBe(0);
        } finally {
          await page.close();
        }
      }, 90_000);
    }
});
