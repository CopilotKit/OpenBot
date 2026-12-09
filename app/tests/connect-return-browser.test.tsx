import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type {
  Browser,
  BrowserContext,
  BrowserType,
  Page,
} from "playwright-core";
import { compile } from "tailwindcss";
import { still } from "./page-still";
import { test } from "./renderer-crash";

/**
 * Connecting an app from a Bot's card, and coming back to the conversation with the app connected
 * and the Bot carrying on, in OpenBot Desktop's window and in a browser tab, in a real browser.
 *
 * FOUND IN DOGFOODING, 8 DEC (Jerel): in OpenBot Desktop, he asked the General Assistant "Can you
 * access slack", pressed Connect on Slack's card, signed in to Slack in his browser, and the browser
 * said "Slack is connected" and sent him back. Back in the window, the card still said Connect. He
 * had looked at the window while he was still signing in, and the window had asked the directory
 * then, been told not yet, and asked nothing when he really came back: the account sat at the
 * directory unrecorded until he pressed Connect a second time. And when the Bot did carry on, the
 * conversation said "Slack is ready now. Please carry on." as him: "I didn't send this message". So
 * the server is asked to carry the Bot on (carryOnConversation), and nothing is sent as the person.
 *
 * The window is OpenBot Desktop's as the page sees it: Tauri's internals, and the shim the window
 * injects (`desktop/src-tauri/src/outside-links.js`), which hands every way out to the person's
 * browser. Here the browser is the test: what is handed over is listed, and coming back to the
 * window is the window's focus event, which is what the shim and the confirm listen for.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/connect-return-browser.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> each step is saved as connect-return-<step>-<engine>.png.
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

const APP_DIR = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";
const VENDOR = "https://slack.test";
const CONSENT = `${VENDOR}/consent`;
const SHIM = readFileSync(
  join(APP_DIR, "..", "desktop", "src-tauri", "src", "outside-links.js"),
  "utf8",
);
/** What carrying on sent as the person before the server could carry the Bot on itself. */
const CARRY_ON = "Slack is ready now. Please carry on.";

async function bundle(): Promise<string> {
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, "connect-return.fixture.tsx")],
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
    join(APP_DIR, "node_modules", name),
    join(APP_DIR, "..", "node_modules", name),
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
  const tailwind = dirname(
    Bun.resolveSync("tailwindcss/package.json", APP_DIR),
  );
  const entry = join(APP_DIR, "src", "styles.css");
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
let script: string;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  const playwright = await import("playwright-core");
  for (const engine of engines) {
    const type: BrowserType = playwright[engine];
    browsers.set(
      engine,
      await type.launch(engine === "chromium" ? { channel: "chromium" } : {}),
    );
  }
}, 120_000);

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
});

/** Styled for everything now on the page, so a screenshot is the app as it looks. */
async function style(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
  await page.evaluate(() => document.fonts.ready);
  await page.evaluate(() =>
    Promise.race([
      Promise.all(
        document
          .getAnimations()
          .map((motion) => motion.finished.catch(() => undefined)),
      ),
      new Promise((done) => setTimeout(done, 1_500)),
    ]),
  );
}

async function shoot(page: Page, step: string, engine: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await style(page);
  await page.screenshot({
    path: join(shots, `connect-return-${step}-${engine}.png`),
  });
}

/** What the server holds, which outlasts tabs and the trip to the sign-in and back. */
type Server = { finished: boolean; recorded: boolean; confirms: number };

/**
 * Waits for something the page tells the test (a confirm, an address handed over, a message sent),
 * woken by each call the page makes rather than by a clock.
 */
function listener() {
  let wake = () => {};
  let next = new Promise<void>((done) => {
    wake = done;
  });
  return {
    heard() {
      wake();
      next = new Promise<void>((done) => {
        wake = done;
      });
    },
    async until(holds: () => boolean, what: string, ms = 10_000) {
      const end = Date.now() + ms;
      while (!holds()) {
        const left = end - Date.now();
        if (left <= 0) throw new Error(`never heard ${what}`);
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([
          next,
          new Promise<void>((done) => {
            timer = setTimeout(done, left);
          }),
        ]);
        clearTimeout(timer);
      }
    },
  };
}

type Listener = ReturnType<typeof listener>;

/**
 * A browser context playing the server and the directory's sign-in, as OpenBot Desktop's window or
 * as a browser tab. In the window, every address handed to the person's browser is listed in
 * `handed`, and nothing opens.
 */
async function openContext(
  engine: string,
  desktop: boolean,
): Promise<{
  context: BrowserContext;
  page: Page;
  server: Server;
  handed: string[];
  asks: string[];
  carried: unknown[];
  page$: Listener;
}> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const context = await browser.newContext({
    viewport: { width: 1000, height: 760 },
    reducedMotion: "reduce",
  });
  const server: Server = { finished: false, recorded: false, confirms: 0 };
  const handed: string[] = [];
  const asks: string[] = [];
  const carried: unknown[] = [];
  const page$ = listener();
  await context.exposeBinding("__server", () => ({ ...server }));
  await context.exposeBinding("__confirmed", () => {
    server.confirms += 1;
    // The directory holds the account once the person allowed it; a confirm is what records it here.
    if (server.finished) server.recorded = true;
    page$.heard();
    return { ...server };
  });
  await context.exposeBinding("__asked", (_source, text: string) => {
    asks.push(text);
    page$.heard();
  });
  await context.exposeBinding("__handed", (_source, to: string) => {
    handed.push(to);
    page$.heard();
  });
  await context.exposeBinding("__carriedOn", (_source, request: unknown) => {
    carried.push(request);
    page$.heard();
    return { started: true };
  });
  if (desktop)
    await context.addInitScript(
      `window.__TAURI_INTERNALS__ = { invoke: async () => null, transformCallback: () => 0 };
       window.__openbotNavigate = (to) => window.__handed(to);
       ${SHIM}`,
    );
  const figtree = join(packageDir("@fontsource-variable/figtree"), "files");
  await context.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/connect-return.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(figtree, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (path.startsWith("/api/")) return route.fulfill({ status: 404 });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="light" style="color-scheme: light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/connect-return.js"></script></body></html>`,
    });
  });
  // The directory's sign-in: Allow, and it sends the person back to OpenBot.
  await context.route(`${VENDOR}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/allow") {
      server.finished = true;
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><script>location.replace(${JSON.stringify(`${ORIGIN}/connections/composio-slack?status=success&connectedAccountId=ca_1`)})</script>`,
      });
    }
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html><head><title>Slack</title></head><body style="font:16px -apple-system,sans-serif;padding:24px"><h1>Allow Composio to access Slack</h1><a href="${VENDOR}/allow">Allow</a></body></html>`,
    });
  });
  const page = await context.newPage();
  page.on("pageerror", (error) => console.error(error));
  return { context, page, server, handed, asks, carried, page$ };
}

/** The card, once it has read Slack and drawn its button. */
async function card(page: Page) {
  const drawn = page.locator('[data-app-access="composio-slack"]');
  await drawn.getByRole("button").first().waitFor({ timeout: 15_000 });
  // Styled before anything is pressed: unstyled, a dialog's inert layer lies over its own buttons.
  await style(page);
  return drawn;
}

/** The person comes back to the window: what the shim and the confirm listen for. */
async function backToTheWindow(page: Page) {
  await page.evaluate(() => {
    window.dispatchEvent(new Event("blur"));
    window.dispatchEvent(new Event("focus"));
  });
}

/**
 * The card reads Slack as connected and offers nothing to press, and the server was asked once to
 * carry the Bot on, with nothing sent in the person's name (Jerel, 8 Dec: "I didn't send this
 * message, openbot sent that").
 */
async function connectedAndCarriedOn(
  page: Page,
  opened: { asks: string[]; carried: unknown[]; page$: Listener },
) {
  const { asks, carried, page$ } = opened;
  const drawn = page.locator('[data-app-access="composio-slack"]');
  await page
    .locator('[data-app-access="composio-slack"][data-state="ready"]')
    .waitFor({ timeout: 15_000 });
  await drawn.getByText("Slack is ready now.").waitFor({ timeout: 15_000 });
  expect(await drawn.getByRole("button").count()).toBe(0);
  await page$.until(() => carried.length > 0, "the server carry the Bot on");
  expect(carried).toEqual([
    { botId: "assistant", apps: ["Slack"], toolCallIds: ["call-1"] },
  ]);
  await still(page);
  expect(carried).toHaveLength(1);
  expect(asks).toEqual([]);
  expect(await page.getByText(CARRY_ON).count()).toBe(0);
}

describe.skipIf(!asked)("Coming back from connecting an app", () => {
  for (const engine of engines) {
    test(`in OpenBot Desktop, a look at the window mid-sign-in doesn't lose the connection: back from the browser, the card is connected and the Bot carries on, in ${engine}`, async () => {
      const opened = await openContext(engine, true);
      const { context, page, server, handed, page$ } = opened;
      try {
        await page.goto(`${ORIGIN}/`);
        const drawn = await card(page);
        await drawn
          .getByText("You haven't connected your Slack account yet.")
          .waitFor();
        await shoot(page, "desktop-card", engine);

        await drawn.getByRole("button", { name: "Connect Slack" }).click();
        // OpenBot's step before a directory's sign-in, in the window, then the browser.
        const step = page.getByRole("dialog");
        await step.getByText("Connecting Slack").waitFor({ timeout: 15_000 });
        await shoot(page, "desktop-step", engine);
        await step.getByRole("button", { name: "Continue now" }).click();
        await page$.until(() => handed.length > 0, "the sign-in handed over");
        expect(handed).toEqual([CONSENT]);
        await shoot(page, "desktop-waiting", engine);

        // A look at the window while still signing in: the directory has nothing yet.
        await backToTheWindow(page);
        await page$.until(() => server.confirms > 0, "a confirm");
        expect(server.confirms).toBe(1);
        expect(server.recorded).toBe(false);
        await shoot(page, "desktop-mid-sign-in", engine);

        // Allowed in the browser, which hands the person back to the window.
        const signIn = await context.newPage();
        await signIn.goto(CONSENT);
        await signIn.getByRole("link", { name: "Allow" }).click();
        await signIn.waitForURL(`${ORIGIN}/connections/composio-slack**`);
        await signIn.close();
        expect(server.finished).toBe(true);
        await backToTheWindow(page);

        await connectedAndCarriedOn(page, opened);
        expect(server.recorded).toBe(true);
        await shoot(page, "desktop-back", engine);
        // Nothing more was handed to the browser: no second sign-in.
        expect(handed).toEqual([CONSENT]);
      } finally {
        await context.close();
      }
    }, 120_000);

    test(`in a browser tab, the sign-in's tab closes once connected, and the card is connected and the Bot carries on, in ${engine}`, async () => {
      const opened = await openContext(engine, false);
      const { context, page, server } = opened;
      try {
        await page.goto(`${ORIGIN}/`);
        const drawn = await card(page);
        const tab = context.waitForEvent("page");
        await drawn.getByRole("button", { name: "Connect Slack" }).click();
        const signIn = await tab;
        // OpenBot's step as a page in the new tab, then the directory's sign-in there.
        await signIn.waitForURL(CONSENT, { timeout: 30_000 });
        await shoot(page, "web-waiting", engine);
        await signIn.getByRole("link", { name: "Allow" }).click();
        // The app's page records it, and the tab closes: the person is back on the conversation.
        await signIn.waitForEvent("close", { timeout: 30_000 });
        expect(server.recorded).toBe(true);
        expect(new URL(page.url()).pathname).toBe("/");

        await connectedAndCarriedOn(page, opened);
        await shoot(page, "web-back", engine);
      } finally {
        await context.close();
      }
    }, 120_000);
  }
});
