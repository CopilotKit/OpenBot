import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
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
 * A command the person stopped reads as stopped, not running, then and after the conversation is
 * opened again, in a real browser.
 *
 * Found on 2026-11-30: Stop pressed while a Bot ran a command, and 30 seconds later, the Stop button
 * long gone, the command's line still said "Running a command". The server runs a Bot's command in
 * the Bot's run, and its answer reaches the page in that run's stream, which the Stop closes; the
 * line read "running" from the call having no answer. Opened again, the conversation read it from
 * whatever the thread kept: nothing, or the runtime's own answer for a step its run was stopped
 * under (`{ status: "stopped", ... }`).
 *
 * The real conversation in the app's frame (the fixture `run-ended-unheard-layout.test.tsx` draws
 * too), with the app's stylesheet, against a real HTTP server on this machine at the API's and the
 * runtime's addresses. The run streams the Bot's words and its command, then nothing, as a run does
 * while the server runs the command. The person sends with a real keyboard and presses Stop.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/stopped-command-layout.test.tsx
 *
 * Chromium by default. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With OPENBOT_APP_SHOTS=<dir>
 * each moment is saved as stopped-command-<moment>-<engine>-<theme>-<width>.png.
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

const ASKED = "Build the report and tell me when it's done.";
const ABOUT_TO = "I'll build the report now.";
const COMMAND = "pdflatex -interaction=nonstopmode report.tex";
const CALL = "build";
/** The runtime's answer for a step its run was stopped under, as the thread keeps it. */
const RUNTIME_STOPPED = JSON.stringify({
  status: "stopped",
  reason: "stop_requested",
  message: "Run stopped by user",
});

const BOT = {
  ...getGetBotResponseMock().bot,
  id: BOT_ID,
  name: "General Assistant",
  mine: true,
  canManage: true,
  systemOwned: false,
  visibility: "private" as const,
};

/** What the thread holds, and how many commands the page sent to the gate itself. */
let stored: unknown[] = [];
let gated = 0;

const json = (body: unknown, status = 200) =>
  Response.json(body, {
    status,
    headers: { "cache-control": "private, no-store" },
  });
const frames = (events: unknown[]) =>
  events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("");

/** The thread once the Bot has asked for its command, with the runtime's answer for it or none. */
function thread(person: unknown[], answer?: string): unknown[] {
  return [
    ...person,
    {
      id: "about",
      role: "assistant",
      content: ABOUT_TO,
      toolCalls: [
        {
          id: CALL,
          type: "function",
          function: {
            name: "computer_run_command",
            arguments: JSON.stringify({ command: COMMAND }),
          },
        },
      ],
    },
    ...(answer === undefined
      ? []
      : [{ id: "stopped", role: "tool", toolCallId: CALL, content: answer }]),
  ];
}

/** Ends the run going, as the runtime does once it is asked to stop it. */
let stopRun: (() => void) | undefined;

/**
 * The run: the Bot says what it will do and asks for its command, which the server is running.
 *
 * STOPPED, it ends with nothing more for this page: OpenBot's runtime acknowledges the Stop and the
 * page lets the run go at once (`abortRun` in `@copilotkit/core`), so the runtime's own closing of
 * the open step (`finalizeRunEvents` in `@copilotkit/shared`) reaches the thread, not the page.
 */
function run(input: {
  threadId: string;
  runId: string;
  messages: unknown[];
  protocolVersion?: string;
}): Response {
  stored = thread(
    input.messages.filter(
      (message) => (message as { role?: string }).role === "user",
    ),
  );
  const heard = [
    { type: "RUN_STARTED", threadId: input.threadId, runId: input.runId },
    { type: "TEXT_MESSAGE_START", messageId: "about", role: "assistant" },
    { type: "TEXT_MESSAGE_CONTENT", messageId: "about", delta: ABOUT_TO },
    { type: "TEXT_MESSAGE_END", messageId: "about" },
    {
      type: "TOOL_CALL_START",
      toolCallId: CALL,
      toolCallName: "computer_run_command",
      parentMessageId: "about",
    },
    {
      type: "TOOL_CALL_ARGS",
      toolCallId: CALL,
      delta: JSON.stringify({ command: COMMAND }),
    },
    { type: "TOOL_CALL_END", toolCallId: CALL },
  ];
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(frames(heard)));
        stopRun = () => {
          stopRun = undefined;
          controller.enqueue(
            new TextEncoder().encode(
              frames([
                {
                  type: "RUN_FINISHED",
                  threadId: input.threadId,
                  runId: input.runId,
                  ...(input.protocolVersion !== undefined
                    ? { outcome: { type: "cancelled" } }
                    : {}),
                },
              ]),
            ),
          );
          controller.close();
        };
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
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
  // No run is going when the conversation is opened: nothing to replay.
  if (path.endsWith("/connect"))
    return new Response("", {
      headers: { "content-type": "text/event-stream" },
    });
  if (path.endsWith("/run")) return run(await request.json());
  if (/\/agent\/[^/]+\/stop\//.test(path)) {
    stopRun?.();
    return json({ stopped: true });
  }
  // The page never runs the command itself: the server is running it in the Bot's run.
  if (path === `${ORGANIZATION}/people/me/computer-steps`) {
    gated += 1;
    return json({ detail: "Not here." }, 500);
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
        expiresAt: "2026-11-30T18:20:30.000Z",
        threadId: THREAD,
        runId: null,
        realtime: { clientUrl: "ws://127.0.0.1/client", topic: "thread" },
      },
      201,
    );
  if (/\/threads\/[^/]+\/messages$/.test(path))
    return json({ messages: stored });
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
    // A run's stream stays open while the server runs the command, as the runtime's does.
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

/** The command's line in the conversation, whatever it says of it. */
function commandLine(page: Page): Locator {
  return page
    .locator("details")
    .filter({
      has: page.locator(":scope > summary", { hasText: /a command/ }),
    })
    .last();
}

/** What the command's line says, and whether it still shimmers as running. */
async function readLine(page: Page) {
  const line = commandLine(page);
  await line.waitFor({ timeout: 30_000 });
  const summary = line.locator(":scope > summary");
  return {
    says: ((await summary.textContent()) ?? "").replace(/\s+/g, " ").trim(),
    shimmers: await summary.locator(".tool-line-running").count(),
  };
}

/** The line reads as a command stopped under way, and opens to the block saying so. */
async function expectStopped(page: Page) {
  const line = await readLine(page);
  expect(line.says).toContain("Run a command, interrupted");
  // Named by what ran, never by the runtime's words for the Stop.
  expect(line.says).toContain(COMMAND);
  expect(line.says).not.toContain("Running");
  expect(line.shimmers).toBe(0);
  const block = commandLine(page);
  await block.locator(":scope > summary").click();
  const card = block.locator("section[aria-label]");
  await card.waitFor();
  const text = ((await card.textContent()) ?? "").replace(/\s+/g, " ");
  expect(text).toContain(COMMAND);
  expect(text).toContain("Not completed");
  expect(text).not.toContain("Running");
  await expectSettled(() => card.locator(".tool-line-running").count()).toBe(0);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth > innerWidth,
    ),
  ).toBe(false);
}

describe.skipIf(!asked)("a command the person stopped", () => {
  for (const engine of engines)
    for (const theme of ["light", "dark"] as const)
      for (const window of [
        { width: 1440, height: 900 },
        { width: 390, height: 844 },
      ])
        test(`reads as stopped once Stop is pressed and when the conversation is opened again, in ${engine}, ${theme}, ${window.width}px`, async () => {
          stored = [];
          gated = 0;
          const browser = browsers.get(engine);
          if (!browser) throw new Error(`no ${engine}`);
          const page = await browser.newPage({
            viewport: window,
            colorScheme: theme,
            reducedMotion: "reduce",
          });
          page.on("pageerror", (error) => console.error(error));
          const name = (moment: string) =>
            `stopped-command-${moment}-${engine}-${theme}-${window.width}`;
          try {
            await page.goto(`${origin}/channel/${CONVERSATION}?theme=${theme}`);
            const box = page.getByRole("textbox", { name: "Message" });
            await box.waitFor({ timeout: 15_000 });
            await style(page);
            await box.click();
            await page.keyboard.type(ASKED);
            await page.getByRole("button", { name: "Send message" }).click();

            // Under way: the turn's one line shimmers, reading what the Bot said ("I'll build the
            // report now."), and Stop is offered. The command's own line is inside it.
            const turnLine = page
              .locator('[data-slot="worked-for"][data-running] summary')
              .first();
            await turnLine.waitFor({ timeout: 30_000 });
            await expectSettled(() =>
              turnLine.locator(".tool-line-running").count(),
            ).toBe(1);
            await shoot(page, name("running"));

            const stop = page.getByRole("button", { name: "Stop the Bot" });
            await stop.click();
            await stop.waitFor({ state: "detached", timeout: 15_000 });
            await shoot(page, name("stopped"));
            await expectStopped(page);
            await shoot(page, name("stopped-open"));

            // Opened again, with the runtime's answer for the stopped step in the thread.
            stored = thread(stored.slice(0, 1), RUNTIME_STOPPED);
            await page.reload();
            await commandLine(page).waitFor({ timeout: 30_000 });
            await shoot(page, name("reopened"));
            await expectStopped(page);
            await shoot(page, name("reopened-open"));

            // And with no answer for it at all.
            stored = thread(stored.slice(0, 1));
            await page.reload();
            await expectStopped(page);

            // The page never ran the command itself.
            expect(gated).toBe(0);
          } finally {
            await page.close();
          }
        }, 120_000);
});
