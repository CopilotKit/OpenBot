import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page, Route } from "playwright-core";
import { compile } from "tailwindcss";
import { answerBotsList } from "./bots-api";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { desktopPageScripts } from "../../desktop/src/windowPageScripts";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { TAURI_OPENER_INIT_SCRIPT } from "../../desktop/src/tauriOpenerScript";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";

/**
 * On a Mac, Control-clicking a conversation in the list opens its menu and nothing else.
 *
 * Craig, OpenBot Desktop 1.2.16 on a Mac, 11 Dec 2026: Control-clicking a conversation (the Mac's
 * right-click) showed its menu with Delete, and also opened Chrome at the Desktop relay's address,
 * http://127.0.0.1:53429/channel/channel_<id>, which said "This relay is for the OpenBot window."
 * He couldn't delete the conversation.
 *
 * The platform's rule (Apple, "Right-click on Mac", 11 Dec 2026): Control-click is the secondary
 * click, which opens the shortcut menu; Command-click opens a link in a new tab (Safari). Chrome and
 * Safari send no click for a Control-click; WKWebView, OpenBot Desktop's Mac window, does, and
 * Tauri's opener script took that click for "open in a new tab", the Windows rule.
 *
 * Here the rows are the app's own (`Channel`), on a page started as the app starts, with the
 * platform a Mac's. The Control-click is sent as WKWebView sends it: the menu, then a click with
 * Control held. In every surface the menu opens, the page stays where it was, no tab opens and
 * nothing goes to the system browser:
 *
 * - the web app;
 * - OpenBot Desktop, with the scripts its window runs in OpenBot's page (desktop/src/windowPageScripts.ts);
 * - OpenBot Desktop releases up to 1.2.18, which run Tauri's opener script on every page and meet
 *   the app this test draws (OpenBot Cloud is served to them as it is).
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/conversation-row-secondary-click-browser.test.ts
 *
 * Chromium by default; OPENBOT_APP_ENGINES=chromium,webkit adds WebKit (Safari's, and OpenBot
 * Desktop's Mac window's). With OPENBOT_APP_SHOTS=<dir> the open menu is saved as
 * conversation-row-menu-<surface>-<engine>.png.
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
const ORIGIN = "http://127.0.0.1:53429";
const ORGANIZATION = "/api/v2/organizations/default";
const ROW = "/channel/channel_q4";

const SURFACES = {
  "web app": [] as string[],
  "OpenBot Desktop": desktopPageScripts({ connected: true }),
  "OpenBot Desktop 1.2.18": [TAURI_OPENER_INIT_SCRIPT],
};
type Surface = keyof typeof SURFACES;

/** The vendored marks as data URIs, as Vite's `import.meta.glob` hands them to `@/lib/marks`. */
function marksModule(): string {
  const dir = join(APP, "..", "shared", "marks");
  const marks = Object.fromEntries(
    readdirSync(dir)
      .filter((file) => file.endsWith(".svg"))
      .map((file) => [
        file.replace(".svg", ""),
        `data:image/svg+xml;base64,${readFileSync(join(dir, file)).toString("base64")}`,
      ]),
  );
  return `const marks = ${JSON.stringify(marks)}; export const markFor = (id) => (id && marks[id]) || null;`;
}

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [
      join(import.meta.dir, "conversation-row-secondary-click.fixture.tsx"),
    ],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    plugins: [
      {
        name: "marks",
        setup(build) {
          build.onResolve({ filter: /^@\/lib\/marks$/ }, () => ({
            path: "marks",
            namespace: "marks",
          }));
          build.onLoad({ filter: /.*/, namespace: "marks" }, () => ({
            contents: marksModule(),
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
let script = "";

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

async function answer(route: Route) {
  const request = route.request();
  const path = new URL(request.url()).pathname;
  const bots = answerBotsList(
    request.url(),
    { method: request.method(), body: request.postData() ?? undefined },
    { visible: [{ id: "inbox", name: "Inbox", avatarSeed: "inbox" }] },
  );
  if (bots) return route.fulfill({ json: await bots.json() });
  if (path === `${ORGANIZATION}/deployment`)
    return route.fulfill({ json: { edition: "team" } });
  return route.fulfill({
    status: 404,
    contentType: "application/problem+json",
    json: { type: "about:blank", title: "Not found", status: 404 },
  });
}

/** Give the page the app's stylesheet for every class drawn now, and wait for it to settle. */
async function styled(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
  await page.evaluate(() => document.fonts.ready);
  await still(page);
}

/** A Control-click on a row, as WKWebView sends it on a Mac: the menu, then a click. */
function controlClick(page: Page, href: string): Promise<boolean> {
  return page.evaluate((href) => {
    const row = document.querySelector(`a[href="${href}"]`);
    if (!row) throw new Error(`no row for ${href}`);
    const box = row.getBoundingClientRect();
    const at = {
      bubbles: true,
      cancelable: true,
      composed: true,
      view: window,
      clientX: box.left + box.width / 2,
      clientY: box.top + box.height / 2,
      ctrlKey: true,
      button: 0,
    };
    row.dispatchEvent(
      new PointerEvent("pointerdown", {
        ...at,
        buttons: 1,
        pointerType: "mouse",
      }),
    );
    row.dispatchEvent(new MouseEvent("mousedown", { ...at, buttons: 1 }));
    row.dispatchEvent(new MouseEvent("contextmenu", { ...at, buttons: 1 }));
    row.dispatchEvent(
      new PointerEvent("pointerup", { ...at, pointerType: "mouse" }),
    );
    row.dispatchEvent(new MouseEvent("mouseup", at));
    const click = new MouseEvent("click", at);
    row.dispatchEvent(click);
    return click.defaultPrevented;
  }, href);
}

describe.skipIf(!asked)("a Mac's Control-click on a conversation", () => {
  for (const engine of engines)
    for (const surface of Object.keys(SURFACES) as Surface[])
      test(`opens its menu and nothing else, in ${surface}, ${engine}`, async () => {
        const browser = browsers.get(engine);
        if (!browser) throw new Error(`no ${engine}`);
        const context = await browser.newContext({
          viewport: { width: 1280, height: 800 },
          reducedMotion: "reduce",
        });
        // A Mac, whatever this machine is.
        await context.addInitScript(() => {
          Object.defineProperty(Navigator.prototype, "platform", {
            get: () => "MacIntel",
            configurable: true,
          });
        });
        await context.addInitScript(() => {
          const sent: string[] = [];
          const page = window as unknown as {
            systemBrowser: string[];
            __TAURI_INTERNALS__?: unknown;
          };
          page.systemBrowser = sent;
          // Only where the window runs scripts that use it; the web app has none.
          page.__TAURI_INTERNALS__ = {
            transformCallback: () => 0,
            unregisterCallback: () => {},
            invoke: async (command: string, args?: { url?: unknown }) => {
              if (command === "plugin:opener|open_url")
                sent.push(String(args?.url));
              return null;
            },
          };
        });
        for (const desktop of SURFACES[surface])
          await context.addInitScript(desktop);
        const page = await context.newPage();
        // Any tab opened after this one: a row that left for another tab.
        const tabs: string[] = [];
        context.on("page", (opened) => tabs.push(opened.url()));
        page.on("pageerror", (error) => console.error(error));
        const inter = join(packageDir("@fontsource-variable/inter"), "files");
        await page.route(`${ORIGIN}/**`, (route) => {
          const path = new URL(route.request().url()).pathname;
          if (path === "/rows.js")
            return route.fulfill({
              contentType: "text/javascript",
              body: script,
            });
          const font = join(inter, path.split("/").pop() ?? "");
          if (path.startsWith("/files/") && existsSync(font))
            return route.fulfill({ path: font });
          if (path.startsWith("/api/")) return answer(route);
          return route.fulfill({
            contentType: "text/html",
            body: `<!doctype html><html lang="en" class="light" style="color-scheme: light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/rows.js"></script></body></html>`,
          });
        });
        try {
          await page.goto(`${ORIGIN}/`);
          const row = page.locator(`a[href="${ROW}"]`);
          await row.waitFor({ timeout: 15_000 });
          await styled(page);
          // Every navigation of the page from here on: none should happen.
          const navigations: string[] = [];
          page.on("framenavigated", (frame) => {
            if (frame === page.mainFrame()) navigations.push(frame.url());
          });

          const cancelled = await controlClick(page, ROW);
          const menu = page.getByRole("menu");
          await menu.waitFor();
          await expectSettled(() =>
            menu.getByRole("menuitem").count(),
          ).toBeGreaterThan(1);
          await styled(page);
          if (shots) {
            mkdirSync(shots, { recursive: true });
            await page.screenshot({
              path: join(
                shots,
                `conversation-row-menu-${surface.replace(/[ .]/g, "-")}-${engine}.png`,
              ),
            });
          }

          // The click that came with it was nobody's to follow.
          expect(cancelled).toBe(true);
          expect(new URL(page.url()).pathname).toBe("/");
          await expectSettled(() =>
            page.locator('[data-part="opened"]').count(),
          ).toBe(0);
          expect(navigations).toEqual([]);
          expect(tabs).toEqual([]);
          expect(
            await page.evaluate(
              () =>
                (window as unknown as { systemBrowser: string[] })
                  .systemBrowser,
            ),
          ).toEqual([]);
          await expectSettled(() => menu.isVisible()).toBe(true);

          // A plain click on the other row still opens it, in place.
          await page.keyboard.press("Escape");
          await menu.waitFor({ state: "hidden" });
          await page.locator('a[href="/channel/channel_offsite"]').click();
          await page.waitForURL(`${ORIGIN}/channel/channel_offsite`);
          expect(tabs).toEqual([]);
        } finally {
          await context.close();
        }
      }, 60_000);
});
