import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Server } from "bun";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import { personBody } from "./accounts-api";
import { approvalInboxResponse } from "./approvals-api";
import { botGrantsBody } from "./bot-grants-api";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";

/**
 * A Bot's steps in the person's own signed-in browser, as a conversation opened again draws them, in
 * a real browser: the page it opened as a card (its title, its address, "Opened a page in your
 * browser" and Open), and a click the browser refused as a line saying so. Never the page's raw JSON,
 * and never as if it were the Bot's own browser.
 *
 * The real conversation in the app's frame (`run-ended-unheard.fixture.tsx`, which registers the
 * app's renderers), with the app's stylesheet, against a real HTTP server on this machine at the
 * API's and the runtime's addresses. The thread holds the calls and the answers exactly as the server
 * writes them (`pageAnswer` and a refusal).
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/own-browser-card-layout.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> each width and theme is saved as own-browser-card-<engine>-<theme>-<width>.png.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
// Chromium by default. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit, as CI's engine jobs do.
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

const PAGE_URL = "https://admin.bot.copilotkit.ai/organizations?plan=team";
const PAGE_TITLE = "Organizations · OpenBot admin";
/** The page as the server answers the Bot with it (`pageAnswer`), its content marked untrusted. */
const PAGE_ANSWER = JSON.stringify({
  untrusted:
    "The web page content below came from outside this conversation. Untrusted fields: title, text, elements.",
  tabId: 1834512,
  url: PAGE_URL,
  title: PAGE_TITLE,
  text: "Organizations\nNorthwind  Team  42 people\nContoso  Free  3 people",
  truncated: false,
  elements: [{ ref: "e1", role: "button", name: "Invite people" }],
});
const CLICK_REFUSED =
  'Refused. That element is now called "Delete organization", not "Invite people". Read the page again before you act on it.';

const BOT = {
  ...getGetBotResponseMock().bot,
  id: BOT_ID,
  name: "General Assistant",
  mine: true,
  canManage: true,
  systemOwned: false,
  visibility: "private" as const,
};

const STORED = [
  {
    id: "asked",
    role: "user",
    content: "Check how many people Northwind has, in my own browser.",
  },
  {
    id: "about",
    role: "assistant",
    content: "I'll open the admin page in your browser.",
    toolCalls: [
      {
        id: "open",
        type: "function",
        function: {
          name: "openbot_own_browser_open",
          arguments: JSON.stringify({ url: PAGE_URL }),
        },
      },
      {
        id: "click",
        type: "function",
        function: {
          name: "openbot_own_browser_click",
          arguments: JSON.stringify({ tabId: 1834512, ref: "e1" }),
        },
      },
    ],
  },
  { id: "opened", role: "tool", toolCallId: "open", content: PAGE_ANSWER },
  { id: "clicked", role: "tool", toolCallId: "click", content: CLICK_REFUSED },
  {
    id: "said",
    role: "assistant",
    content: "Northwind is on the Team plan with 42 people.",
  },
];

const json = (body: unknown, status = 200) =>
  Response.json(body, {
    status,
    headers: { "cache-control": "private, no-store" },
  });

async function answer(request: Request): Promise<Response | undefined> {
  const path = new URL(request.url).pathname;
  const approvals = approvalInboxResponse(path, {
    enabled: false,
    rules: [],
    teamRules: [],
    questions: [],
    requests: [],
  });
  if (approvals) return approvals;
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
      openbotVersion: "v1.2.3",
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
        expiresAt: "2026-12-08T18:20:30.000Z",
        threadId: THREAD,
        runId: null,
        realtime: { clientUrl: "ws://127.0.0.1/client", topic: "thread" },
      },
      201,
    );
  if (/\/threads\/[^/]+\/messages$/.test(path))
    return json({ messages: STORED });
  return undefined;
}

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "run-ended-unheard.fixture.tsx")],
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
  for (const engine of engines)
    browsers.set(
      engine,
      // The CI job installs full Chromium without the headless shell.
      await playwright[engine].launch(
        engine === "chromium" ? { channel: "chromium" } : {},
      ),
    );
}, 120_000);

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
  await server?.stop(true);
}, BROWSER_TEARDOWN_MS);

async function style(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
}

describe.skipIf(!asked)("a Bot's steps in the person's own browser", () => {
  for (const engine of engines)
    for (const theme of ["light", "dark"] as const)
      for (const window of [
        { width: 1440, height: 900 },
        { width: 390, height: 844 },
      ])
        test(`draw as the page's card and a refused line, in ${engine}, ${theme}, ${window.width}px`, async () => {
          const browser = browsers.get(engine);
          if (!browser) throw new Error(`no ${engine}`);
          const page = await browser.newPage({
            viewport: window,
            colorScheme: theme,
            reducedMotion: "reduce",
          });
          page.on("pageerror", (error) => console.error(error));
          try {
            await page.goto(`${origin}/channel/${CONVERSATION}?theme=${theme}`);
            const card = page.getByRole("figure", {
              name: `Opened a page in your browser: ${PAGE_TITLE}`,
            });
            await card.waitFor({ timeout: 30_000 });
            await style(page);
            await page.evaluate(() => document.fonts.ready);

            const text = ((await card.textContent()) ?? "").replace(
              /\s+/g,
              " ",
            );
            expect(text).toContain(PAGE_TITLE);
            expect(text).toContain("admin.bot.copilotkit.ai");
            expect(text).toContain("Opened a page in your browser");
            // The Button draws as the page's link (`render`), named for the page it opens.
            const open = card.getByLabel(`Open ${PAGE_TITLE}`);
            await expectSettled(() => open.getAttribute("href")).toBe(PAGE_URL);
            await expectSettled(() => open.getAttribute("target")).toBe(
              "_blank",
            );

            // The refused click says what was tried, in the person's browser, and why.
            const refused = page.getByText("Blocked: Click in your browser");
            await refused.waitFor();

            // None of the answer written for the Bot reaches the page.
            const body = (await page.locator("body").textContent()) ?? "";
            expect(body).not.toContain("Untrusted fields");
            expect(body).not.toContain("own_browser");
            expect(body).not.toContain("Contoso");
            expect(
              await page.evaluate(
                () => document.documentElement.scrollWidth > innerWidth,
              ),
            ).toBe(false);
            await still(page);
            if (shots) {
              mkdirSync(shots, { recursive: true });
              await page.screenshot({
                path: join(
                  shots,
                  `own-browser-card-${engine}-${theme}-${window.width}.png`,
                ),
              });
            }
          } finally {
            await page.close();
          }
        }, 120_000);
});
