import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Server } from "bun";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import { expectSettled } from "../../tests/support/settled-read";
import { personBody } from "./accounts-api";
import { botGrantsBody } from "./bot-grants-api";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { browserBuild } from "./browser-bundle";

/**
 * Work OpenBot stopped at a limit, in a real browser: its note says the limit, with Continue, and
 * Continue carries the work on.
 *
 * FOUND IN DOGFOODING (2026-12-14): a long audit stopped at the cost limit with a note that read as
 * an accusation, and the only way on was to type. The leaders say a limit plainly and offer the way
 * on as a button: Claude's "Claude reached its tool-use limit for this turn." with Continue, Cursor's
 * 25-call stop with its resume, ChatGPT's Continue generating.
 *
 * The real conversation in the app's frame (run-ended-unheard.fixture.tsx), against a real HTTP
 * server on this machine that answers at the API's and the runtime's addresses. The person asks, the
 * run streams the Bot's answer and OpenBot's note under it, as the run guard ends a run it stopped.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/run-guard-continue-browser.test.tsx
 *
 * Chromium by default. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With OPENBOT_APP_SHOTS=<dir>
 * each step is saved as run-guard-continue-<step>-<engine>-<theme>-<width>.png.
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

const ASKED = "Audit last month's pull requests for missing tests.";
const ANSWER =
  "I audited 40 of the 90 pull requests: 12 change behaviour with no test. The other 50 are not done yet.";
const NOTE =
  "The Bot reached its limit for one run. What it got done is above. To finish the rest, reply here and it carries on where it stopped.";
const CARRY_ON = "Please carry on where you stopped.";
const CARRIED_ON = "Carrying on from pull request 41.";

const BOT = {
  ...getGetBotResponseMock().bot,
  id: BOT_ID,
  name: "General Assistant",
  mine: true,
  canManage: true,
  systemOwned: false,
  visibility: "private" as const,
};

/** What the server keeps of the thread, and every run asked for. */
type Scene = { stored: unknown[]; runs: { messages: unknown[] }[] };
let scene: Scene = { stored: [], runs: [] };

const json = (body: unknown, status = 200) =>
  Response.json(body, {
    status,
    headers: { "cache-control": "private, no-store" },
  });
const frames = (events: unknown[]) =>
  events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("");

/**
 * A run: the first is stopped at the cost limit, so it ends with the Bot's answer and OpenBot's note
 * (`openbot-run-guard:budget:<run>`); the next carries the work on.
 */
function run(input: {
  threadId: string;
  runId: string;
  messages: unknown[];
}): Response {
  scene.runs.push({ messages: input.messages });
  const said = (id: string, text: string) => [
    { type: "TEXT_MESSAGE_START", messageId: id, role: "assistant" },
    { type: "TEXT_MESSAGE_CONTENT", messageId: id, delta: text },
    { type: "TEXT_MESSAGE_END", messageId: id },
  ];
  const started = {
    type: "RUN_STARTED",
    threadId: input.threadId,
    runId: input.runId,
  };
  const finished = {
    type: "RUN_FINISHED",
    threadId: input.threadId,
    runId: input.runId,
  };
  const answerId = `reply-${input.runId}`;
  if (scene.runs.length === 1) {
    const noteId = `openbot-run-guard:budget:${input.runId}`;
    scene.stored = [
      ...input.messages,
      { id: answerId, role: "assistant", content: ANSWER },
      { id: noteId, role: "assistant", content: NOTE },
    ];
    return new Response(
      frames([
        started,
        ...said(answerId, ANSWER),
        ...said(noteId, NOTE),
        finished,
      ]),
      { headers: { "content-type": "text/event-stream" } },
    );
  }
  scene.stored = [
    ...input.messages,
    { id: answerId, role: "assistant", content: CARRIED_ON },
  ];
  return new Response(
    frames([started, ...said(answerId, CARRIED_ON), finished]),
    {
      headers: { "content-type": "text/event-stream" },
    },
  );
}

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
  if (path.endsWith("/connect"))
    return new Response("", {
      headers: { "content-type": "text/event-stream" },
    });
  if (path.endsWith("/run")) return run(await request.json());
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
        expiresAt: "2026-12-14T23:20:30.000Z",
        threadId: THREAD,
        runId: null,
        realtime: { clientUrl: "ws://127.0.0.1/client", topic: "thread" },
      },
      201,
    );
  const ran = path.match(
    new RegExp(`^${ORGANIZATION}/conversations/${CONVERSATION}/runs/([^/]+)$`),
  );
  if (ran)
    return json({
      run: {
        id: decodeURIComponent(ran[1] ?? ""),
        outcome: "stopped",
        endedAt: new Date().toISOString(),
      },
    });
  if (/\/threads\/[^/]+\/messages$/.test(path))
    return json({ messages: scene.stored });
  return undefined;
}

/** The fixture bundled for the browser. `@/lib/marks` is Vite's `import.meta.glob`, so no marks. */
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
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

describe.skipIf(!asked)("work OpenBot stopped at a limit", () => {
  for (const engine of engines)
    for (const theme of ["light", "dark"] as const)
      for (const window of [
        { width: 1440, height: 900 },
        { width: 390, height: 844 },
      ]) {
        test(`says the limit with Continue, and Continue carries it on, in ${engine}, ${theme}, ${window.width}px`, async () => {
          scene = { stored: [], runs: [] };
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
            const box = page.getByRole("textbox", { name: "Message" });
            await box.waitFor({ timeout: 15_000 });
            await style(page);
            await box.click();
            await page.keyboard.type(ASKED);
            await page.getByRole("button", { name: "Send message" }).click();

            const note = page.getByRole("note", { name: "Note from OpenBot" });
            await note.waitFor({ timeout: 15_000 });
            const press = note.getByRole("button", { name: "Continue" });
            await press.waitFor({ timeout: 15_000 });
            await shoot(
              page,
              `run-guard-continue-stopped-${engine}-${theme}-${window.width}`,
            );
            // The note and its Continue sit inside the window, with nothing pushed sideways.
            const drawn = await note.evaluate((row) => {
              const button = row.querySelector("button");
              const rect = row.getBoundingClientRect();
              const at = button?.getBoundingClientRect();
              return {
                inside: rect.left >= 0 && rect.right <= innerWidth,
                buttonInside:
                  !!at && at.left >= rect.left && at.right <= rect.right,
                sideways: document.documentElement.scrollWidth > innerWidth,
              };
            });
            expect(drawn).toEqual({
              inside: true,
              buttonInside: true,
              sideways: false,
            });

            await press.click();
            await page
              .getByText(CARRIED_ON)
              .first()
              .waitFor({ timeout: 15_000 });
            expect(scene.runs).toHaveLength(2);
            expect(scene.runs[1]?.messages.at(-1)).toMatchObject({
              role: "user",
              content: CARRY_ON,
            });
            // Carried on, the note is no longer the last word: it offers Continue no more.
            await expectSettled(() =>
              page.getByRole("button", { name: "Continue" }).count(),
            ).toBe(0);
            await shoot(
              page,
              `run-guard-continue-carried-${engine}-${theme}-${window.width}`,
            );
          } finally {
            await page.close();
          }
        }, 90_000);
      }
});
