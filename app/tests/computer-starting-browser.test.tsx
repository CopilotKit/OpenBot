import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ComputerControlState } from "@openbot/shared/computer-control";
import type { Server } from "bun";
import type { Browser, BrowserType, Locator, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import { personBody } from "./accounts-api";
import { botGrantsBody } from "./bot-grants-api";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";

/**
 * A Bot's computer starting, in front of the person who opened it, in a real browser.
 *
 * A computer that is off takes a while to come up: on a first start about a minute. A person who
 * opens the Computer before the Bot has used it, or whose Bot's first step is waiting on that start,
 * used to look at a grey frame with one line of muted text in it, and nothing on it moving. Now the
 * frame says the computer is starting, with a progress bar that moves, and switches to the Bot's
 * screen the moment the computer sends its first picture. A computer that can't be reached says so,
 * with Try again.
 *
 * The starting state is OpenBot's own screen, read from the computer's own status (`getComputer`,
 * `wakeComputer`, the screenshot's `ready: false` answer). It is the same whichever Bot uses the
 * computer: the Bot here answers over plain AG-UI events and knows nothing about it.
 *
 * The real conversation route is drawn in the app's frame (computer-panel-phone.fixture.tsx), with
 * the app's stylesheet, against a real HTTP server on this machine that answers as the API, the
 * runtime and the Bot's computer do.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/computer-starting-browser.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each step is saved as computer-starting-<step>-<engine>-<theme>-<width>.png.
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
const BOT_ID = "fernhill-member";
const CONVERSATION = "garden-conversation";
const BOT_PATH = `${ORGANIZATION}/bots/${BOT_ID}`;
const COMPUTER_PATH = `${ORGANIZATION}/computers/${BOT_ID}`;
const OWNER = "Fernhill Member's";

const ASKED = "Open the members' area and tell me my seed allowance.";
const SAYS = "Opening the members' area.";
const ANSWERED = "Your seed allowance is 12 packets this season.";
const MEMBERS = "https://fernhill.example/members";

const BOT = {
  ...getGetBotResponseMock().bot,
  id: BOT_ID,
  name: "Fernhill Member",
  mine: true,
  canManage: true,
  systemOwned: false,
  visibility: "private" as const,
};

const SINCE = "2026-11-26T18:00:00.000Z";
const CONTROL: ComputerControlState = {
  holder: "bot",
  since: SINCE,
  requested: false,
  transitioning: false,
  resumeSnapshotRequired: false,
  recoveryRequired: false,
};

/** Where the Bot's computer is in its life, as its status route says. */
let state: "absent" | "starting" | "ready" | "unreachable" | "failed" =
  "absent";
/** Why a `failed` computer can't start, as the status route says it. */
let failure: {
  reason: string;
  reasonCode: string;
  recoverable: boolean;
} = {
  reason: "It stopped each time it started.",
  reasonCode: "crash_loop",
  recoverable: true,
};
/** How many times the screen asked for the computer to be started. */
let wakes = 0;
/** The thread as the runtime has stored it. */
let stored: unknown[] = [];
/** Holds the Bot's first step until the computer is up, as the real computer route does. */
let up: () => void = () => {};
let isUp: Promise<void> = Promise.resolve();
function bootComputer(to: typeof state) {
  state = to;
  wakes = 0;
  stored = [];
  isUp = new Promise((done) => {
    up = done;
  });
}
function computerIsUp() {
  state = "ready";
  up();
}

/** A picture of the Bot's page, taken by the same browser, as the computer would send it. */
let FRAME = "";
const MEMBERS_PAGE = `<!doctype html><html><body style="margin:0;background:#f6f7f2;color:#1d2a1f;font:20px/1.5 system-ui,sans-serif">
<header style="display:flex;align-items:center;gap:16px;padding:28px 72px;background:#2f5d3a;color:#fff"><strong style="font-size:28px">Fernhill Allotments</strong><span style="opacity:.8">Members' area</span></header>
<main style="padding:48px 72px"><h1 style="margin:0 0 12px;font-size:44px">Welcome back, Sam</h1><p style="margin:0 0 32px;max-width:760px">Your plot, your seed allowance and this season's work days.</p>
<div style="display:flex;gap:24px"><div style="flex:1;background:#fff;border-radius:16px;padding:28px;box-shadow:0 1px 3px #0002"><div style="opacity:.6">Seed allowance</div><div style="font-size:48px;font-weight:700">12 packets</div></div>
<div style="flex:1;background:#fff;border-radius:16px;padding:28px;box-shadow:0 1px 3px #0002"><div style="opacity:.6">Plot</div><div style="font-size:48px;font-weight:700">B14</div></div></div></main></body></html>`;

const json = (body: unknown, status = 200) =>
  Response.json(body, {
    status,
    headers: { "cache-control": "private, no-store" },
  });
const frames = (events: unknown[]) =>
  events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("");

/** The Bot's run: it opens the members' area, then answers once the page is open. */
function run(input: {
  threadId: string;
  runId: string;
  messages: unknown[];
}): Response {
  const messageId = `reply-${input.runId}`;
  const opened =
    (input.messages.at(-1) as { role?: string } | undefined)?.role === "tool";
  const start = {
    type: "RUN_STARTED",
    threadId: input.threadId,
    runId: input.runId,
  };
  const end = {
    type: "RUN_FINISHED",
    threadId: input.threadId,
    runId: input.runId,
  };
  if (opened) {
    stored = [
      ...input.messages,
      { id: messageId, role: "assistant", content: ANSWERED },
    ];
    return new Response(
      frames([
        start,
        { type: "TEXT_MESSAGE_START", messageId, role: "assistant" },
        { type: "TEXT_MESSAGE_CONTENT", messageId, delta: ANSWERED },
        { type: "TEXT_MESSAGE_END", messageId },
        end,
      ]),
      { headers: { "content-type": "text/event-stream" } },
    );
  }
  const call = {
    id: "call-open",
    type: "function",
    function: {
      name: "computer_navigate",
      arguments: JSON.stringify({ url: MEMBERS }),
    },
  };
  stored = [
    ...input.messages,
    { id: messageId, role: "assistant", content: SAYS, toolCalls: [call] },
  ];
  return new Response(
    frames([
      start,
      { type: "TEXT_MESSAGE_START", messageId, role: "assistant" },
      { type: "TEXT_MESSAGE_CONTENT", messageId, delta: SAYS },
      { type: "TEXT_MESSAGE_END", messageId },
      {
        type: "TOOL_CALL_START",
        toolCallId: call.id,
        toolCallName: call.function.name,
        parentMessageId: messageId,
      },
      {
        type: "TOOL_CALL_ARGS",
        toolCallId: call.id,
        delta: call.function.arguments,
      },
      { type: "TOOL_CALL_END", toolCallId: call.id },
      end,
    ]),
    { headers: { "content-type": "text/event-stream" } },
  );
}

/** The Bot's computer, answering as the server's computer routes do for each state. */
async function computer(
  route: string,
  request: Request,
): Promise<Response | undefined> {
  const failed = state === "failed" ? failure : {};
  if (route === "") return json({ botId: BOT_ID, state, ...failed });
  if (route === "/wake" && request.method === "POST") {
    wakes += 1;
    // Started and not waited for: a computer already up, starting or broken is left as it is. One that can't start
    // and may if tried again is started afresh; one that would fail the same way is left failed.
    if (state === "absent") state = "starting";
    if (state === "failed" && failure.recoverable) state = "starting";
    return json({
      botId: BOT_ID,
      state,
      ...(state === "failed" ? failure : {}),
    });
  }
  if (route === "/screenshot")
    return state === "ready"
      ? json({
          base64: FRAME,
          width: 1280,
          height: 800,
          capturedAt: new Date().toISOString(),
          url: MEMBERS,
        })
      : json({
          ready: false,
          state,
          ...(state === "unreachable"
            ? { reason: "The computer did not answer its health check." }
            : {}),
          ...failed,
        });
  if (route === "/control" && request.method === "GET")
    return state === "unreachable" || state === "failed"
      ? json(
          {
            type: "about:blank",
            title: "Computer unavailable",
            status: 503,
            detail: "The computer could not be reached.",
          },
          503,
        )
      : json(CONTROL);
  if (route === "/navigate") {
    // The Bot's step starts a computer that is off, and waits for it to come up.
    if (state === "absent") state = "starting";
    await isUp;
    return json({ ok: true, url: MEMBERS, title: "Members' area" });
  }
  if (route.startsWith("/page-frames/"))
    return json({
      frame: { url: MEMBERS, title: "Members' area", frame: FRAME },
    });
  return undefined;
}

/** What the server answers at the API's, the runtime's and the computer's addresses. */
async function answer(request: Request): Promise<Response | undefined> {
  const path = new URL(request.url).pathname;
  if (path === "/api/copilotkit/info")
    return json({
      version: "fixture",
      agents: { [BOT_ID]: { description: "Fixture", capabilities: {} } },
      mode: "sse",
      telemetryDisabled: true,
    });
  if (path.endsWith("/connect"))
    return new Response("", {
      headers: { "content-type": "text/event-stream" },
    });
  if (path.endsWith("/run")) return run(await request.json());
  if (path.startsWith(COMPUTER_PATH))
    return computer(path.slice(COMPUTER_PATH.length), request);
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
      botComputers: true,
    });
  if (/\/conversations\/[^/]+\/(activity|signal-busy)$/.test(path))
    return new Response(null, { status: 204 });
  if (/\/conversations\/[^/]+\/voice-sessions$/.test(path))
    return json({ sessions: [], nextCursor: null });
  if (/\/conversations\/[^/]+\/refused-turns$/.test(path))
    return json({ refusedTurns: [], nextCursor: null });
  if (/\/threads\/[^/]+\/messages$/.test(path))
    return json({ messages: stored });
  return undefined;
}

/** The fixture bundled for the browser. `@/lib/marks` is Vite's `import.meta.glob`, so no marks. */
async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "computer-panel-phone.fixture.tsx")],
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
  // The computer's picture of the members' area, taken once by the first browser.
  const first = browsers.values().next().value as Browser;
  const shooter = await first.newPage({
    viewport: { width: 1280, height: 800 },
  });
  await shooter.setContent(MEMBERS_PAGE);
  FRAME = (await shooter.screenshot({ type: "png" })).toString("base64");
  await shooter.close();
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
  await page.evaluate(() => document.fonts.ready);
  await still(page);
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `computer-starting-${name}.png`) });
}

const PHONE = { width: 390, height: 844 };
const WIDE = { width: 1440, height: 900 };

/** The conversation, open, with the computer in the given state. */
async function conversation(
  engine: string,
  theme: "light" | "dark",
  window: { width: number; height: number },
): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: window,
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  await page.goto(`${origin}/channel/${CONVERSATION}?theme=${theme}`);
  await page
    .getByRole("textbox", { name: "Message" })
    .waitFor({ timeout: 15_000 });
  await style(page);
  return page;
}

/** The Computer beside the conversation, or over it on a phone. */
function sidebar(page: Page): Locator {
  return page.getByRole("region", { name: "Computer sidebar" });
}

/** The starting state: what it says, and its progress bar. */
function starting(scope: Locator): Locator {
  return scope.locator('[data-slot="computer-starting"]');
}

/** Nothing sideways: the conversation fits the window it is in. */
const fits = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);

describe.skipIf(!asked)("a Bot's computer starting", () => {
  for (const engine of engines)
    for (const theme of ["light", "dark"] as const)
      for (const [size, window] of [
        ["1440", WIDE],
        ["390", PHONE],
      ] as const) {
        test(`opened before the Bot has used it: says it is off, Turn on says it is starting, then shows the screen, in ${engine}, ${theme}, ${size}`, async () => {
          bootComputer("absent");
          const page = await conversation(engine, theme, window);
          try {
            await page.getByRole("button", { name: "Open Computer" }).click();
            const panel = sidebar(page);
            // Opening it starts nothing: it says it is off, with the press that starts it.
            const off = panel
              .getByRole("tabpanel", { name: "Screen" })
              .locator('[data-slot="computer-off"]');
            await off.waitFor({ timeout: 15_000 });
            await expectSettled(() =>
              off.getByRole("status").textContent(),
            ).toBe(
              `${OWNER} computer is off. It starts when the Bot next uses it.`,
            );
            const turnOn = off.getByRole("button", { name: "Turn on" });
            await expectSettled(() => turnOn.isVisible()).toBe(true);
            await shoot(page, `off-${engine}-${theme}-${size}`);
            expect(await fits(page)).toBe(true);
            expect(wakes).toBe(0);

            // Its terminal neither: the terminal's socket would start it, so the tab says it is off, with Turn on.
            await panel.getByRole("tab", { name: "Terminal" }).click();
            await expectSettled(() =>
              panel
                .getByRole("tabpanel", { name: "Terminal" })
                .locator('[data-slot="computer-off"]')
                .getByRole("button", { name: "Turn on" })
                .count(),
            ).toBe(1);
            await expectSettled(() =>
              panel
                .getByRole("tab", { name: "Terminal" })
                .getAttribute("aria-selected"),
            ).toBe("true");
            await shoot(page, `off-terminal-${engine}-${theme}-${size}`);
            expect(await fits(page)).toBe(true);
            expect(wakes).toBe(0);
            await panel.getByRole("tab", { name: "Screen" }).click();
            await off.waitFor();

            await turnOn.click();
            const shown = starting(panel);
            await shown.waitFor({ timeout: 15_000 });
            // The press is what starts it, once.
            expect(wakes).toBe(1);
            await expectSettled(() => off.count()).toBe(0);
            // Said, and said to a screen reader, with a progress bar that names what it is waiting for.
            await expectSettled(() =>
              shown.getByRole("status").textContent(),
            ).toContain(`Starting ${OWNER} computer`);
            const bar = shown.getByRole("progressbar", {
              name: `Starting ${OWNER} computer`,
            });
            await expectSettled(() => bar.count()).toBe(1);
            // Indeterminate: a start's progress isn't known, so the bar claims no percentage.
            await expectSettled(() =>
              bar.getAttribute("aria-valuenow"),
            ).toBeNull();
            await expectSettled(() => panel.getByText(/can't/i).count()).toBe(
              0,
            );
            await shoot(page, `opened-${engine}-${theme}-${size}`);
            // Measured once the Computer has finished opening: a sheet sliding in is wider while it slides.
            expect(await fits(page)).toBe(true);
            // With motion allowed, the bar travels; reduced, it stays where it is.
            await page.emulateMedia({ reducedMotion: "no-preference" });
            const moving = () =>
              bar
                .locator('[data-slot="progress-indicator"]')
                .evaluate(
                  (element) =>
                    getComputedStyle(element).animationName ===
                    "progress-indeterminate",
                );
            expect(await moving()).toBe(true);
            await shoot(page, `opened-moving-${engine}-${theme}-${size}`);
            await page.emulateMedia({ reducedMotion: "reduce" });
            expect(await moving()).toBe(false);

            // The tile opens full size while it starts, and says the same there.
            await panel
              .getByRole("button", { name: "Open the Bot's screen full size" })
              .click();
            const full = page.getByRole("dialog", { name: "The Bot's screen" });
            await starting(full).waitFor();
            await shoot(page, `opened-full-${engine}-${theme}-${size}`);
            await page.keyboard.press("Escape");
            await full.waitFor({ state: "detached" });

            // Up: the screen takes its place, with no reload and nothing pressed.
            computerIsUp();
            await panel
              .getByRole("img", { name: "What the Bot is looking at" })
              .waitFor();
            await expectSettled(() => starting(panel).count()).toBe(0);
            await shoot(page, `ready-${engine}-${theme}-${size}`);
          } finally {
            await page.close();
          }
        }, 90_000);

        test(`the Bot's first step waits for the start: the conversation and the Computer say so, then show the page, in ${engine}, ${theme}, ${size}`, async () => {
          bootComputer("absent");
          const page = await conversation(engine, theme, window);
          try {
            const box = page.getByRole("textbox", { name: "Message" });
            await box.click();
            await page.keyboard.type(ASKED);
            await page.getByRole("button", { name: "Send message" }).click();
            // The Computer stays shut for the Bot's step: its button says the Bot is using it. Opened,
            // the Computer says the computer is coming up for it.
            const computer = page.getByRole("button", {
              name: "Open Computer",
            });
            // Drawn inside the button, so not a role of its own to a screen reader: found by its label.
            const inUse = computer.locator('[aria-label="In use"]');
            await inUse.waitFor({ state: "attached", timeout: 20_000 });
            // It arrived after the page was styled, so style what it draws with, then it is seen.
            await style(page);
            await expectSettled(() => inUse.isVisible()).toBe(true);
            await expectSettled(() => sidebar(page).count()).toBe(0);
            await computer.click();
            const panel = sidebar(page);
            const shown = starting(panel);
            await shown.waitFor({ timeout: 20_000 });
            await expectSettled(() =>
              shown
                .getByRole("progressbar", {
                  name: `Starting ${OWNER} computer`,
                })
                .count(),
            ).toBe(1);
            await shoot(page, `first-step-${engine}-${theme}-${size}`);
            expect(await fits(page)).toBe(true);

            // Up: the step goes through, and the Computer shows the page it opened.
            computerIsUp();
            await panel
              .getByRole("img", { name: "What the Bot is looking at" })
              .waitFor({ timeout: 20_000 });
            await expectSettled(() =>
              starting(page.locator("body")).count(),
            ).toBe(0);
            await shoot(page, `first-step-done-${engine}-${theme}-${size}`);
          } finally {
            await page.close();
          }
        }, 90_000);

        test(`a computer that can't be reached says so, and Try again brings the screen back, in ${engine}, ${theme}, ${size}`, async () => {
          bootComputer("unreachable");
          const page = await conversation(engine, theme, window);
          try {
            await page.getByRole("button", { name: "Open Computer" }).click();
            const panel = sidebar(page);
            const failed = panel.locator('[data-slot="computer-unreachable"]');
            await failed.waitFor({ timeout: 15_000 });
            await expectSettled(() => failed.textContent()).toContain(
              `Can't reach ${OWNER} computer`,
            );
            await expectSettled(() => starting(panel).count()).toBe(0);
            // The provider's own words are for an admin, not this screen.
            await expectSettled(() => failed.textContent()).not.toContain(
              "health check",
            );
            // No wheel on a computer with no screen to drive.
            await expectSettled(() =>
              panel.locator('[data-slot="control-strip"]').count(),
            ).toBe(0);
            const again = failed.getByRole("button", { name: "Try again" });
            await expectSettled(() => again.isVisible()).toBe(true);
            await shoot(page, `unreachable-${engine}-${theme}-${size}`);
            expect(await fits(page)).toBe(true);

            // Try again asks for the computer once more; still unreachable, it still says so.
            await again.click();
            for (let tries = 0; wakes < 1 && tries < 100; tries++)
              await new Promise((done) => setTimeout(done, 50));
            expect(wakes).toBe(1);
            // Answered: the button is back, and the problem is still said.
            await failed
              .getByRole("button", { name: "Try again" })
              .and(failed.locator("button:enabled"))
              .waitFor();
            await expectSettled(() => failed.count()).toBe(1);

            // Back: the screen takes its place, with no reload.
            computerIsUp();
            await panel
              .getByRole("img", { name: "What the Bot is looking at" })
              .waitFor();
            await expectSettled(() => failed.count()).toBe(0);
          } finally {
            await page.close();
          }
        }, 90_000);

        /*
         * A COMPUTER THAT CAN'T START. Seen on a cloud computer that crashed on every start: the screen said "Starting"
         * for ever. The server now says it has failed, why, and whether starting it again may
         * work, and the screen says so with Try again only when it may.
         */
        test(`a computer that keeps crashing says it can't start, and Try again starts it afresh, in ${engine}, ${theme}, ${size}`, async () => {
          bootComputer("failed");
          failure = {
            reason: "It stopped each time it started.",
            reasonCode: "crash_loop",
            recoverable: true,
          };
          const page = await conversation(engine, theme, window);
          try {
            await page.getByRole("button", { name: "Open Computer" }).click();
            const panel = sidebar(page);
            const failed = panel.locator('[data-slot="computer-unreachable"]');
            await failed.waitFor({ timeout: 15_000 });
            await expectSettled(() => failed.textContent()).toContain(
              `Can't start ${OWNER} computer`,
            );
            await expectSettled(() => failed.textContent()).toContain(
              "It stopped each time it started.",
            );
            // Not a computer on its way up, and opening the screen did not start it again by itself.
            await expectSettled(() => starting(panel).count()).toBe(0);
            expect(wakes).toBe(0);
            await expectSettled(() =>
              panel.locator('[data-slot="control-strip"]').count(),
            ).toBe(0);
            const again = failed.getByRole("button", { name: "Try again" });
            await expectSettled(() => again.isVisible()).toBe(true);
            await shoot(page, `cant-start-${engine}-${theme}-${size}`);
            expect(await fits(page)).toBe(true);

            // Try again starts it afresh: the screen says it is starting, then shows the page.
            await again.click();
            await starting(panel).waitFor();
            expect(wakes).toBe(1);
            await expectSettled(() => failed.count()).toBe(0);
            computerIsUp();
            await panel
              .getByRole("img", { name: "What the Bot is looking at" })
              .waitFor();
          } finally {
            await page.close();
          }
        }, 90_000);

        test(`a computer that can't write to its own disk says it can't start, with no Try again, in ${engine}, ${theme}, ${size}`, async () => {
          bootComputer("failed");
          failure = {
            reason: "It can't write to its own disk.",
            reasonCode: "not_writable",
            recoverable: false,
          };
          const page = await conversation(engine, theme, window);
          try {
            await page.getByRole("button", { name: "Open Computer" }).click();
            const panel = sidebar(page);
            const failed = panel.locator('[data-slot="computer-unreachable"]');
            await failed.waitFor({ timeout: 15_000 });
            await expectSettled(() => failed.textContent()).toContain(
              `Can't start ${OWNER} computer`,
            );
            await expectSettled(() => failed.textContent()).toContain(
              "It can't write to its own disk.",
            );
            // Started again it would fail the same way: no Try again, and the next step is an admin.
            await expectSettled(() =>
              failed.getByRole("button", { name: "Try again" }).count(),
            ).toBe(0);
            await expectSettled(() => failed.textContent()).toContain(
              "Ask an admin to check it.",
            );
            await expectSettled(() => starting(panel).count()).toBe(0);
            await shoot(
              page,
              `cant-start-not-writable-${engine}-${theme}-${size}`,
            );
            expect(await fits(page)).toBe(true);
            expect(wakes).toBe(0);
          } finally {
            await page.close();
          }
        }, 90_000);
      }

  /*
   * ONE CLOCK PER START. The wait for a computer's first picture started over each time the screen went out of sight
   * and came back (another tab, another window), so a person who looked away now and then was never told a start had
   * gone on too long. The clock is the page's own, moved on by hand.
   */
  for (const engine of engines)
    test(`a start that runs past its wait is said, though the tab was switched away and back meanwhile, in ${engine}`, async () => {
      bootComputer("absent");
      const browser = browsers.get(engine);
      if (!browser) throw new Error(`no ${engine}`);
      const page = await browser.newPage({
        viewport: WIDE,
        colorScheme: "light",
        reducedMotion: "reduce",
      });
      page.on("pageerror", (error) => console.error(error));
      await page.clock.install();
      try {
        await page.goto(`${origin}/channel/${CONVERSATION}?theme=light`);
        await page
          .getByRole("textbox", { name: "Message" })
          .waitFor({ timeout: 15_000 });
        await style(page);
        await page.getByRole("button", { name: "Open Computer" }).click();
        const panel = sidebar(page);
        await panel
          .locator('[data-slot="computer-off"]')
          .waitFor({ timeout: 15_000 });
        // Styled for what it now draws, so the press lands on the button the person sees.
        await style(page);
        await panel.getByRole("button", { name: "Turn on" }).click();
        await starting(panel).waitFor({ timeout: 15_000 });

        const visibility = (hidden: boolean) =>
          page.evaluate((hidden) => {
            Object.defineProperty(document, "visibilityState", {
              configurable: true,
              get: () => (hidden ? "hidden" : "visible"),
            });
            Object.defineProperty(document, "hidden", {
              configurable: true,
              get: () => hidden,
            });
            document.dispatchEvent(new Event("visibilitychange"));
          }, hidden);

        // Most of the wait goes by in front of the person, then they look at another tab and come back.
        await page.clock.fastForward(150_000);
        await visibility(true);
        await page.clock.fastForward(10_000);
        await visibility(false);
        await starting(panel).waitFor();
        // The rest of the wait, and no more: the start is said to be taking too long.
        await page.clock.fastForward(55_000);
        const stalled = panel.locator('[data-slot="computer-unreachable"]');
        await stalled.waitFor();
        await expectSettled(() => stalled.textContent()).toContain(
          "It's taking longer than usual to start.",
        );
      } finally {
        await page.close();
      }
    }, 90_000);
});
