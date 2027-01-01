import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Server } from "bun";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import { atTestEnd, waitUntil } from "../../tests/support/wait-until";
import { personBody } from "./accounts-api";
import { botGrantsBody } from "./bot-grants-api";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";

/**
 * A Bot made after OpenBot opened has a page that works: in a real browser, with the real Bot page
 * and CopilotKit's runtime client set up as the app sets it up, against a real HTTP server on this
 * machine that answers at the API's and the runtime's addresses.
 *
 * FOUND IN PRODUCTION, 1.2.4 TO 1.2.13. Eight people, seven of them in OpenBot Desktop, on OpenBot
 * Cloud and on their own computers, opened a Bot's page and got the error screen instead:
 * "useAgent: Agent 'agent_…' not found after runtime sync (runtimeUrl=/api/copilotkit). Known
 * agents: [channel:channel_…]". CopilotKit's client asks the runtime which Bots there are once, when
 * the app opens, and the page bound to its Bot by id. A Bot made, copied or shared since (or made
 * on another device while OpenBot Desktop stayed open) was on OpenBot's list of Bots but not on the
 * runtime's, and binding to it threw. The server builds the Bot each request names, so the Bot
 * could always run; only the page could not reach it.
 *
 * And a Bot that isn't there at all (deleted, or not shared with the person) says so, with a way on.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/bot-not-synced-browser.test.tsx
 *
 * Chromium by default. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With OPENBOT_APP_SHOTS=<dir>
 * each step is saved as bot-not-synced-<case>-<engine>-<theme>-<width>.png.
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

/** The Bot OpenBot had when the app opened. */
const FIRST = {
  ...getGetBotResponseMock().bot,
  id: "general-assistant",
  name: "General Assistant",
  title: "Everyday work",
  mine: true,
  canManage: true,
  systemOwned: false,
  hidden: false,
  visibility: "private" as const,
};
/** The Bot made once the app was open, by its generated id, as OpenBot makes one. */
const MADE = {
  ...FIRST,
  id: "agent_5e8a8ab1-7f57-4b18-af92-7d51d13d4fd6",
  name: "Research Bot",
  title: "Research",
};
const GONE = "agent_0287d35d-27a7-4898-ba5b-456399f2589a";
const ANSWER = "Research Bot here. What should I look into?";

/**
 * What the server has: the Bots, which Bot and thread each run the runtime was asked for was for,
 * the threads it minted, and every write the API was sent.
 */
type Scene = {
  bots: (typeof FIRST)[];
  runsFor: string[];
  runsIn: string[];
  minted: string[];
  writes: string[];
  infoAsked: number;
};
const fresh = (): Scene => ({
  bots: [FIRST],
  runsFor: [],
  runsIn: [],
  minted: [],
  writes: [],
  infoAsked: 0,
});
let scene: Scene = fresh();

const json = (body: unknown, status = 200) =>
  Response.json(body, {
    status,
    headers: { "cache-control": "private, no-store" },
  });
const frame = (event: unknown) => `data: ${JSON.stringify(event)}\n\n`;
const sse = (events: unknown[]) =>
  new Response(events.map(frame).join(""), {
    headers: { "content-type": "text/event-stream" },
  });

/** The Bot's answer to a run, as the runtime streams it. */
function run(agentId: string, input: { threadId: string; runId: string }) {
  scene.runsFor.push(agentId);
  scene.runsIn.push(input.threadId);
  const { threadId, runId } = input;
  const reply = `reply-${runId}`;
  return sse([
    { type: "RUN_STARTED", threadId, runId },
    { type: "TEXT_MESSAGE_START", messageId: reply, role: "assistant" },
    { type: "TEXT_MESSAGE_CONTENT", messageId: reply, delta: ANSWER },
    { type: "TEXT_MESSAGE_END", messageId: reply },
    { type: "RUN_FINISHED", threadId, runId },
  ]);
}

/** What the server answers at the API's and the runtime's addresses. */
async function answer(request: Request): Promise<Response | undefined> {
  const path = new URL(request.url).pathname;
  // The runtime lists every Bot the server has when it is asked: the app asks once, as it opens.
  if (path === "/api/copilotkit/info") {
    scene.infoAsked += 1;
    return json({
      version: "fixture",
      agents: Object.fromEntries(
        scene.bots.map((bot) => [
          bot.id,
          { description: bot.title, capabilities: {} },
        ]),
      ),
      mode: "sse",
      telemetryDisabled: true,
    });
  }
  // A Bot the server has runs when a request names it, whatever the app was told when it opened.
  const runtime = path.match(
    /^\/api\/copilotkit\/agent\/([^/]+)\/(run|connect)$/,
  );
  if (runtime) {
    const agentId = decodeURIComponent(runtime[1] ?? "");
    if (!scene.bots.some((bot) => bot.id === agentId))
      return json({ error: "Agent not found" }, 404);
    if (runtime[2] === "connect") return sse([]);
    return run(agentId, await request.json());
  }
  // A product event says what showed and makes nothing; every other write is recorded.
  if (
    path.startsWith(`${ORGANIZATION}/`) &&
    path !== `${ORGANIZATION}/product-events` &&
    request.method !== "GET"
  )
    scene.writes.push(`${request.method} ${path}`);
  if (path === `${ORGANIZATION}/bots`)
    return json({ bots: scene.bots, nextCursor: null });
  const one = path.match(new RegExp(`^${ORGANIZATION}/bots/([^/]+)$`));
  if (one) {
    const bot = scene.bots.find(
      (candidate) => candidate.id === decodeURIComponent(one[1] ?? ""),
    );
    return bot
      ? json({ bot })
      : json(
          {
            type: "https://open.bot/errors/not-found",
            title: "Not found.",
            status: 404,
            detail: "Bot not found.",
          },
          404,
        );
  }
  if (/\/bots\/[^/]+\/grants$/.test(path)) return json(botGrantsBody());
  if (/\/bots\/[^/]+\/components$/.test(path))
    return json({ components: [], nextCursor: null });
  if (path === `${ORGANIZATION}/conversation-threads`) {
    const threadId = `thread-${crypto.randomUUID()}`;
    scene.minted.push(threadId);
    return json({ threadId }, 201);
  }
  if (path.startsWith(`${ORGANIZATION}/people/me/approval-modes/`))
    return json({ asksEveryStep: false });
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
      openbotVersion: "v1.2.13",
    });
  if (path === `${ORGANIZATION}/deployment`)
    return json({
      generativeUi: false,
      selfHostBanner: false,
      localEvaluation: false,
      edition: "personal",
      authProviders: [],
      ssoConfigured: false,
      ssoRequired: false,
    });
  return undefined;
}

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "bot-not-synced.fixture.tsx")],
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
      if (path === "/bot-page.js")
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
        `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/bot-page.js"></script></body></html>`,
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
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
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

/** The app, opened somewhere other than a Bot's page, once the runtime has said which Bots it has. */
async function openElsewhere(page: Page, theme: string) {
  await page.goto(`${origin}/bots?theme=${theme}`);
  await page.getByText("Somewhere else in OpenBot").waitFor();
  await waitUntil(
    () => scene.infoAsked > 0,
    "the runtime to be asked which Bots it has",
  );
  expect(scene.infoAsked).toBe(1);
}

/** What the router's error screen says when a page throws (TanStack Router's own). */
const ERROR_SCREEN = "Something went wrong!";

const LOOKS = [
  { width: 1440, height: 900, theme: "light" },
  { width: 1440, height: 900, theme: "dark" },
  { width: 390, height: 844, theme: "light" },
  { width: 390, height: 844, theme: "dark" },
] as const;

describe.skipIf(!asked)("a Bot's page", () => {
  for (const engine of engines)
    for (const look of LOOKS)
      test(`opens and answers for a Bot made after OpenBot opened, in ${engine}, ${look.theme}, ${look.width}px`, async () => {
        scene = fresh();
        const browser = browsers.get(engine);
        if (!browser) throw new Error(`no ${engine}`);
        const page = await browser.newPage({
          viewport: { width: look.width, height: look.height },
          colorScheme: look.theme,
          reducedMotion: "reduce",
        });
        // Closed in a hook, not a `finally`: a wait that never ends never reaches a `finally`.
        atTestEnd(() => page.close());
        const thrown: string[] = [];
        page.on("pageerror", (error) => thrown.push(error.message));
        page.on("console", (message) => {
          if (message.type() === "error") thrown.push(message.text());
        });
        await openElsewhere(page, look.theme);

        // The person makes a Bot, and OpenBot opens its page.
        scene.bots = [FIRST, MADE];
        await go(page, `/bot?agent=${MADE.id}`);

        const box = page.getByRole("textbox", { name: "Message" });
        await box
          .or(page.getByText(ERROR_SCREEN))
          .first()
          .waitFor({ timeout: 15_000 });
        await shoot(
          page,
          `bot-not-synced-opened-${engine}-${look.theme}-${look.width}`,
        );
        await expectSettled(async () => ({
          errorScreen: await page.getByText(ERROR_SCREEN).count(),
          thrown: thrown.filter((said) =>
            said.includes("not found after runtime sync"),
          ),
        })).toEqual({ errorScreen: 0, thrown: [] });
        await expectSettled(
          async () =>
            await page.getByRole("heading", { name: MADE.name }).count(),
        ).toBe(1);

        // Opened, it made nothing: no thread is minted until something is said.
        expect(scene.writes).toEqual([]);

        // And it answers: the run goes to the Bot that was made, in the thread its first message
        // named, minted once.
        await box.click();
        await page.keyboard.type("Hello");
        await page.getByRole("button", { name: "Send message" }).click();
        await page.getByText(ANSWER).waitFor({ timeout: 15_000 });
        expect(scene.runsFor).toEqual([MADE.id]);
        expect(scene.writes).toEqual([
          `POST ${ORGANIZATION}/conversation-threads`,
        ]);
        expect(scene.runsIn).toEqual(scene.minted);
        await shoot(
          page,
          `bot-not-synced-answered-${engine}-${look.theme}-${look.width}`,
        );
      }, 60_000);

  for (const engine of engines)
    for (const look of LOOKS)
      test(`says a Bot that isn't there isn't available, with a way on, in ${engine}, ${look.theme}, ${look.width}px`, async () => {
        scene = fresh();
        const browser = browsers.get(engine);
        if (!browser) throw new Error(`no ${engine}`);
        const page = await browser.newPage({
          viewport: { width: look.width, height: look.height },
          colorScheme: look.theme,
          reducedMotion: "reduce",
        });
        // Closed in a hook, not a `finally`: a wait that never ends never reaches a `finally`.
        atTestEnd(() => page.close());
        await openElsewhere(page, look.theme);
        await go(page, `/bot?agent=${GONE}`);
        const said = page.getByText(
          "This Bot isn't available to you. It may have been deleted, or it isn't shared with you.",
        );
        await said
          .or(page.getByText(/no Bot called/))
          .first()
          .waitFor({ timeout: 15_000 });
        await shoot(
          page,
          `bot-not-synced-unavailable-${engine}-${look.theme}-${look.width}`,
        );
        await expectSettled(async () => await said.count()).toBe(1);
        await expectSettled(
          async () => await page.getByText(ERROR_SCREEN).count(),
        ).toBe(0);
        await page.getByRole("button", { name: "Open Bots" }).click();
        await page.getByText("Somewhere else in OpenBot").waitFor();
        expect(new URL(page.url()).pathname).toBe("/bots");
      }, 60_000);
});
