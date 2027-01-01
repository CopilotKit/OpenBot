import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Locator, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { launchBrowserEngines, selectedEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";

/**
 * Admin, Enterprise history, in a real browser, light and dark, at a desktop app's width and a
 * phone's, beside Managed updates (the neighbouring Admin page) drawn the same way: the list of
 * sources, a connected source with its last sync, a failed one, a running one, Disconnect's
 * confirmation, and the connect form, which sends nothing when its fields are filled the way a
 * browser's autofill fills them, only when Connect is pressed.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/admin-history-sync-layout.test.tsx
 *
 * Chromium by default; OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With OPENBOT_APP_SHOTS=<dir>
 * each page is saved as history-sync-<page>-<engine>-<theme>-<width>.png.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const engines = [...selectedEngines(process.env.OPENBOT_APP_ENGINES)];

const APP = join(import.meta.dir, "..");
const MARKS = join(APP, "..", "shared", "marks");
const ORIGIN = "http://openbot.test";
/** The moment the page is drawn at, on its own clock (browser-clock-pinned.test.ts says why). */
const DRAWN_AT = "2026-12-10T12:00:00Z";
const WIDTHS = [1000, 390];

/** The fixture bundled for the browser, with the vendored marks as data URIs, as Vite inlines them. */
async function bundle(): Promise<string> {
  const marks = Object.fromEntries(
    readdirSync(MARKS)
      .filter((file) => file.endsWith(".svg"))
      .map((file) => [
        file.replace(".svg", ""),
        `data:image/svg+xml;base64,${readFileSync(join(MARKS, file)).toString("base64")}`,
      ]),
  );
  const built = await browserBuild({
    entrypoints: [
      join(import.meta.dir, "admin-history-sync-layout.fixture.tsx"),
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
            contents: `const marks = ${JSON.stringify(marks)}; export const markFor = (id) => (id && marks[id]) || null;`,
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

const browsers: [string, Browser][] = [];
let script: string;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  const playwright = await import("playwright-core");
  await launchBrowserEngines(
    playwright,
    process.env.OPENBOT_APP_ENGINES,
    browsers,
  );
}, 120_000);

afterAll(async () => {
  for (const [, browser] of browsers) await browser.close();
}, BROWSER_TEARDOWN_MS);

async function style(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
  await page.evaluate(() => document.fonts.ready);
  // The stylesheet arrives after the page is drawn, so a row's `transition-colors` would otherwise
  // be caught on its way from the browser's own link blue to the row's colours. An animation the
  // page replaces is cancelled, and WebKit rejects its `finished` (AbortError): that one is done too.
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .map((running) => running.finished.catch(() => undefined)),
    ),
  );
}

async function openIn(
  engine: string,
  width: number,
  theme: "light" | "dark",
  at: string,
): Promise<Page> {
  const browser = browsers.find(([name]) => name === engine)?.[1];
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: { width, height: 900 },
    colorScheme: theme,
    reducedMotion: "reduce",
    timezoneId: "UTC",
  });
  // The fixture's times are made off the page's clock, so the page's Date says one stated moment
  // (a weekday's midday), never the real one; its timers run as usual.
  await page.clock.setFixedTime(DRAWN_AT);
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/history-sync.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (path.startsWith("/api/")) return route.fulfill({ status: 404 });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="light" style="color-scheme: light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/history-sync.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}${at}?theme=${theme}`);
  return page;
}

/** The page, whole; or, with a dialog open, the window as a person sees it (`fullPage: false`). */
async function shoot(page: Page, name: string, fullPage = true) {
  await style(page);
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({
    path: join(shots, `history-sync-${name}.png`),
    fullPage,
  });
}

/** What the page has asked the fixture's server to change so far. */
function written(page: Page) {
  return page.evaluate(() => [
    ...(window as unknown as { historySyncWrites: string[] }).historySyncWrites,
  ]);
}

/** Whether everything in `box` sits inside it, and nothing on the page scrolls sideways. */
function fits(box: Locator) {
  return box.evaluate((element) => {
    const outer = element.getBoundingClientRect();
    const inside = [
      ...element.querySelectorAll("p, span, button, a, input, img"),
    ].every((child) => {
      const inner = child.getBoundingClientRect();
      return (
        inner.width === 0 ||
        (inner.left >= outer.left - 0.5 && inner.right <= outer.right + 0.5)
      );
    });
    return {
      inside,
      sideways: document.documentElement.scrollWidth > innerWidth,
    };
  });
}

describe.skipIf(!asked)("enterprise history in a browser", () => {
  for (const engine of engines)
    for (const width of WIDTHS)
      for (const theme of ["light", "dark"] as const) {
        const name = `${engine}-${theme}-${width}`;
        const open = (at: string) => openIn(engine, width, theme, at);

        test(`the list of sources, with marks, in ${name}`, async () => {
          const page = await open("/list");
          try {
            await page
              .getByText(/^Synced \d+\sminutes\sago$/)
              .waitFor({ timeout: 15_000 });
            await expectSettled(() =>
              page.getByText("Not connected").count(),
            ).toBe(1);
            // Each source beside its own mark: Claude's, and OpenAI's for ChatGPT.
            await expectSettled(() =>
              page.locator('img[data-mark="Claude Enterprise"]').count(),
            ).toBe(1);
            await expectSettled(() =>
              page.locator('img[data-mark="ChatGPT Enterprise"]').count(),
            ).toBe(1);
            await shoot(page, `list-${name}`);
            expect(await fits(page.locator("main, body").first())).toEqual({
              inside: true,
              sideways: false,
            });
          } finally {
            await page.close();
          }
        }, 90_000);

        test(`a connected source with its last sync, in ${name}`, async () => {
          const page = await open("/claude");
          try {
            await page
              .getByText(
                "1,284 new conversations and 57 updated ones, for 41 people.",
              )
              .waitFor({ timeout: 15_000 });
            await expectSettled(() => page.getByText("…RxIA").count()).toBe(1);
            // Regression: "Last sync" was the row's title and again the heading of its counts below.
            // The row says when; the counts' heading says what it brought.
            await expectSettled(() =>
              page.getByText("Last sync", { exact: true }).count(),
            ).toBe(1);
            await expectSettled(() =>
              page
                .getByRole("heading", { name: "Brought in by the last sync" })
                .count(),
            ).toBe(1);
            await shoot(page, `claude-${name}`);
            expect(await fits(page.locator("body"))).toEqual({
              inside: true,
              sideways: false,
            });
          } finally {
            await page.close();
          }
        }, 90_000);

        test(`a failed sync says why, in ${name}`, async () => {
          const page = await open("/claude-failed");
          try {
            await page
              .getByText(
                "The Claude key was revoked in the vault. Connect again with a new key to keep syncing.",
              )
              .waitFor({ timeout: 15_000 });
            await shoot(page, `claude-failed-${name}`);
          } finally {
            await page.close();
          }
        }, 90_000);

        test(`a running sync says so on the switch, in ${name}`, async () => {
          const page = await open("/claude-running");
          try {
            await page
              .getByText(
                "Syncing now. The next sync starts an hour after this one ends.",
              )
              .waitFor({ timeout: 15_000 });
            await shoot(page, `claude-running-${name}`);
          } finally {
            await page.close();
          }
        }, 90_000);

        test(`Disconnect asks first, in ${name}`, async () => {
          const page = await open("/claude");
          try {
            await page.getByText("…RxIA").waitFor({ timeout: 15_000 });
            await page.getByRole("button", { name: "Disconnect" }).click();
            const asked = page.getByRole("dialog");
            await asked
              .getByText("Disconnect Claude Enterprise?")
              .waitFor({ timeout: 15_000 });
            expect(await written(page)).toEqual([]);
            await shoot(page, `claude-disconnect-${name}`, false);
            await asked.getByRole("button", { name: "Keep syncing" }).click();
            await asked.waitFor({ state: "hidden", timeout: 15_000 });
            expect(await written(page)).toEqual([]);
          } finally {
            await page.close();
          }
        }, 90_000);

        test(`connecting ChatGPT Enterprise asks for the key and the workspace ID, in ${name}`, async () => {
          const page = await open("/chatgpt");
          try {
            await page.getByLabel("Workspace ID").waitFor({ timeout: 15_000 });
            await expectSettled(() =>
              page.getByLabel("Compliance API key").getAttribute("type"),
            ).toBe("password");
            await shoot(page, `chatgpt-connect-${name}`);
            expect(await fits(page.locator("body"))).toEqual({
              inside: true,
              sideways: false,
            });

            // Filled the way a browser's autofill fills (the value set, then input and change):
            // nothing goes until the button is pressed.
            await page
              .getByLabel("Compliance API key")
              .fill("sk-proj-saved-password-not-a-key");
            await page
              .getByLabel("Workspace ID")
              .fill("9f1c2e3a-0b1d-4c2e-8a3f-1122334455aa");
            await page.waitForTimeout(500);
            expect(await written(page)).toEqual([]);
            await page.getByRole("button", { name: "Connect" }).click();
            await page.waitForFunction(
              () =>
                (window as unknown as { historySyncWrites: string[] })
                  .historySyncWrites.length > 0,
            );
            expect(await written(page)).toEqual([
              "PUT /api/v2/organizations/default/import-syncs/chatgpt-enterprise",
            ]);
          } finally {
            await page.close();
          }
        }, 90_000);

        test(`Managed updates, the neighbouring page, in ${name}`, async () => {
          const page = await open("/management");
          try {
            await page.getByText("Install ID").waitFor({ timeout: 15_000 });
            await shoot(page, `neighbour-management-${name}`);
          } finally {
            await page.close();
          }
        }, 90_000);
      }
});
