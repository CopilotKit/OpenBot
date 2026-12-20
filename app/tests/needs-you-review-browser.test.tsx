import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Server } from "bun";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import type { TaskListEntry, TaskListPage } from "@/lib/api/generated/model";
import type { ApprovalQueueData, ApprovalSettingsData } from "@/lib/approvals";
import { personBody } from "./accounts-api";
import { approvalInboxResponse } from "./approvals-api";
import { botGrantsBody } from "./bot-grants-api";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { browserBuild } from "./browser-bundle";
import { steadyBox } from "../../tests/support/steady-box";
import { still } from "./page-still";
import { test } from "./renderer-crash";

/**
 * REVIEW ON NEEDS YOU LANDS ON THE CARD, WHEREVER THE PERSON IS.
 *
 * Found in dogfooding (20 Dec 2026, OpenBot Cloud): with a conversation open that waited on an
 * approval, Review on that approval in Needs you did nothing. The sheet closed only when the address
 * changed, and the conversation it pointed to was the one already open, so the sheet stayed over it,
 * and nothing in the conversation moved to the card.
 *
 * As Microsoft Teams' activity feed jumps to the message and a modal drawer closes on the item picked
 * (Material), a press in Needs you that goes somewhere closes the sheet, the same page or another,
 * and Review puts the approval's card in view and marks it, from the conversation itself or from
 * anywhere else.
 *
 * The real conversation, sidebar and Needs you sheet in the app's frame (needs-you-review.fixture.tsx),
 * against a real HTTP server on this machine that answers at the API's and the runtime's addresses.
 * The runtime speaks plain AG-UI, as any Bot connected to OpenBot does.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/needs-you-review-browser.test.tsx
 *
 * Chromium by default. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With OPENBOT_APP_SHOTS=<dir>
 * each step is saved as needs-you-review-<scene>-<step>-<engine>-<theme>.png.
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
const APPROVAL = "approval-launch";

const BOT = {
  ...getGetBotResponseMock().bot,
  id: BOT_ID,
  name: "General Assistant",
  mine: true,
  canManage: true,
  systemOwned: false,
  visibility: "private" as const,
};

/** A long conversation before the ask, so the card can be far out of view. */
const EARLIER = Array.from({ length: 14 }, (_, at) => [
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

const STORED = [
  ...EARLIER,
  {
    id: "ask",
    role: "user",
    content: "Post the launch notes in #launch.",
  },
  {
    id: "a-call-launch",
    role: "assistant",
    content: "",
    toolCalls: [
      {
        id: "call-launch",
        type: "function",
        function: {
          name: "SLACK_SEND_MESSAGE",
          arguments: JSON.stringify({
            channel: "#launch",
            text: "Launch notes",
          }),
        },
      },
    ],
  },
];

const RECORDED = [
  { type: "RUN_STARTED", threadId: THREAD, runId: "run-1" },
  { type: "MESSAGES_SNAPSHOT", messages: STORED },
  { type: "RUN_FINISHED", threadId: THREAD, runId: "run-1" },
];

function inbox(): ApprovalQueueData & Partial<ApprovalSettingsData> {
  return {
    enabled: true,
    requests: [
      {
        id: APPROVAL,
        status: "pending",
        createdAt: "2026-12-20T18:00:00.000Z",
        decidedAt: null,
        action: {
          botId: BOT_ID,
          toolRef: "composio-slack/SLACK_SEND_MESSAGE",
          effect: "write",
          scope: "composio-slack",
          threadId: THREAD,
          toolCallId: "call-launch",
          args: { channel: "#launch", text: "Launch notes" },
          target: {},
          policy: {
            behaviour: "ask",
            source: "default",
            reason: "Sending something to other people asks you first.",
          },
        },
      },
    ],
    rules: [],
    teamRules: [],
    questions: [],
  } as unknown as ApprovalQueueData & Partial<ApprovalSettingsData>;
}

/** Needs you, as the server lists it: the approval, answered in its conversation. */
const ENTRY: TaskListEntry = {
  id: `approval:${APPROVAL}`,
  kind: "approval",
  sourceId: APPROVAL,
  state: "needs_you",
  speed: "now",
  rank: 1,
  title: "Post the launch notes in #launch",
  detail: null,
  ask: "approval",
  bots: [
    { id: BOT_ID, name: "General Assistant", avatarSeed: null, role: "holder" },
  ],
  taskId: null,
  conversationId: CONVERSATION,
  link: null,
  sourceApp: null,
  waitingOn: null,
  looksDone: null,
  returnedAt: null,
  raisedAt: "2026-12-20T18:00:00.000Z",
  updatedAt: "2026-12-20T18:00:00.000Z",
  doneAt: null,
};
const LIST: TaskListPage = {
  entries: [ENTRY],
  counts: { needsYou: 1, beingHandled: 0, done: 0, now: 1 },
  nextCursor: null,
};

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

/** What the server answers at the API's and the runtime's addresses. */
function answer(request: Request): Response | undefined {
  const path = new URL(request.url).pathname;
  const approvals = approvalInboxResponse(path, inbox());
  if (approvals) return approvals;
  if (path === `${ORGANIZATION}/people/me/task-list`) return json(LIST);
  if (path === "/api/copilotkit/info")
    return json({
      version: "fixture",
      agents: { [BOT_ID]: { description: "Fixture", capabilities: {} } },
      mode: "sse",
      telemetryDisabled: true,
    });
  if (path.endsWith("/connect")) return sse(RECORDED);
  if (path.endsWith("/run"))
    return json({ detail: "Nothing is sent in this test." }, 409);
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
        id: "mark",
        name: "Mark Ellis",
        email: "mark.ellis@northwind.example",
        role: "member",
      }),
      openbotVersion: "v1.3.0",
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
        expiresAt: "2026-12-20T18:20:30.000Z",
        threadId: THREAD,
        runId: null,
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
        endedAt: "2026-12-20T18:01:00.000Z",
      },
    });
  if (/\/threads\/[^/]+\/messages$/.test(path))
    return json({ messages: STORED });
  return undefined;
}

/** The fixture bundled for the browser. `@/lib/marks` is Vite's `import.meta.glob`, so no marks. */
async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "needs-you-review.fixture.tsx")],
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
    fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === "/needs-you-review.js")
        return new Response(script, {
          headers: { "content-type": "text/javascript" },
        });
      const font = join(inter, path.split("/").pop() ?? "");
      if (path.startsWith("/files/") && existsSync(font))
        return new Response(Bun.file(font));
      if (path.startsWith("/api/"))
        return answer(request) ?? json({ detail: "Not found." }, 404);
      const theme = new URL(request.url).searchParams.get("theme") ?? "light";
      return new Response(
        `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/needs-you-review.js"></script></body></html>`,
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
/** The classes on the page now. */
function classesOn(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
}

/**
 * Styled for everything now on the page, and for `ahead`: the classes of a page it is about to go to,
 * so that page is laid out as the app lays it out from its first frame.
 */
async function style(page: Page, ahead: string[] = []) {
  const classes = [...(await classesOn(page)), ...ahead];
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
}

async function shoot(page: Page, name: string) {
  if (!shots) return;
  await style(page);
  await still(page);
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `needs-you-review-${name}.png`) });
}

/** The card waiting in the transcript. */
const card = (page: Page) =>
  page.getByRole("region", { name: "Waiting for your approval" });

/** The waiting card, marked as the place a press went to (lib/channels/show-in-chat.ts `landOn`). */
const MARKED = '[aria-label="Waiting for your approval"] [data-shown-in-chat]';

/** The Needs you sheet. */
const sheet = (page: Page) => page.getByRole("dialog", { name: /Needs you/ });

/** Whether the card is inside the conversation's view, and marked as the place the press went to. */
function landed(page: Page) {
  return card(page).evaluate((region) => {
    const view = region.closest<HTMLElement>(
      "[data-slot=message-scroller-viewport]",
    );
    if (!view) return { inView: false, marked: false };
    const box = region.getBoundingClientRect();
    const room = view.getBoundingClientRect();
    return {
      inView: box.top < room.bottom && box.bottom > room.top,
      marked: region.querySelector("[data-shown-in-chat]") !== null,
    };
  });
}

/** Opens Needs you from its row and presses Review on the approval. */
async function review(page: Page) {
  await page.getByRole("button", { name: /^Needs you/ }).click();
  await sheet(page)
    .getByRole("button", { name: /^Review/ })
    .waitFor();
  // Laid out as the app lays it out: the sheet over the page, its backdrop beside it.
  await style(page);
  await still(page);
  await sheet(page)
    .getByRole("button", { name: `Review: ${ENTRY.title}` })
    .click();
}

describe.skipIf(!asked)("Review on Needs you", () => {
  for (const engine of engines)
    for (const theme of ["light", "dark"] as const) {
      const open = async (path: string) => {
        const browser = browsers.get(engine);
        if (!browser) throw new Error(`no ${engine}`);
        const page = await browser.newPage({
          viewport: { width: 1280, height: 800 },
          colorScheme: theme,
          reducedMotion: "reduce",
        });
        page.on("pageerror", (error) => console.error(error));
        await page.goto(`${origin}${path}?theme=${theme}`);
        return page;
      };
      const shot = (scene: string, step: string) =>
        `${scene}-${step}-${engine}-${theme}`;

      test(`over the conversation it is in, closes the sheet and lands on the card, in ${engine}, ${theme}`, async () => {
        const page = await open(`/channel/${CONVERSATION}`);
        try {
          await card(page).waitFor({ timeout: 20_000 });
          await style(page);
          await still(page);
          // The person reads back up the conversation: the card is out of view.
          // With the wheel, as a person does, so the conversation stops following its end.
          const view = await steadyBox(
            page.locator("[data-slot=message-scroller-viewport]"),
          );
          if (!view) throw new Error("no conversation view");
          await page.mouse.move(
            view.x + view.width / 2,
            view.y + view.height / 2,
          );
          for (let turn = 0; turn < 12; turn += 1) {
            await page.mouse.wheel(0, -1_000);
            await still(page);
          }
          expect((await landed(page)).inView).toBe(false);
          await review(page);
          await shoot(page, shot("same-page", "1-pressed"));
          await sheet(page).waitFor({ state: "hidden" });
          expect(new URL(page.url()).pathname).toBe(`/channel/${CONVERSATION}`);
          await page.locator(MARKED).waitFor({ state: "attached" });
          expect(await landed(page)).toEqual({ inView: true, marked: true });
          await shoot(page, shot("same-page", "2-landed"));
        } finally {
          await page.close();
        }
      }, 90_000);

      test(`from another page, opens the conversation on the card, in ${engine}, ${theme}`, async () => {
        // The conversation's classes, read once, so it is styled from the frame it opens in.
        const first = await open(`/channel/${CONVERSATION}`);
        let ahead: string[];
        try {
          await card(first).waitFor({ timeout: 20_000 });
          ahead = await classesOn(first);
        } finally {
          await first.close();
        }
        const page = await open("/");
        try {
          await page.locator("[data-page=home]").waitFor({ timeout: 20_000 });
          await style(page, ahead);
          await review(page);
          await sheet(page).waitFor({ state: "hidden" });
          await page.waitForURL(`**/channel/${CONVERSATION}`);
          await card(page).waitFor({ timeout: 20_000 });
          await page.locator(MARKED).waitFor({ state: "attached" });
          // Still there once the conversation has settled where it opens.
          await style(page);
          await still(page);
          expect(await landed(page)).toEqual({ inView: true, marked: true });
          await shoot(page, shot("other-page", "1-landed"));
        } finally {
          await page.close();
        }
      }, 90_000);
    }
});
