import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { readSubagentResult } from "@openbot/shared/subagent";
import type { Server } from "bun";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { getGetBotDelegationResponseMock } from "@/lib/api/generated/agents/agents.msw";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import { personBody } from "./accounts-api";
import { botGrantsBody } from "./bot-grants-api";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { answered } from "./subagent.fixture";

/**
 * A subtask opened from its conversation reads on a page of its own, in a real browser, with the
 * app's real conversation and subtask routes inside the app's page wrapper, against a real HTTP
 * server on this machine that answers at the API's and the runtime's addresses.
 *
 * Clicking the subtask's row opens /channel/<id>/subtask/<call>: what the Bot asked it, sent from the
 * Bot, the turn's line with its steps, and its answer. Escape or Back goes back to the conversation,
 * which was never taken down: the same page, scrolled where it was, the row that opened the subtask
 * focused again. The page's address opened afresh shows the subtask too, and its Back leads to the
 * conversation.
 *
 * FOUND AGAINST OPENBOT CLOUD, 2026-12-05: the app keys a page by its leaf route (`PageArrival`), and
 * the subtask's route had a key of its own, so opening it took the whole conversation down and put
 * it up again. The conversation read its history again, lost its scroll, and while that read was
 * out the subtask it hands over was gone, so the page went blank.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/subtask-page-browser.test.tsx
 *
 * Chromium by default. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With OPENBOT_APP_SHOTS=<dir>
 * each step is saved as subtask-page-<step>-<engine>-<theme>-<width>.png.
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
const CONVERSATION = "subtask-conversation";
const BOT_PATH = `${ORGANIZATION}/bots/${BOT_ID}`;
const HERE = `/channel/${CONVERSATION}`;
const SUBTASK = `${HERE}/subtask/${answered.call.id}`;
const PARENT_THREAD = answered.parentThreadId;
const result = readSubagentResult(JSON.parse(answered.result));
const SUBAGENT_THREAD = result?.threadId ?? "";

const ASKED = "Which account needs attention first?";
/** Words of the Bot's answer, under the subtask in the conversation. */
const ANSWER =
  "Birch Labs is healthy, but its tax-rate ticket has been open for nine days.";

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
 * The conversation as the runtime keeps it: the person's ask, the Bot's words and the subtask it
 * started (recorded off a real run, see the fixture), the subtask's answer, and the Bot's own. A
 * long reply above it, so the conversation scrolls and its place can be kept.
 */
const STORED = [
  { id: "earlier-ask", role: "user", content: "What changed this week?" },
  {
    id: "earlier-answer",
    role: "assistant",
    content: Array.from(
      { length: 30 },
      (_, line) => `${line + 1}. An account note from this week.`,
    ).join("\n"),
  },
  { id: "ask", role: "user", content: ASKED },
  {
    id: "starting",
    role: "assistant",
    content: "I'll give Birch Labs to a subtask while I check the rest.",
  },
  {
    id: "call-message",
    role: "assistant",
    content: "",
    toolCalls: [
      {
        id: answered.call.id,
        type: "function",
        function: { name: answered.call.name, arguments: answered.call.args },
      },
    ],
  },
  {
    id: "subtask-result",
    role: "tool",
    toolCallId: answered.call.id,
    content: answered.result,
  },
  { id: "answer", role: "assistant", content: ANSWER },
];

const json = (body: unknown, status = 200) =>
  Response.json(body, {
    status,
    headers: { "cache-control": "private, no-store" },
  });

/** What the server answers at the API's and the runtime's addresses. */
async function answer(request: Request): Promise<Response | undefined> {
  const path = new URL(request.url).pathname;
  if (path === "/api/copilotkit/info")
    return json({
      version: "fixture",
      agents: { [BOT_ID]: { description: "Fixture", capabilities: {} } },
      mode: "sse",
      telemetryDisabled: true,
    });
  // No run is going: joining the thread replays nothing.
  if (path.endsWith("/connect"))
    return new Response("", {
      headers: { "content-type": "text/event-stream" },
    });
  if (path.startsWith(`${ORGANIZATION}/people/me/approval-modes/`))
    return json({ asksEveryStep: false });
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
  if (path === `${ORGANIZATION}/conversations/${CONVERSATION}/join-tokens`)
    return json(
      {
        joinToken: "jt",
        expiresAt: new Date(Date.now() + 30_000).toISOString(),
        threadId: PARENT_THREAD,
        runId: null,
        lastRun: null,
        realtime: { clientUrl: "ws://127.0.0.1/client", topic: "thread" },
      },
      201,
    );
  const thread = path.match(/\/threads\/([^/]+)\/messages$/)?.[1];
  if (thread && decodeURIComponent(thread) === PARENT_THREAD)
    return json({ messages: STORED });
  if (thread && decodeURIComponent(thread) === SUBAGENT_THREAD)
    return json({ messages: answered.subagent });
  return undefined;
}

async function bundle(): Promise<string> {
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, "subtask-page.fixture.tsx")],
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
let server: Server<undefined> | undefined;
let origin = "";
let css = "";

beforeAll(async () => {
  if (!asked) return;
  const script = await bundle();
  const figtree = join(packageDir("@fontsource-variable/figtree"), "files");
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
      if (path === "/app.css")
        return new Response(css, { headers: { "content-type": "text/css" } });
      const font = join(figtree, path.split("/").pop() ?? "");
      if (path.startsWith("/files/") && existsSync(font))
        return new Response(Bun.file(font));
      if (path.startsWith("/api/"))
        return (await answer(request)) ?? json({ detail: "Not found." }, 404);
      const theme = new URL(request.url).searchParams.get("theme") ?? "light";
      return new Response(
        `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/conversation.js"></script></body></html>`,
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
});

/**
 * Styled with the classes on the page now, as the app's build styles every class it has: served to
 * the next page load, and laid over this one at once.
 */
async function styled(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  for (const name of classes) styledClasses.add(name);
  css = await stylesheet([...styledClasses]);
  await page.addStyleTag({ content: css });
}

/** Every class a page of this test has drawn, so the stylesheet keeps the earlier pages' too. */
const styledClasses = new Set<string>();

async function shoot(page: Page, name: string) {
  await styled(page);
  await still(page);
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

/** Until the page's address is `path`: an address the app moved to itself, so no page loads. */
async function at(page: Page, path: string) {
  await page.waitForFunction((want) => location.pathname === want, path, {
    timeout: 15_000,
  });
}

/** The conversation's own scroller, under the subtask's page or alone. */
const conversationScroller = (page: Page) =>
  page.locator(
    '[data-slot="conversation"] [data-slot="message-scroller-viewport"]',
  );

describe.skipIf(!asked)("a subtask's page", () => {
  for (const engine of engines)
    for (const theme of ["light", "dark"] as const)
      for (const window of [
        { width: 1280, height: 800 },
        { width: 390, height: 844 },
      ])
        test(`opens from its row in place of the conversation and goes back to it as it was, in ${engine}, ${theme}, ${window.width}px`, async () => {
          const browser = browsers.get(engine);
          if (!browser) throw new Error(`no ${engine}`);
          const page = await browser.newPage({
            viewport: window,
            colorScheme: theme,
            reducedMotion: "reduce",
          });
          page.on("pageerror", (error) => console.error(error));
          const name = (step: string) =>
            `subtask-page-${step}-${engine}-${theme}-${window.width}`;
          try {
            await page.goto(`${origin}${HERE}?theme=${theme}`);
            await page.getByText(ANSWER).waitFor({ timeout: 15_000 });
            await styled(page);

            // The finished turn's line, opened, lists the subtask: a link to its own page.
            await page
              .locator('[data-slot="worked-for"] summary')
              .last()
              .click();
            const row = page.getByRole("link", {
              name: /For customer account Birch Labs/,
            });
            await row.scrollIntoViewIfNeeded();
            expect(await row.getAttribute("href")).toBe(SUBTASK);
            // The conversation as it is now: its scroller, marked, and where it is scrolled to.
            const scroller = conversationScroller(page);
            await scroller.evaluate((element) => {
              (element as HTMLElement).dataset.kept = "yes";
            });
            await shoot(page, name("1-conversation"));
            const scrolledTo = await scroller.evaluate(
              (element) => element.scrollTop,
            );

            await row.click();
            await at(page, SUBTASK);
            const subtask = page.locator('[data-slot="subtask-page"]');
            // What the Bot asked it, sent from the Bot; its steps on the turn's line; its answer.
            await subtask
              .getByText("Sent from General Assistant")
              .waitFor({ timeout: 15_000 });
            await subtask
              .getByText(/^For customer account Birch Labs/)
              .waitFor();
            await subtask
              .getByText("Marco Diaz", { exact: false })
              .first()
              .waitFor({ timeout: 15_000 });
            await subtask
              .locator('[data-slot="worked-for"] summary')
              .waitFor({ timeout: 15_000 });
            expect(await subtask.getByText(/You are a subagent/).count()).toBe(
              0,
            );
            // Back takes the focus: the row that opened it is behind the page now.
            expect(
              await page.evaluate(() =>
                document.activeElement?.getAttribute("aria-label"),
              ),
            ).toBe("Back to the conversation");
            // The conversation is still drawn under it, inert, the very same one.
            expect(await page.locator('[data-kept="yes"]').count()).toBe(1);
            expect(
              await page
                .locator('[data-slot="conversation"]')
                .getAttribute("inert"),
            ).not.toBeNull();
            await shoot(page, name("2-subtask"));

            // Escape goes back, to the conversation as it was left.
            await page.keyboard.press("Escape");
            await at(page, HERE);
            await subtask.waitFor({ state: "detached" });
            expect(await page.locator('[data-kept="yes"]').count()).toBe(1);
            expect(
              Math.abs(
                (await scroller.evaluate((element) => element.scrollTop)) -
                  scrolledTo,
              ),
            ).toBeLessThanOrEqual(1);
            expect(
              await page.evaluate(() =>
                document.activeElement?.getAttribute("href"),
              ),
            ).toBe(SUBTASK);
            await shoot(page, name("3-back"));

            // Opened afresh at its own address, it shows the subtask; its Back leads to the conversation.
            await page.goto(`${origin}${SUBTASK}?theme=${theme}`);
            await page
              .locator('[data-slot="subtask-page"]')
              .getByText("Marco Diaz", { exact: false })
              .first()
              .waitFor({ timeout: 20_000 });
            await shoot(page, name("4-opened-afresh"));
            await page
              .getByRole("button", { name: "Back to the conversation" })
              .click();
            await at(page, HERE);
            await page.getByText(ANSWER).waitFor({ timeout: 15_000 });
          } finally {
            await page.close();
          }
        }, 120_000);
});
