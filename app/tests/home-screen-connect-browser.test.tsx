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
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { GUSTO_REFUSAL } from "./home-screen-connect-refusal";
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";

/**
 * Connecting an app from a Bot's card in OpenBot opened from an iPhone's Home Screen, in a real
 * browser at a phone's width.
 *
 * FOUND IN DOGFOODING: from the Home Screen, a card's Connect opened a blank page over the app, and
 * the sign-in showed only after pressing Open in Safari, where it finished in Safari and the web app
 * never learned it was done. Connect on Gusto, which this OpenBot can't connect, left that blank page
 * over the card's refusal, and Open in Safari only went back to the app. The press claimed a tab,
 * which a Home Screen web app doesn't have.
 *
 * Now the press claims none there: OpenBot's step before a directory app's sign-in is a dialog, this
 * window goes to the sign-in, and the vendor brings the person back to the app's page in the same
 * window, which goes back to the conversation once the account is connected. A refusal is said on
 * the card, with nothing opened. In a browser tab the press still opens the sign-in in a tab of its
 * own.
 *
 * The Home Screen is what Safari tells a page there: `navigator.standalone` and the standalone
 * display mode, an iPhone's user agent, a phone's screen and touch. `window.open` is the browser's
 * own, so a tab claimed shows up as a page of its own.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/home-screen-connect-browser.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> each step is saved as home-screen-<step>-<engine>.png.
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
const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1";

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "home-screen-connect.fixture.tsx")],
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
}, BROWSER_TEARDOWN_MS);

/** Styled for everything now on the page, so a screenshot is the app as it looks. */
async function style(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
  await page.evaluate(() => document.fonts.ready);
  // The transcript fades in once it is styled: wait for it, but not for a shimmer that never ends.
  await page.evaluate(() => {
    // Every motion to its end at once, as Playwright's `animations: "disabled"` does: one that
    // ends is finished, an endless one (a spinner, a scroll-driven fade) cancelled to its start.
    for (const motion of document.getAnimations()) {
      if (Number.isFinite(Number(motion.effect?.getComputedTiming().endTime)))
        motion.finish();
      else motion.cancel();
    }
  });
}

async function shoot(page: Page, step: string, engine: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await style(page);
  await page.screenshot({
    path: join(shots, `home-screen-${step}-${engine}.png`),
  });
}

/** What the server holds, which outlasts the trip to the sign-in and back. */
type Server = { on: boolean; allowed: boolean };

/**
 * A browser context playing the server and the vendor, opened from the Home Screen or in a browser
 * tab. Every page it opens is listed in `opened`: a tab claimed for a sign-in is one.
 */
async function openContext(
  engine: string,
  homeScreen: boolean,
): Promise<{
  context: BrowserContext;
  page: Page;
  server: Server;
  opened: string[];
}> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const context = await browser.newContext(
    homeScreen
      ? {
          viewport: { width: 390, height: 844 },
          userAgent: IPHONE,
          isMobile: true,
          hasTouch: true,
          deviceScaleFactor: 2,
          reducedMotion: "reduce",
        }
      : { viewport: { width: 1000, height: 760 }, reducedMotion: "reduce" },
  );
  if (homeScreen)
    await context.addInitScript(() => {
      // What Safari tells a page opened from the Home Screen.
      Object.defineProperty(Navigator.prototype, "standalone", {
        configurable: true,
        get: () => true,
      });
      const matchMedia = window.matchMedia.bind(window);
      window.matchMedia = (query: string) =>
        /display-mode:\s*standalone/.test(query)
          ? matchMedia("all")
          : matchMedia(query);
    });
  const server: Server = { on: false, allowed: false };
  await context.exposeBinding("__server", () => ({ ...server }));
  await context.exposeBinding("__turnedOn", () => {
    server.on = true;
  });
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await context.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/home-screen.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (path.startsWith("/api/")) return route.fulfill({ status: 404 });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="light" style="color-scheme: light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/home-screen.js"></script></body></html>`,
    });
  });
  // The vendor's sign-in: Allow, and the vendor sends the person back to OpenBot.
  await context.route(`${VENDOR}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/allow") {
      server.allowed = true;
      // Sent on, as the vendor's redirect does (a route can't answer a navigation with one in WebKit).
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><script>location.replace(${JSON.stringify(`${ORIGIN}/connections/composio-slack?status=success&connectedAccountId=ca_1`)})</script>`,
      });
    }
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>Slack</title></head><body style="font:16px -apple-system,sans-serif;padding:24px"><h1>Allow Composio to access Slack</h1><a href="${VENDOR}/allow" style="display:block;padding:14px;background:#4a154b;color:#fff;text-align:center;border-radius:8px;text-decoration:none">Allow</a></body></html>`,
    });
  });
  const opened: string[] = [];
  const page = await context.newPage();
  page.on("pageerror", (error) => console.error(error));
  context.on("page", (other) => {
    if (other !== page) opened.push(other.url() || "about:blank");
  });
  return { context, page, server, opened };
}

/** The card, once it has read the app and drawn its button. */
async function card(page: Page) {
  const drawn = page.locator("[data-app-access]");
  await drawn.getByRole("button").first().waitFor({ timeout: 15_000 });
  // Styled before anything is pressed: unstyled, a dialog's inert layer lies over its own buttons.
  await style(page);
  return drawn;
}

describe.skipIf(!asked)("Connect from the Home Screen", () => {
  for (const engine of engines) {
    test(`a card's Connect goes to the sign-in in this window and comes back to the conversation, connected, in ${engine}`, async () => {
      const { context, page, opened } = await openContext(engine, true);
      try {
        await page.goto(`${ORIGIN}/?app=slack`);
        const drawn = await card(page);
        await shoot(page, "slack-card", engine);
        await drawn.getByRole("button", { name: "Connect Slack" }).click();

        // OpenBot's step before a directory app's sign-in, here, as a dialog.
        const step = page.getByRole("dialog");
        await step.getByText("Connecting Slack").waitFor({ timeout: 15_000 });
        await shoot(page, "slack-step", engine);
        expect(opened).toEqual([]);

        // Once its countdown ends, this window goes to the sign-in: nothing opened beside it.
        await page.waitForURL(`${VENDOR}/consent`, { timeout: 15_000 });
        await shoot(page, "slack-sign-in", engine);
        expect(opened).toEqual([]);

        // Allowed, the vendor sends the person back, and the app's page goes back to the conversation.
        await page.getByRole("link", { name: "Allow" }).click();
        await page.waitForURL(`${ORIGIN}/?app=slack`, { timeout: 30_000 });
        // The card, drawn again, reads Slack as connected and offers nothing more to press.
        await page
          .locator('[data-app-access][data-state="ready"]')
          .waitFor({ timeout: 15_000 });
        await shoot(page, "slack-back", engine);
        await expectSettled(() =>
          page.locator("[data-app-access]").getByRole("button").count(),
        ).toBe(0);
        expect(opened).toEqual([]);
      } finally {
        await context.close();
      }
    }, 90_000);

    test(`a refused Connect opens nothing and the card says why, in ${engine}`, async () => {
      const { context, page, opened } = await openContext(engine, true);
      try {
        await page.goto(`${ORIGIN}/?app=gusto`);
        const drawn = await card(page);
        await drawn.getByRole("button", { name: "Connect Gusto" }).click();
        await drawn.getByText(GUSTO_REFUSAL).waitFor({ timeout: 15_000 });
        await shoot(page, "gusto-refused", engine);
        // No blank page over the card: the refusal is the first thing the person sees.
        expect(opened).toEqual([]);
        expect(new URL(page.url()).pathname).toBe("/");
      } finally {
        await context.close();
      }
    }, 90_000);

    test(`in a browser tab, Connect still opens the sign-in in a tab of its own, in ${engine}`, async () => {
      const { context, page, opened } = await openContext(engine, false);
      try {
        await page.goto(`${ORIGIN}/?app=slack`);
        const drawn = await card(page);
        const tab = context.waitForEvent("page");
        await drawn.getByRole("button", { name: "Connect Slack" }).click();
        const signIn = await tab;
        // The tab shows OpenBot's step as a page, then goes on to the sign-in.
        await signIn.waitForURL(`${ORIGIN}/connecting#*`, { timeout: 15_000 });
        expect(opened).toHaveLength(1);
        expect(new URL(page.url()).pathname).toBe("/");
      } finally {
        await context.close();
      }
    }, 90_000);
  }
});
