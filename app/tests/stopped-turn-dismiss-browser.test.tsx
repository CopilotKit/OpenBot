import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Server } from "bun";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import { TURN_INTERRUPTED } from "@/lib/copilot/stopped-turn";
import { personBody } from "./accounts-api";
import { botGrantsBody } from "./bot-grants-api";
import { still } from "./page-still";

/**
 * An interrupted turn's notice, dismissed, stays dismissed: in a real browser, through a reload.
 *
 * FOUND IN A USER STUDY ON OPENBOT CLOUD, 2026-12-01. The server running a long turn was restarted
 * under it, the backend ended the run "Runner connection dropped", and the conversation said the
 * Bot was interrupted. The person tried to dismiss that notice and couldn't: it had no control to
 * dismiss it, and Escape did nothing. They typed to the Bot, and it carried on.
 *
 * The real conversation in the app's frame (run-ended-unheard.fixture.tsx), against a real HTTP
 * server on this machine that answers at the API's and the runtime's addresses. The run streams its
 * start and the Bot's first words, and then the backend ends it the way its event store does. The
 * page is then loaded again, and the join replays the run's end as the runtime does, so the notice
 * is said again unless its dismissal was kept.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/stopped-turn-dismiss-browser.test.tsx
 *
 * Chromium by default. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With OPENBOT_APP_SHOTS=<dir>
 * each step is saved as stopped-turn-dismiss-<how>-<step>-<engine>-<theme>.png.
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

const ASKED = "Summarise last week's customer meetings for Nicky.";
const SAVED =
  "I found five customer meetings from last week. Reading the first transcript now.";
const CARRY_ON_TYPED = "What are you doing? Please carry on.";

const BOT = {
  ...getGetBotResponseMock().bot,
  id: BOT_ID,
  name: "General Assistant",
  mine: true,
  canManage: true,
  systemOwned: false,
  visibility: "private" as const,
  ...(process.env.DIAG_OPENBOT_MODEL
    ? { runsOnOpenBotModel: process.env.DIAG_OPENBOT_MODEL === "1" }
    : {}),
};
console.error("BOT runsOnOpenBotModel", BOT.runsOnOpenBotModel);

/** What the runtime keeps of the thread: every run's events, and the messages said. */
type Scene = { runs: number; recorded: unknown[]; stored: unknown[] };
let scene: Scene = { runs: 0, recorded: [], stored: [] };
let held = Promise.withResolvers<void>();

const json = (body: unknown, status = 200) =>
  Response.json(body, {
    status,
    headers: { "cache-control": "private, no-store" },
  });
const frames = (events: unknown[]) =>
  events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("");
const sse = (events: unknown[]) =>
  new Response(frames(events), {
    headers: { "content-type": "text/event-stream" },
  });

/**
 * A run the backend ends part way: the Bot says what it found, and the server running it goes away,
 * so the event store ends the run "Runner connection dropped", word for word.
 */
function run(input: {
  threadId: string;
  runId: string;
  messages: { id: string; role: string }[];
}): Response {
  scene.runs += 1;
  const messageId = `reply-${input.runId}`;
  const said = scene.runs === 1 ? SAVED : "Reading the second transcript now.";
  const events = [
    { type: "RUN_STARTED", threadId: input.threadId, runId: input.runId },
    { type: "TEXT_MESSAGE_START", messageId, role: "assistant" },
    { type: "TEXT_MESSAGE_CONTENT", messageId, delta: said },
    { type: "TEXT_MESSAGE_END", messageId },
    { type: "RUN_ERROR", message: "Runner connection dropped" },
  ];
  scene.recorded.push(...events);
  const known = new Set(
    scene.stored.map((message) => (message as { id: string }).id),
  );
  scene.stored = [
    ...scene.stored,
    ...input.messages.filter(
      (message) => message.role === "user" && !known.has(message.id),
    ),
    { id: messageId, role: "assistant", content: said },
  ];
  return sse(events);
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
  // Joining the thread replays every run's events, as the runtime's runners do.
  if (path.endsWith("/connect")) return sse(scene.recorded);
  if (path.endsWith("/run")) return run(await request.json());
  if (path.startsWith(`${ORGANIZATION}/people/me/approval-modes/`))
    return json({ asksEveryStep: false });
  if (/\/agent\/[^/]+\/stop\//.test(path)) return json({ stopped: true });
  if (path === `${BOT_PATH}/delegation` && process.env.DIAG_HOLD) {
    await held.promise;
    return json({ detail: "Not found." }, 404);
  }
  if (path === `${BOT_PATH}/delegation` && process.env.DIAG_DELEGATION_DELAY) {
    await Bun.sleep(Number(process.env.DIAG_DELEGATION_DELAY));
    return json({ detail: "Not found." }, 404);
  }
  if (path === BOT_PATH) {
    await Bun.sleep(Number(process.env.DIAG_BOT_DELAY ?? 0));
    return json({ bot: BOT });
  }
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
        expiresAt: "2026-12-01T21:20:30.000Z",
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
        outcome: "failed",
        endedAt: new Date().toISOString(),
      },
    });
  if (/\/threads\/[^/]+\/messages$/.test(path))
    return json({ messages: scene.stored });
  return undefined;
}

/** The fixture bundled for the browser. `@/lib/marks` is Vite's `import.meta.glob`, so no marks. */
async function bundle(): Promise<string> {
  const built = await Bun.build({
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
  await Bun.sleep(Number(process.env.DIAG_COMPILE_DELAY ?? 0));
  return compiler.build(classes);
}

const browsers = new Map<string, Browser>();
let server: Server<undefined> | undefined;
let origin = "";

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
      const font = join(figtree, path.split("/").pop() ?? "");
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
});

/** Styled for everything now on the page. */
async function style(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  for (const c of classes) collected.add(c);
  const t0 = performance.now();
  const css = await stylesheet([...new Set(classes)]);
  compileMs.push(Math.round(performance.now() - t0));
  await page.addStyleTag({ content: css });
}
const collected = new Set<string>();
const compileMs: number[] = [];

async function shoot(page: Page, name: string) {
  await style(page);
  await still(page);
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

/** The message box, once the conversation is open and has stopped working. */
async function composer(page: Page) {
  const box = page.getByRole("textbox", { name: "Message" });
  await box.waitFor({ timeout: 15_000 });
  await page
    .getByRole("button", { name: "Stop the Bot" })
    .waitFor({ state: "detached", timeout: 15_000 });
  return box;
}

async function type(page: Page, text: string) {
  const box = await composer(page);
  await style(page);
  await box.click();
  await page.keyboard.type(text);
  await page.getByRole("button", { name: "Send message" }).click();
}

describe.skipIf(!asked)("an interrupted turn's notice", () => {
  for (const round of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])
    for (const engine of engines)
      for (const theme of ["light", "dark"] as const)
        for (const how of ["Dismiss", "Escape"] as const)
          for (const window of [
            { width: 1280, height: 800 },
            { width: 390, height: 844 },
          ])
            if (round === 1 || (engine === "chromium" && window.width === 1280))
              test(`dismissed with ${how} stays dismissed through a reload, until the next turn, in ${engine}, ${theme}, ${window.width}px${round > 1 ? ` #${round}` : ""}`, async () => {
                scene = { runs: 0, recorded: [], stored: [] };
                collected.clear();
                held = Promise.withResolvers<void>();
                const began = Date.now();
                if (round > 1) {
                  // A fresh browser, as the file's first case has.
                  await browsers.get(engine)?.close();
                  const playwright = await import("playwright-core");
                  browsers.set(
                    engine,
                    await playwright[engine].launch(
                      engine === "chromium" ? { channel: "chromium" } : {},
                    ),
                  );
                }
                const browser = browsers.get(engine);
                if (!browser) throw new Error(`no ${engine}`);
                const page = await browser.newPage({
                  viewport: window,
                  colorScheme: theme,
                  reducedMotion: "reduce",
                });
                page.on("pageerror", (error) => console.error(error));
                await page.addInitScript(() => {
                  const seen: string[] = [];
                  (window as unknown as { __mounts: string[] }).__mounts = seen;
                  let last: Element | null = null;
                  new MutationObserver(() => {
                    const row = document.querySelector(
                      '[data-testid="transcript-stopped"]',
                    );
                    if (row !== last) {
                      last = row;
                      seen.push(
                        `${Math.round(performance.now())} ${row ? `row in ${row.parentElement?.className.slice(0, 30)} kids=${row.children.length}` : "none"}`,
                      );
                    }
                  }).observe(document, { childList: true, subtree: true });
                });
                if (process.env.DIAG_CPU && engine === "chromium") {
                  const cdp = await page.context().newCDPSession(page);
                  await cdp.send("Emulation.setCPUThrottlingRate", {
                    rate: Number(process.env.DIAG_CPU),
                  });
                }
                const name = (step: string) =>
                  `stopped-turn-dismiss-${how.toLowerCase()}-${step}-${engine}-${theme}-${window.width}`;
                try {
                  await page.goto(
                    `${origin}/channel/${CONVERSATION}?quietMs=400&theme=${theme}`,
                  );
                  await type(page, ASKED);

                  const stopped = page.getByTestId("transcript-stopped");
                  await stopped.waitFor({ timeout: 15_000 });
                  expect(await stopped.getByRole("alert").textContent()).toBe(
                    TURN_INTERRUPTED,
                  );
                  const shownAt = Date.now() - began;
                  await shoot(page, name("1-before"));
                  if (process.env.DIAG_HOLD) {
                    held.resolve();
                    await page.waitForFunction(
                      () =>
                        document
                          .querySelector('[data-testid="transcript-stopped"]')
                          ?.parentElement?.classList.contains("items-start"),
                      undefined,
                      { timeout: 10_000, polling: "raf" },
                    );
                    if (process.env.DIAG_HOLD === "still") await still(page);
                  }
                  const measuredAt = Date.now() - began;
                  // Dismiss sits beside the sentence, inside the notice, at any width.
                  const drawn = await stopped.evaluate((row) => {
                    const dismiss = row.querySelector('[aria-label="Dismiss"]');
                    const said = row.querySelector('[role="alert"]');
                    const box = row.getBoundingClientRect();
                    const button = dismiss?.getBoundingClientRect();
                    const sentence = said?.getBoundingClientRect();
                    (window as unknown as { __drawn: unknown }).__drawn = {
                      at: Math.round(performance.now()),
                      box: JSON.stringify(box),
                      button: JSON.stringify(button),
                      sentence: JSON.stringify(sentence),
                      wrapped: row.parentElement?.className,
                      connected: row.isConnected,
                      kids: [...row.children].map((k) => [
                        k.getAttribute("data-slot") ?? k.localName,
                        getComputedStyle(k).display,
                        JSON.stringify(k.getBoundingClientRect()),
                      ]),
                      rowDisplay: getComputedStyle(row).display,
                      rowHtml: row.innerHTML.length,
                      text: row.textContent,
                      sheets: document.styleSheets.length,
                    };
                    return {
                      inside:
                        !!button &&
                        button.left >= box.left &&
                        button.right <= box.right,
                      besideSentence:
                        !!button &&
                        !!sentence &&
                        button.top < sentence.bottom &&
                        button.bottom > sentence.top,
                      sideways:
                        document.documentElement.scrollWidth > innerWidth,
                    };
                  });
                  console.error("TIMING", engine, theme, how, window.width, {
                    shownAt,
                    measuredAt,
                    compileMs,
                    besideSentence: drawn.besideSentence,
                    wrapped: await page.evaluate(
                      () =>
                        (window as unknown as { __drawn: { wrapped?: string } })
                          .__drawn.wrapped,
                    ),
                    drawnAt: await page.evaluate(
                      () =>
                        (window as unknown as { __drawn: { at: number } })
                          .__drawn.at,
                    ),
                    mounts: await page.evaluate(
                      () =>
                        (window as unknown as { __mounts: string[] }).__mounts,
                    ),
                  });
                  if (!drawn.besideSentence)
                    console.error(
                      "DRAWN",
                      JSON.stringify(
                        await page.evaluate(() => ({
                          drawn: (window as unknown as { __drawn: unknown })
                            .__drawn,
                          mounts: (window as unknown as { __mounts: unknown })
                            .__mounts,
                        })),
                      ),
                    );
                  if (!drawn.besideSentence || process.env.DIAG_ALWAYS)
                    console.error(
                      "DIAG",
                      { shownAt, measuredAt },
                      "ROWPNG",
                      (
                        await page.screenshot({
                          type: "jpeg",
                          quality: 40,
                        })
                      ).toString("base64"),
                      "ENDPNG",
                      await page.evaluate(() =>
                        document.body.innerText.slice(0, 1500),
                      ),
                      JSON.stringify(
                        await stopped.evaluate(
                          (row, had) => {
                            const r = (e: Element | null) =>
                              e
                                ? JSON.stringify(e.getBoundingClientRect())
                                : null;
                            const chain: string[] = [];
                            for (
                              let e: Element | null = row;
                              e && chain.length < 12;
                              e = e.parentElement
                            )
                              chain.push(
                                `${e.localName}.${[...e.classList].join(".")} ${getComputedStyle(e).display} w=${Math.round(e.getBoundingClientRect().width)}`,
                              );
                            const now = new Set(
                              [...document.querySelectorAll("[class]")].flatMap(
                                (e) => [...e.classList],
                              ),
                            );
                            return {
                              missing: [...now].filter((c) => !had.includes(c)),
                              chain,
                              narrow: matchMedia("(width < 40rem)").matches,
                              inner: [innerWidth, innerHeight],
                              since: Math.round(performance.now()),
                              display: getComputedStyle(row).display,
                              wrap: getComputedStyle(row).flexWrap,
                              sheets: [...document.styleSheets].map(
                                (s) =>
                                  `${s.ownerNode?.nodeName} ${s.href ?? ""} rules=${s.cssRules.length} ${(s.ownerNode?.textContent ?? "").slice(0, s.cssRules.length < 50 ? 5000 : 100)}`,
                              ),
                              row: r(row),
                              parent: r(row.parentElement),
                              kids: [...row.children].map((k) => [
                                k.className,
                                getComputedStyle(k).display,
                                r(k),
                              ]),
                              html: row.outerHTML.slice(0, 3000),
                              fonts: document.fonts.status,
                            };
                          },
                          [...collected],
                        ),
                      ),
                      "compileMs",
                      compileMs,
                    );
                  expect(drawn).toEqual({
                    inside: true,
                    besideSentence: true,
                    sideways: false,
                  });

                  if (how === "Dismiss")
                    await stopped
                      .getByRole("button", { name: "Dismiss" })
                      .click();
                  else {
                    // Pressed with nothing in particular focused: the page, after the reply was read.
                    await page.getByText(SAVED).click();
                    await page.keyboard.press("Escape");
                  }
                  await stopped.waitFor({ state: "detached", timeout: 5_000 });
                  // What it saved stays on screen.
                  await page.getByText(SAVED).waitFor();
                  await shoot(page, name("2-dismissed"));

                  /*
                   * The join replays the run's end and says it again before the history is read, so once
                   * that read has answered and the page is still, a notice that was coming has come.
                   */
                  const historyRead = page.waitForResponse((response) =>
                    /\/threads\/[^/]+\/messages$/.test(
                      new URL(response.url()).pathname,
                    ),
                  );
                  await page.reload();
                  await historyRead;
                  await composer(page);
                  await page.getByText(SAVED).waitFor({ timeout: 15_000 });
                  await shoot(page, name("3-reloaded"));
                  expect(await stopped.count()).toBe(0);

                  // The person types to the Bot, and the next turn's notice is said, with Carry on.
                  await type(page, CARRY_ON_TYPED);
                  await stopped.waitFor({ timeout: 15_000 });
                  expect(scene.runs).toBe(2);
                  expect(
                    await stopped
                      .getByRole("button", { name: "Carry on" })
                      .count(),
                  ).toBe(1);
                  await shoot(page, name("4-next-turn"));
                } finally {
                  await page.close();
                }
              }, 120_000);
});
