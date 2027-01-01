import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DECLINED_BY_PERSON } from "@openbot/shared/approval-outcomes";
import type { Browser, BrowserType, Page, Route } from "playwright-core";
import { compile } from "tailwindcss";
import { expectSettled } from "../../tests/support/settled-read";
import {
  APPROVALS_PATH,
  approvalDecisionPath,
  approvalInboxResponse,
  approvalWriteResponse,
} from "./approvals-api";
import { browserBuild } from "./browser-bundle";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { test } from "./renderer-crash";

/**
 * An approval the person answered stays in the conversation, in a real browser, live and after a
 * reload.
 *
 * Found testing a Windows install: a Bot asked, the person answered Allow once or Deny, and the card
 * went from the conversation for good, even after a reload; only the Computer's Activity said what
 * they had answered. Here a Bot asks to invite somebody (an app's tool) and the person allows it
 * once; the conversation goes on and the Bot asks to place an order (a browser step) and the person
 * denies it. Each answer folds to one line, "Allowed once: ..." and "Denied: ...", the way a Bot's
 * work folds, and each line opens to the card as it was answered. In the app's stylesheet, light and
 * dark, at a laptop's width and a phone's: nothing scrolls sideways.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/approval-answered-layout.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each state is saved as answered-<state>-<engine>-<theme>-<width>.png.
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
const ORIGIN = "http://openbot.test";

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [
      join(import.meta.dir, "approval-answered-layout.fixture.tsx"),
    ],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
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

const INVITE_ID = "invite-1";
const CLICK_ID = "click-1";

/** What the server holds for one run of the story: the conversation so far and the approvals. */
type Server = {
  messages: unknown[];
  requests: Record<string, unknown>[];
  /** The screenshot a request holds while it waits, and how often it was read. */
  picture?: { bytes: Buffer; reads: number };
};

const ASKED_INVITE = {
  id: "u1",
  role: "user",
  content: "Invite Sam to the spec review on Friday at 10.",
};
const INVITE_CALL = {
  id: "a1",
  role: "assistant",
  content: "",
  toolCalls: [
    {
      id: INVITE_ID,
      type: "function",
      function: {
        name: "mcp__arcade-GoogleCalendar__CreateEvent",
        arguments: JSON.stringify({
          summary: "Spec review",
          attendee_emails: ["sam@example.com"],
        }),
      },
    },
  ],
};
const INVITED = [
  { id: "t1", role: "tool", toolCallId: INVITE_ID, content: "Event created." },
  {
    id: "a2",
    role: "assistant",
    content: "Done. Sam is invited to the spec review on Friday at 10.",
  },
];
const ASKED_ORDER = [
  {
    id: "u2",
    role: "user",
    content: "Now place the order in my cart on shop.example.",
  },
  {
    id: "a3",
    role: "assistant",
    content: "",
    toolCalls: [
      {
        id: "nav-1",
        type: "function",
        function: {
          name: "computer_navigate",
          arguments: JSON.stringify({ url: "https://shop.example/cart" }),
        },
      },
    ],
  },
  {
    id: "t3",
    role: "tool",
    toolCallId: "nav-1",
    content: JSON.stringify({
      ok: true,
      url: "https://shop.example/cart",
      title: "Your cart",
    }),
  },
  {
    id: "a4",
    role: "assistant",
    content: "",
    toolCalls: [
      {
        id: CLICK_ID,
        type: "function",
        function: {
          name: "computer_click",
          arguments: JSON.stringify({ ref: "e12", element: "Place order" }),
        },
      },
    ],
  },
];
const DENIED = [
  {
    id: "t4",
    role: "tool",
    toolCallId: CLICK_ID,
    content: JSON.stringify({ ok: false, error: DECLINED_BY_PERSON }),
  },
  {
    id: "a5",
    role: "assistant",
    content: "I didn't place the order, because you declined.",
  },
];

function inviteRequest() {
  return {
    id: "approval-invite",
    status: "pending",
    createdAt: "2026-11-25T10:00:00.000Z",
    action: {
      botId: "general-assistant",
      toolRef: "arcade-GoogleCalendar/CreateEvent",
      effect: "write",
      scope: "arcade-GoogleCalendar",
      threadId: "thread-1",
      toolCallId: INVITE_ID,
      args: { summary: "Spec review", attendee_emails: ["sam@example.com"] },
      target: {},
      policy: {
        behaviour: "ask",
        source: "safety",
        reason: "Sending something to other people asks you first.",
        kind: "sending",
      },
    },
  };
}

function clickRequest() {
  return {
    id: "approval-click",
    status: "pending",
    createdAt: "2026-11-25T10:05:00.000Z",
    action: {
      botId: "general-assistant",
      toolRef: "computer_click",
      effect: "write",
      scope: "shop.example",
      threadId: "thread-1",
      toolCallId: CLICK_ID,
      args: { ref: "e12", element: "Place order" },
      target: {},
      policy: {
        behaviour: "ask",
        source: "safety",
        reason: "Paying for something asks you first.",
        kind: "payments",
      },
    },
  };
}

/** The server finished carrying the conversation on after each decision: completed, as it marks it. */
function carriedOn(server: Server) {
  server.requests = server.requests.map((request) =>
    request.decision ? { ...request, status: "completed" } : request,
  );
}

async function fulfil(route: Route, answer: Response) {
  return route.fulfill({
    status: answer.status,
    contentType: answer.headers.get("content-type") ?? "application/json",
    body: await answer.text(),
  });
}

const browsers = new Map<string, Browser>();
let script: string;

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

type Window = { width: number; height: number };

async function open(
  engine: string,
  theme: "light" | "dark",
  window: Window,
  server: Server,
  review?: {
    scenarios: { label: string; messages: unknown[] }[];
    attemptedWrites: string[];
    skin?: string;
    failedDecision?: { requestId: string; release: Promise<void> };
  },
): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: window,
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === "/answered.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    if (path === "/conversation.json")
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(server.messages),
      });
    if (review && path === "/approval-scenarios.json")
      return route.fulfill({ json: review.scenarios });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (
      review?.failedDecision &&
      request.method() === "POST" &&
      path === approvalDecisionPath(review.failedDecision.requestId)
    ) {
      await review.failedDecision.release;
      return route.fulfill({
        status: 503,
        contentType: "application/problem+json",
        body: JSON.stringify({
          title: "Your decision could not be saved.",
          status: 503,
        }),
      });
    }
    if (review && request.method() !== "GET" && request.method() !== "HEAD") {
      review.attemptedWrites.push(path);
      return route.abort();
    }
    if (review && path === "/api/copilotkit/info") {
      return route.fulfill({
        json: {
          version: "fixture",
          agents: {},
          mode: "sse",
          telemetryDisabled: true,
        },
      });
    }
    const picture = /\/([^/]+)\/pictures\/([^/]+)$/.exec(path);
    if (path.startsWith(`${APPROVALS_PATH}/`) && picture) {
      // As the server has it: there while its request waits, and gone once it is answered.
      const waits = server.requests.some(
        (one) => one.id === picture[1] && one.status === "pending",
      );
      if (!waits || !server.picture) return route.fulfill({ status: 404 });
      server.picture.reads += 1;
      return route.fulfill({
        contentType: "image/png",
        body: server.picture.bytes,
      });
    }
    if (path.startsWith("/api/")) {
      const body = request.postData() ?? undefined;
      const wrote = approvalWriteResponse(
        path,
        { method: request.method(), body },
        { requests: server.requests },
      );
      if (wrote) {
        // Decided: the person's answer is kept, and the action is the server's to carry on.
        const { decision } = JSON.parse(body ?? "{}") as { decision: string };
        const id = decodeURIComponent(path.split("/").at(-2) ?? "");
        server.requests = server.requests.map((one) =>
          one.id === id
            ? {
                ...one,
                status: decision === "deny" ? "denied" : "approved",
                decision,
                decidedAt: "2026-11-25T10:06:00.000Z",
              }
            : one,
        );
        return fulfil(route, wrote);
      }
      const read = approvalInboxResponse(path, {
        enabled: true,
        requests: server.requests,
      });
      if (read) return fulfil(route, read);
      return route.fulfill({ status: 404 });
    }
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}"${review?.skin ? ` data-skin="${review.skin}"` : ""} style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/answered.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/${review ? "approval-review" : ""}`);
  return page;
}

/** The app's stylesheet for what is on the page now, added again as new classes come in. */
async function styled(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({
    content: await stylesheet([...new Set(classes)]),
  });
  await page.evaluate(() => document.fonts.ready);
  // The rows' entrances taken to their end, so the picture is of the page at rest.
  await page.evaluate(() => {
    for (const animation of document.getAnimations())
      if (
        animation.effect?.getComputedTiming().iterations !==
        Number.POSITIVE_INFINITY
      )
        animation.finish();
  });
}

async function shoot(page: Page, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${name}.png`), fullPage: true });
}

/**
 * The folded line an answer left, found by the words its own summary starts with. An answered
 * approval is never folded into its turn's work line: allowed or refused, it stays a line of its own,
 * in view (`waitsOnThePerson`, tasks/turn-work.ts), as its card stayed through every resume.
 */
const answerLine = (page: Page, said: string) =>
  page
    .locator("details.tool-line > summary", { hasText: `${said}:` })
    .locator("..");

async function answer(page: Page, choice: "Allow once" | "Deny") {
  const card = page.getByRole("region", { name: "Waiting for your approval" });
  await card.getByRole("radio", { name: choice }).check({ force: true });
  await card.getByRole("button", { name: choice }).click();
}

async function scrollsSideways(page: Page) {
  return page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
}

/** One line: the answer and what it was about, never wrapped. */
async function oneLine(page: Page, said: string) {
  const box = await answerLine(page, said).locator("> summary").boundingBox();
  return (box?.height ?? 99) <= 28;
}

const WINDOWS: Window[] = [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
];

describe.skipIf(!asked)("an answered approval in a conversation", () => {
  for (const engine of engines)
    for (const theme of ["light", "dark"] as const)
      for (const window of WINDOWS) {
        const name = `${engine}-${theme}-${window.width}`;

        test(`stays as one line, live and after a reload, in ${engine}, ${theme}, ${window.width}px`, async () => {
          const server: Server = {
            messages: [ASKED_INVITE, INVITE_CALL],
            requests: [inviteRequest()],
          };
          let page = await open(engine, theme, window, server);
          try {
            // Asked: the card, waiting.
            const card = page.getByRole("region", {
              name: "Waiting for your approval",
            });
            await card.waitFor({ timeout: 15_000 });
            await styled(page);
            await shoot(page, `answered-1-asked-${name}`);

            // Allowed once, here: the card folds to its line, and the line stays.
            await answer(page, "Allow once");
            await answerLine(page, "Allowed once").waitFor({
              timeout: 15_000,
            });
            await card.waitFor({ state: "detached", timeout: 15_000 });
            await styled(page);
            await shoot(page, `answered-2-allowed-live-${name}`);
            expect(await oneLine(page, "Allowed once")).toBe(true);
            await expectSettled(() =>
              answerLine(page, "Allowed once")
                .locator("> summary")
                .textContent(),
            ).toContain("Create event on Google Calendar");

            // The server carried it on, and the Bot asked again. Reloaded: the answer is still there,
            // a line of its own, in view.
            carriedOn(server);
            server.messages = [
              ASKED_INVITE,
              INVITE_CALL,
              ...INVITED,
              ...ASKED_ORDER,
            ];
            server.requests = [...server.requests, clickRequest()];
            await page.close();
            page = await open(engine, theme, window, server);
            await answerLine(page, "Allowed once").waitFor({
              timeout: 15_000,
            });
            await page
              .getByRole("region", { name: "Waiting for your approval" })
              .waitFor({ timeout: 15_000 });
            await styled(page);
            await shoot(page, `answered-3-reloaded-asked-again-${name}`);

            // Denied, here.
            await answer(page, "Deny");
            await answerLine(page, "Denied").waitFor({ timeout: 15_000 });
            await page
              .getByRole("region", { name: "Waiting for your approval" })
              .waitFor({ state: "detached", timeout: 15_000 });
            await styled(page);
            await shoot(page, `answered-4-denied-live-${name}`);

            // Reloaded once more, as a past conversation is opened. The denial and the allowance each
            // stay a line of their own, closed, one line, as they were answered.
            carriedOn(server);
            server.messages = [...server.messages, ...DENIED];
            await page.close();
            page = await open(engine, theme, window, server);
            await answerLine(page, "Denied").waitFor({ timeout: 15_000 });
            await page.getByText("because you declined").waitFor();
            await styled(page);
            await shoot(page, `answered-5-reloaded-${name}`);
            const closed = (line: ReturnType<typeof answerLine>) =>
              line.evaluate((element) => (element as HTMLDetailsElement).open);
            const denied = answerLine(page, "Denied");
            await expectSettled(() => denied.isVisible()).toBe(true);
            expect(await closed(denied)).toBe(false);
            expect(await oneLine(page, "Denied")).toBe(true);
            const allowed = answerLine(page, "Allowed once");
            await allowed.waitFor({ timeout: 15_000 });
            await expectSettled(() => allowed.isVisible()).toBe(true);
            expect(await closed(allowed)).toBe(false);
            expect(await oneLine(page, "Allowed once")).toBe(true);
            await expectSettled(() =>
              allowed.locator("> summary").textContent(),
            ).toContain("Create event on Google Calendar");
            await expectSettled(() =>
              answerLine(page, "Denied").locator("> summary").textContent(),
            ).toContain("Click on shop.example");
            await expectSettled(() =>
              page
                .getByRole("region", { name: "Waiting for your approval" })
                .count(),
            ).toBe(0);
            expect(await scrollsSideways(page)).toBe(false);

            // Opened, a line is the card as it was answered, inside the column.
            await answerLine(page, "Denied").locator("summary").click();
            const opened = answerLine(page, "Denied").locator(
              '[data-slot="decision-card"]',
            );
            await expectSettled(() => opened.isVisible()).toBe(true);
            await expectSettled(() => opened.textContent()).toContain(
              "Paying for something asks you first.",
            );
            const box = await opened.boundingBox();
            expect((box?.x ?? -1) >= 0).toBe(true);
            expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(
              window.width + 0.5,
            );
            await styled(page);
            await shoot(page, `answered-6-opened-${name}`);
            expect(await scrollsSideways(page)).toBe(false);
          } finally {
            await page.close();
          }
        }, 120_000);
      }
});

const UPLOAD_ID = "upload-1";
const SHOT_ID = "screenshot-3fa94c1e07b2";
const UPLOAD_ARGS = {
  channels: "#ops",
  file: SHOT_ID,
  initial_comment: "Checkout is slow again. Here is the status page.",
};
const ASKED_UPLOAD = [
  {
    id: "u3",
    role: "user",
    content: "Post a screenshot of our status page in #ops.",
  },
  {
    id: "a6",
    role: "assistant",
    content: "",
    toolCalls: [
      {
        id: UPLOAD_ID,
        type: "function",
        function: {
          name: "mcp__composio-slack__SLACK_UPLOAD_OR_CREATE_A_FILE_IN_SLACK",
          arguments: JSON.stringify(UPLOAD_ARGS),
        },
      },
    ],
  },
];

/** A page as a Bot's browser shows it, taken for real, so the card is judged on something to read. */
async function statusPage(engine: string): Promise<Buffer> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: { width: 1280, height: 800 },
  });
  try {
    await page.setContent(`<body style="margin:0;font:20px sans-serif;color:#1c2430;background:#f6f7f9">
      <header style="background:#fff;border-bottom:1px solid #dde1e7;padding:28px 64px;font-size:28px;font-weight:700">Acme status</header>
      <main style="padding:48px 64px">
        <p style="background:#fdf0d5;border-radius:12px;padding:28px;font-size:28px;font-weight:600">Checkout is slower than usual</p>
        ${["API", "Checkout", "Search", "Webhooks"].map((name) => `<p style="background:#fff;border:1px solid #dde1e7;border-radius:12px;padding:24px 28px;display:flex;justify-content:space-between"><b>${name}</b><span>${name === "Checkout" ? "Degraded" : "Operational"}</span></p>`).join("")}
      </main></body>`);
    return await page.screenshot();
  } finally {
    await page.close();
  }
}

function uploadRequest(bytes: Buffer) {
  return {
    id: "approval-upload",
    status: "pending",
    createdAt: "2026-12-31T10:00:00.000Z",
    action: {
      botId: "general-assistant",
      toolRef: "composio-slack/SLACK_UPLOAD_OR_CREATE_A_FILE_IN_SLACK",
      effect: "write",
      scope: "composio-slack",
      threadId: "thread-1",
      toolCallId: UPLOAD_ID,
      args: UPLOAD_ARGS,
      target: {},
      pictures: [
        {
          id: SHOT_ID,
          name: "screenshot.png",
          mimeType: "image/png",
          sizeBytes: bytes.byteLength,
          width: 1280,
          height: 800,
        },
      ],
      policy: {
        behaviour: "ask",
        source: "safety",
        reason: "Sending something to other people asks you first.",
        kind: "sending",
      },
    },
  };
}

/*
 * A person says yes to a screenshot they can see. While the request waits its card draws the picture,
 * large enough to read, and never the Bot's handle for it. OpenBot holds the picture only until then,
 * so an answered card, live and after a reload, says it wasn't kept, and nothing asks for it again.
 */
describe.skipIf(!asked)("an approval that sends a screenshot", () => {
  for (const engine of engines)
    for (const theme of ["light", "dark"] as const)
      for (const window of WINDOWS)
        for (const choice of ["Allow once", "Deny"] as const) {
          const said = choice === "Deny" ? "Denied" : "Allowed once";
          const name = `${choice === "Deny" ? "denied" : "allowed"}-${engine}-${theme}-${window.width}`;
          test(`shows it, then says it wasn't kept (${choice}), in ${engine}, ${theme}, ${window.width}px`, async () => {
            const bytes = await statusPage(engine);
            const server: Server = {
              messages: ASKED_UPLOAD,
              requests: [uploadRequest(bytes)],
              picture: { bytes, reads: 0 },
            };
            let page = await open(engine, theme, window, server);
            try {
              const card = page.getByRole("region", {
                name: "Waiting for your approval",
              });
              const picture = card.getByRole("img", { name: "screenshot.png" });
              await picture.waitFor({ timeout: 15_000 });
              await styled(page);
              await shoot(page, `screenshot-1-asked-${name}`);
              await expectSettled(() =>
                picture.evaluate(
                  (image) => (image as HTMLImageElement).naturalWidth,
                ),
              ).toBe(1280);
              const drawn = await picture.boundingBox();
              expect(drawn?.height ?? 0).toBeGreaterThan(150);
              expect((drawn?.x ?? 0) + (drawn?.width ?? 0)).toBeLessThanOrEqual(
                window.width,
              );
              await expectSettled(() => card.textContent()).toContain("#ops");
              await expectSettled(() => card.textContent()).not.toContain(
                SHOT_ID,
              );
              expect(await scrollsSideways(page)).toBe(false);

              // Pressed, it opens over the page at full size, and Escape puts it away.
              await picture.click();
              const full = page.getByRole("dialog");
              await full.waitFor({ timeout: 15_000 });
              await styled(page);
              await shoot(page, `screenshot-2-full-${name}`);
              await page.keyboard.press("Escape");
              await full.waitFor({ state: "detached", timeout: 15_000 });

              await answer(page, choice);
              await answerLine(page, said).waitFor({ timeout: 15_000 });
              await card.waitFor({ state: "detached", timeout: 15_000 });

              carriedOn(server);
              server.messages = [
                ...ASKED_UPLOAD,
                {
                  id: "t6",
                  role: "tool",
                  toolCallId: UPLOAD_ID,
                  content:
                    choice === "Deny"
                      ? JSON.stringify({ ok: false, error: DECLINED_BY_PERSON })
                      : "Posted.",
                },
                { id: "a7", role: "assistant", content: "That's done." },
              ];
              const reads = server.picture?.reads;
              for (const when of ["live", "reloaded"]) {
                if (when === "reloaded") {
                  await page.close();
                  page = await open(engine, theme, window, server);
                  await answerLine(page, said).waitFor({ timeout: 15_000 });
                }
                const line = answerLine(page, said);
                await line.locator("summary").click();
                const kept = line.getByRole("list", { name: "Screenshots" });
                await expectSettled(() => kept.textContent()).toContain(
                  "OpenBot didn't keep this screenshot.",
                );
                await styled(page);
                await shoot(page, `screenshot-3-${when}-${name}`);
                // It lines up with the answered card it stands under.
                const row = await kept.boundingBox();
                const above = await line
                  .locator(".bg-card")
                  .first()
                  .boundingBox();
                expect(row?.width).toBe(above?.width as number);
                expect(row?.x).toBe(above?.x as number);
                await expectSettled(() => line.getByRole("img").count()).toBe(
                  0,
                );
                await expectSettled(() => line.textContent()).not.toContain(
                  SHOT_ID,
                );
                expect(await scrollsSideways(page)).toBe(false);
              }
              expect(server.picture?.reads).toBe(reads);
            } finally {
              await page.close();
            }
          }, 120_000);
        }
});

describe.skipIf(!asked)("approval state and viewport review", () => {
  for (const engine of engines) {
    test(`renders pending, allowed once and denied together in ${engine}`, async () => {
      const toolName =
        "RegisterInternationalConferenceParticipationWithoutTravel";
      const pendingCallId = "long-tool-call";
      const pendingCall = {
        ...INVITE_CALL,
        id: "long-request",
        toolCalls: [
          {
            id: pendingCallId,
            type: "function",
            function: {
              name: `mcp__arcade-GoogleCalendar__${toolName}`,
              arguments: "{}",
            },
          },
        ],
      };
      const pendingRequest = inviteRequest();
      const server: Server = {
        messages: [],
        requests: [
          {
            ...pendingRequest,
            id: "pending-long",
            action: {
              ...pendingRequest.action,
              toolRef: `arcade-GoogleCalendar/${toolName}`,
              toolCallId: pendingCallId,
              args: {},
            },
          },
          {
            ...inviteRequest(),
            status: "completed",
            decision: "allow_once",
            decidedAt: "2026-11-25T10:03:00.000Z",
          },
          {
            ...clickRequest(),
            status: "completed",
            decision: "deny",
            decidedAt: "2026-11-25T10:06:00.000Z",
          },
        ],
      };
      const scenarios = [
        { label: "Pending", messages: [ASKED_INVITE, pendingCall] },
        {
          label: "Allowed once",
          messages: [ASKED_INVITE, INVITE_CALL, ...INVITED],
        },
        { label: "Denied", messages: [...ASKED_ORDER, ...DENIED] },
      ];
      const attemptedWrites: string[] = [];
      const appearances = [
        { theme: "light", scale: 100 },
        { theme: "dark", scale: 100 },
        { theme: "dark", skin: "openfuse", scale: 200 },
      ] satisfies { theme: "light" | "dark"; skin?: string; scale: number }[];

      for (const { theme, skin, scale } of appearances) {
        for (const width of [320, 390, 767, 768, 1280]) {
          const window = { width, height: width < 768 ? 844 : 900 };
          const failure =
            width === 390 && theme === "light"
              ? Promise.withResolvers<void>()
              : undefined;
          const page = await open(engine, theme, window, server, {
            scenarios,
            attemptedWrites,
            skin,
            failedDecision: failure && {
              requestId: "pending-long",
              release: failure.promise,
            },
          });
          try {
            const pending = page.getByRole("region", {
              name: "Waiting for your approval",
            });
            await pending.waitFor({ timeout: 15_000 });
            const allowed = answerLine(page, "Allowed once");
            const denied = answerLine(page, "Denied");
            await allowed.waitFor();
            await denied.waitFor();
            await allowed.locator("summary").click();
            await denied.locator("summary").click();
            await styled(page);
            if (scale === 200)
              await page.addStyleTag({ content: "html { font-size: 200%; }" });

            const action = pending.getByRole("button").last();
            // Check the action can receive focus without confirming an approval.
            await action.focus();
            expect(
              await action.evaluate(
                (element) => element === document.activeElement,
              ),
            ).toBe(true);

            const clipped = () =>
              action.evaluate((element) => {
                const button = element.getBoundingClientRect();
                const card = element
                  .closest('[aria-label="Waiting for your approval"]')
                  ?.getBoundingClientRect();
                return (
                  button.left < -0.5 ||
                  button.right > innerWidth + 0.5 ||
                  (card !== undefined &&
                    (button.left < card.left - 0.5 ||
                      button.right > card.right + 0.5))
                );
              });
            const scenario = `approval-states-${engine}-${theme}-${skin ?? "default"}-${scale}-${width}`;
            await shoot(page, scenario);
            const actionClipped = await clipped();
            const pageOverflow = await page.evaluate(
              () =>
                document.documentElement.scrollWidth -
                document.documentElement.clientWidth,
            );
            if (scale === 100) {
              expect({ scenario, pageOverflow, actionClipped }).toEqual({
                scenario,
                pageOverflow: 0,
                actionClipped: false,
              });
            } else if (pageOverflow > 0 || actionClipped) {
              const overflowing = await page.evaluate(() =>
                [...document.querySelectorAll("[data-slot]")].flatMap(
                  (element) => {
                    const { right, width } = element.getBoundingClientRect();
                    return width && right > innerWidth + 0.5
                      ? [element.getAttribute("data-slot")]
                      : [];
                  },
                ),
              );
              console.warn(
                `${scenario} | ${pageOverflow}px horizontal overflow | action clipped ${actionClipped} | ${[...new Set(overflowing)].join(", ")}`,
              );
            }
            if (width === 320 && scale === 100 && theme === "light") {
              // Seed a negative control only in this browser. No demo UI reaches a product bundle.
              await action.evaluate((element) =>
                element.style.setProperty("min-width", "450px"),
              );
              expect(await clipped()).toBe(true);
              await shoot(page, `${scenario}-seeded-clipping`);
            }
            if (failure) {
              await action.click();
              const sending = pending.locator('button[aria-busy="true"]');
              await sending.waitFor();
              await expectSettled(() => sending.isDisabled()).toBe(true);
              await shoot(page, `${scenario}-submitting`);
              failure.resolve();
              const alert = pending.getByRole("alert");
              await alert.waitFor();
              await expectSettled(() => action.isEnabled()).toBe(true);
              await shoot(page, `${scenario}-submission-failed`);
            }
          } finally {
            failure?.resolve();
            await page.close();
          }
        }
      }
      expect(attemptedWrites).toEqual([]);
    }, 120_000);
  }
});
