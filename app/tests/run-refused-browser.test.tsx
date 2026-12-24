import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Server } from "bun";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { getGetBotDelegationResponseMock } from "@/lib/api/generated/agents/agents.msw";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import { ORGANIZATION_ACCESS_REMOVED } from "@/components/channels/add-model-key-link";
import {
  BOT_CANNOT_RUN_MESSAGE_NOT_SENT,
  RUN_NOT_STARTED,
} from "@/lib/copilot/stopped-turn";
import { personBody } from "./accounts-api";
import { botGrantsBody } from "./bot-grants-api";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
// A WebKit renderer crash under CI's load runs the test again (renderer-crash.ts).
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";

/**
 * A first message the backend refuses says what happened, in a real browser: never that OpenBot
 * couldn't reach its backend while the backend answered.
 *
 * FOUND ON OPENBOT CLOUD, 2026-12-03 (OpenBot Desktop 1.2.0-rc.5 connected to Cloud 1.2.9). A new
 * conversation with a public Bot the runtime couldn't build (it had no instructions). Each run was
 * answered 404 with the runtime's own body, `{"error":"Agent not found",…}`, while the API still
 * listed the Bot and read it back. CopilotKit's Intelligence agent throws that as `REST run request
 * failed: <the body>`, the status gone, and the conversation said "OpenBot couldn't reach its
 * backend, so your message wasn't sent. Try again, or quit and reopen OpenBot." Three times.
 *
 * The real conversation in the app's frame (run-ended-unheard.fixture.tsx) with the runtime client
 * the app uses, over the Intelligence transport as Cloud runs it, against a real HTTP server on this
 * machine that answers at the API's and the runtime's addresses. The run is answered as Cloud
 * answered it, refused as the run gate refuses, refused with no sentence for the person, or not
 * answered at all (the browser's own fetch failure: "Failed to fetch" in Chromium, "Load failed" in
 * WebKit).
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/run-refused-browser.test.tsx
 *
 * Chromium by default. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With OPENBOT_APP_SHOTS=<dir>
 * each is saved as run-refused-<case>-<engine>-<width>.png.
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
const BOT_PATH = `${ORGANIZATION}/bots/${BOT_ID}`;
const ASKED = "Summarise last week's customer meetings for Nicky.";

const UNREACHABLE =
  "OpenBot couldn't reach its backend, so your message wasn't sent. Try again, or quit and reopen OpenBot.";
const MODEL_NOT_ALLOWED =
  "This Bot uses openai/gpt-6.1-terra, which isn't an allowed model. Ask an admin to allow it.";

const BOT = {
  ...getGetBotResponseMock().bot,
  id: BOT_ID,
  name: "General Assistant",
  mine: false,
  canManage: false,
  systemOwned: false,
  visibility: "public" as const,
};
const DELEGATION = { ...getGetBotDelegationResponseMock(), botId: BOT_ID };

type Refusal =
  | "not-built"
  | "gate"
  | "no-sentence"
  | "no-answer"
  | "access-removed";

/** How each case's run is answered, and what the person reads under their message. */
const CASES: { refusal: Refusal; why: string; said: string }[] = [
  /*
   * FOUND ON STAGING, 14 DEC 2026 (the key loop): with the organization's OpenBot key deleted on the
   * CopilotKit dashboard, the FIRST message read RUN_NOT_STARTED, because the runtime answered it
   * `{"error":"Failed to initialize thread"}` (401), and only a resend a minute later read this
   * sentence with Sign in again. The server now answers that first run as its gate answers every
   * later one (backend organizations/organization-unavailable.ts `organizationUnavailableAfterFailure`).
   */
  {
    refusal: "access-removed",
    why: "the organization's access was removed, on the first message after it",
    said: ORGANIZATION_ACCESS_REMOVED,
  },
  {
    refusal: "not-built",
    why: "the backend has no Bot to run for the setup it has",
    said: BOT_CANNOT_RUN_MESSAGE_NOT_SENT,
  },
  {
    refusal: "gate",
    why: "the run gate refuses it with its own sentence (403)",
    said: MODEL_NOT_ALLOWED,
  },
  {
    refusal: "no-sentence",
    why: "the backend refuses it with no sentence for the person (403)",
    said: RUN_NOT_STARTED,
  },
  {
    refusal: "no-answer",
    why: "nothing answers",
    said: UNREACHABLE,
  },
];

let refusal: Refusal = "not-built";
let runs = 0;

const json = (body: unknown, status = 200, type = "application/json") =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": type, "cache-control": "private, no-store" },
  });

/** The run, answered as each case has it. */
function run(): Response {
  runs += 1;
  if (refusal === "not-built")
    // Word for word what Cloud's runtime answered each of the three runs (req_3cf242ca…).
    return json(
      {
        error: "Agent not found",
        message: `Agent '${BOT_ID}' does not exist`,
      },
      404,
    );
  if (refusal === "access-removed")
    // Word for word what the server answers the first run after the key was turned down (its test,
    // organization-key-refused-first-run, through the real runtime), ids aside.
    return json(
      {
        type: "https://open.bot/errors/organization-unavailable",
        title: "This organization can't run Bots right now.",
        status: 403,
        detail: ORGANIZATION_ACCESS_REMOVED,
        code: "ORGANIZATION_UNAVAILABLE",
        category: "permission",
        retryable: false,
        requestId: "req_98677b10-05ec-4604-adeb-c58a34e28189",
        traceId: "96ecf68197b3dd24f29b9ec4a011135b",
        error: ORGANIZATION_ACCESS_REMOVED,
      },
      403,
      "application/problem+json",
    );
  if (refusal === "gate")
    return json(
      {
        type: "https://open.bot/errors/model-not-allowed",
        title: "That model isn't allowed.",
        status: 403,
        detail: MODEL_NOT_ALLOWED,
        code: "MODEL_NOT_ALLOWED",
        category: "permission",
        retryable: false,
        requestId: "req_6f1c2a9e-0b7d-4e57-9a43-1d2f3c4b5a69",
        traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
        error: MODEL_NOT_ALLOWED,
      },
      403,
      "application/problem+json",
    );
  return json({ error: "Forbidden" }, 403);
}

/** What the server answers at the API's and the runtime's addresses. */
async function answer(request: Request): Promise<Response | undefined> {
  const path = new URL(request.url).pathname;
  if (path === "/api/copilotkit/info")
    return json({
      version: "fixture",
      agents: { [BOT_ID]: { description: "Fixture", capabilities: {} } },
      mode: "intelligence",
      intelligence: { wsUrl: "ws://127.0.0.1/client" },
      telemetryDisabled: true,
    });
  // A conversation no Bot has run in yet has nothing to join.
  if (path.endsWith("/connect")) return new Response(null, { status: 204 });
  if (path.endsWith("/run")) return run();
  if (path.startsWith(`${ORGANIZATION}/people/me/approval-modes/`))
    return json({ asksEveryStep: false });
  if (path === `${BOT_PATH}/delegation`) return json(DELEGATION);
  // The Bot is still the person's: the API lists it and reads it back.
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
        id: "travis",
        name: "Travis Murdock",
        email: "travis@northwind.example",
        role: "member",
      }),
      openbotVersion: "v1.2.9",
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
  // As Cloud answered Travis's: nothing to join in a conversation no Bot has run in yet.
  if (path === `${ORGANIZATION}/conversations/${CONVERSATION}/join-tokens`)
    return json(
      {
        type: "https://open.bot/errors/conflict",
        title: "Conflict.",
        status: 409,
        detail: "No Bot has run in this conversation yet.",
        code: "CONFLICT",
      },
      409,
      "application/problem+json",
    );
  if (/\/threads\/[^/]+\/messages$/.test(path)) return json({ messages: [] });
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
      const theme =
        new URL(request.url).searchParams.get("theme") === "dark"
          ? "dark"
          : "light";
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

/** The notice under the message: its sentence, and whether it sits inside the window. */
function noticeDrawn(page: Page) {
  return page.evaluate(() => {
    const row = document.querySelector('[data-testid="transcript-stopped"]');
    const box = row?.getBoundingClientRect();
    return {
      said: row?.querySelector('[role="alert"]')?.textContent ?? null,
      inside: !!box && box.left >= -0.5 && box.right <= innerWidth + 0.5,
      sideways: document.documentElement.scrollWidth > innerWidth,
    };
  });
}

/**
 * At a phone's width too for the sentence Cloud's refusal reads as, the longest one, and for the
 * refusal with a way on beside it (Sign in again), which drops to a line of its own there.
 */
function windowsFor(kind: Refusal) {
  return kind === "not-built" || kind === "access-removed"
    ? [
        { width: 1280, height: 800 },
        { width: 390, height: 844 },
      ]
    : [{ width: 1280, height: 800 }];
}

/** Light and dark for the refusal with a button beside it; light for the rest, as before. */
function themesFor(kind: Refusal): ("light" | "dark")[] {
  return kind === "access-removed" ? ["light", "dark"] : ["light"];
}

describe.skipIf(!asked)("a first message the backend refuses", () => {
  for (const engine of engines)
    for (const { refusal: kind, why, said } of CASES)
      for (const window of windowsFor(kind))
        for (const theme of themesFor(kind))
          test(`says what happened when ${why}, in ${engine}, ${window.width}px, ${theme}`, async () => {
            refusal = kind;
            runs = 0;
            const browser = browsers.get(engine);
            if (!browser) throw new Error(`no ${engine}`);
            const page = await browser.newPage({
              viewport: window,
              colorScheme: theme,
              reducedMotion: "reduce",
            });
            page.on("pageerror", (error) => console.error(error));
            // Nothing answers: the browser's own fetch fails, in each engine's words.
            if (kind === "no-answer")
              await page.route("**/api/copilotkit/agent/*/run", (route) =>
                route.abort("failed"),
              );
            try {
              await page.goto(
                `${origin}/channel/${CONVERSATION}?quietMs=400&theme=${theme}`,
              );
              const box = page.getByRole("textbox", { name: "Message" });
              await box.waitFor({ timeout: 15_000 });
              await style(page);
              await box.click();
              await page.keyboard.type(ASKED);
              await page.getByRole("button", { name: "Send message" }).click();

              const stopped = page.getByTestId("transcript-stopped");
              await stopped.waitFor({ timeout: 15_000 });
              // Said once the server has answered whether the Bot is still the person's.
              await page
                .waitForFunction(
                  (sentence) =>
                    document.querySelector(
                      '[data-testid="transcript-stopped"] [role="alert"]',
                    )?.textContent === sentence,
                  said,
                  { timeout: 15_000 },
                )
                // Not said: what was is compared below, and the screen is kept to look at.
                .catch(() => undefined);
              await style(page);
              await still(page);
              if (shots) {
                mkdirSync(shots, { recursive: true });
                await page.screenshot({
                  path: join(
                    shots,
                    `run-refused-${kind}-${engine}-${window.width}-${theme}.png`,
                  ),
                });
              }
              expect(await noticeDrawn(page)).toEqual({
                said,
                inside: true,
                sideways: false,
              });
              // The one way back, beside the sentence, on the first message: signing in again, back
              // to this conversation.
              const signInAgain = stopped.getByRole("link", {
                name: "Sign in again",
              });
              const back = `returnTo=${encodeURIComponent(`/channel/${CONVERSATION}`)}`;
              if (kind === "access-removed") {
                await expectSettled(() => signInAgain.isVisible()).toBe(true);
                await expectSettled(
                  async () =>
                    (await signInAgain.getAttribute("href"))?.includes(back) ??
                    false,
                ).toBe(true);
              } else await expectSettled(() => signInAgain.count()).toBe(0);
              if (kind !== "no-answer") {
                expect(runs).toBe(1);
                await expectSettled(() =>
                  page.getByText(/couldn't reach|quit and reopen/).count(),
                ).toBe(0);
              }
              // Nothing of the raw body reaches the person.
              await expectSettled(() =>
                page
                  .getByText(
                    /REST run request failed|Agent not found|\{"error"/,
                  )
                  .count(),
              ).toBe(0);
            } finally {
              await page.close();
            }
          }, 120_000);
});
