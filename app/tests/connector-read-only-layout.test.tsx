import { afterAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Locator, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { browserBuild } from "./browser-bundle";
import { still } from "./page-still";
import { test } from "./renderer-crash";

/**
 * Read only for a connector, in a real browser, light and dark, wide and on a phone: Action
 * permissions on the connector's admin page, the review on its own page, closed and opened, the save,
 * and the review of turning it off. Every state fits the window with nothing running off its side.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/connector-read-only-layout.test.tsx
 *
 * Chromium by default. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With OPENBOT_APP_SHOTS=<dir>
 * each state is saved as <state>-<engine>-<theme>-<width>.png.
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
const ORIGIN = "http://openbot.test";
const THEMES = ["light", "dark"] as const;
const WINDOWS = [
  { width: 1440, height: 900 },
  { width: 375, height: 812 },
];

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [
      join(import.meta.dir, "connector-read-only-layout.fixture.tsx"),
    ],
    target: "browser",
    external: ["maplibre-gl"],
    // `@/lib/marks` is Vite's `import.meta.glob`, so no brand marks, as in the other browser tests.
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
    define: {
      "process.env.NODE_ENV": JSON.stringify("production"),
      "import.meta.env.DEV": "false",
      "import.meta.env.PROD": "true",
      "import.meta.env.MODE": JSON.stringify("production"),
    },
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

let script: string;
if (asked) script = await bundle();
const browsers: Browser[] = [];

afterAll(async () => {
  await Promise.all(browsers.map((browser) => browser.close()));
}, 30_000);

/** Style what is on the page now, as the app's build would have, and wait until it is still. */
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

async function launch(name: "chromium" | "webkit"): Promise<Browser> {
  const playwright = await import("playwright-core");
  const engine = playwright[name];
  const browser =
    name === "chromium"
      ? // The CI job installs full Chromium without the headless shell.
        await engine.launch({ channel: "chromium" })
      : await engine.launch();
  browsers.push(browser);
  return browser;
}

async function open(
  browser: Browser,
  theme: (typeof THEMES)[number],
  window: { width: number; height: number },
  path: string,
): Promise<Page> {
  const page = await browser.newPage({
    viewport: window,
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  await page.route(`${ORIGIN}/**`, (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/app.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    if (url.pathname.includes("."))
      return route.fulfill({ status: 404, body: "" });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>`,
    });
  });
  await page.goto(
    `${ORIGIN}${path}${path.includes("?") ? "&" : "?"}theme=${theme}`,
    {
      waitUntil: "domcontentloaded",
    },
  );
  return page;
}

async function shoot(page: Page, file: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, file) });
}

/** Nothing runs off the window's side: the page is no wider than the window. */
async function fits(page: Page) {
  const { scroll, width } = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    width: window.innerWidth,
  }));
  expect(scroll).toBeLessThanOrEqual(width);
}

/**
 * A link drawn as an outline button keeps the outline: its border is drawn, not transparent. Drawn
 * with the button's classes but without merging them (`cn`), the base's border-transparent beat the
 * outline's border-border, and Review read-only setting lost its border (found in the journey's
 * screenshots, 31 Dec 2026).
 */
async function outlined(link: Locator) {
  expect(
    await link.evaluate((element) => getComputedStyle(element).borderTopColor),
  ).not.toBe("rgba(0, 0, 0, 0)");
}

/** Scroll a part of the page to the top of the window, for a picture of it. */
async function toTop(page: Page, locator: Locator) {
  await locator.evaluate((element) =>
    element.scrollIntoView({ block: "start" }),
  );
  await still(page);
}

describe.skipIf(!asked)("Read only for a connector", () => {
  for (const engine of engines)
    for (const theme of THEMES)
      for (const window of WINDOWS) {
        const at = `${engine}-${theme}-${window.width}`;

        test(`Action permissions, the review closed and open, the save and turning it off, in ${engine}, ${theme}, ${window.width}px`, async () => {
          const browser = await launch(engine);
          const page = await open(
            browser,
            theme,
            window,
            "/admin/plugins/googlecalendar",
          );
          const review = page.getByRole("link", {
            name: "Review read-only setting",
          });
          await review.waitFor();
          await styled(page);
          await toTop(page, page.getByText("Action permissions"));
          await fits(page);
          await outlined(review);
          await shoot(page, `connector-off-${at}.png`);

          await review.click();
          const changes = page.getByRole("button", {
            name: "Review 26 changes",
          });
          await changes.waitFor();
          await styled(page);
          await fits(page);
          await outlined(page.getByRole("link", { name: "Back", exact: true }));
          await shoot(page, `review-on-${at}.png`);

          await changes.click();
          await page.getByRole("region", { name: "Stricter" }).waitFor();
          await styled(page);
          await fits(page);
          await shoot(page, `review-on-open-${at}.png`);

          await page.getByRole("button", { name: "Turn on read-only" }).click();
          const off = page.getByRole("link", {
            name: "Review turning off read-only",
          });
          await off.waitFor();
          await styled(page);
          await toTop(page, page.getByText("Action permissions"));
          await fits(page);
          await outlined(off);
          await shoot(page, `connector-on-${at}.png`);

          await off.click();
          await page
            .getByRole("button", { name: "Turn off read-only" })
            .waitFor();
          await styled(page);
          await fits(page);
          await shoot(page, `review-off-${at}.png`);
          await page.close();
        }, 120_000);
      }
});

/**
 * A switch per kind of action, under Read only on the admin's page and on a member's own: each row's
 * switch sits inside the window at a phone's width, pressed it turns off and says so, and a member's
 * row the admin holds is drawn disabled.
 */
describe.skipIf(!asked)("A switch per kind of action", () => {
  for (const engine of engines)
    for (const theme of THEMES)
      for (const window of WINDOWS) {
        const at = `${engine}-${theme}-${window.width}`;

        test(`the kinds on the admin's page and a member's, switched off, in ${engine}, ${theme}, ${window.width}px`, async () => {
          const browser = await launch(engine);
          const page = await open(
            browser,
            theme,
            window,
            "/admin/plugins/googlecalendar",
          );
          const deleting = page.getByRole("switch", {
            name: "Deleting for everyone's Bots",
          });
          // Unstyled, a switch has no size: attached first, then styled, then pressed.
          await deleting.waitFor({ state: "attached" });
          await styled(page);
          await toTop(page, page.getByText("Action permissions"));
          await fits(page);
          await inside(page, deleting);
          await shoot(page, `kinds-admin-${at}.png`);

          await deleting.click();
          await page
            .locator(
              '[role="switch"][aria-label="Deleting for everyone\'s Bots"][aria-checked="false"]',
            )
            .waitFor();
          await page
            .locator("[data-group-switch-result]:not(:empty)")
            .waitFor();
          await styled(page);
          await fits(page);
          await shoot(page, `kinds-admin-off-${at}.png`);
          await page.close();

          const mine = await open(
            browser,
            theme,
            window,
            "/mine/googlecalendar",
          );
          const sharing = mine.getByRole("switch", {
            name: "Sharing for my Bots",
          });
          await sharing.waitFor({ state: "attached" });
          await styled(mine);
          await sharing.click();
          await mine
            .locator(
              '[role="switch"][aria-label="Sharing for my Bots"][aria-checked="false"]',
            )
            .waitFor();
          await styled(mine);
          await fits(mine);
          await inside(mine, sharing);
          await shoot(mine, `kinds-mine-${at}.png`);
          await mine.close();
        }, 120_000);

        test(`a kind turned off as its own setting, and locked on a member's page, in ${engine}, ${theme}, ${window.width}px`, async () => {
          const browser = await launch(engine);
          const page = await open(
            browser,
            theme,
            window,
            "/admin/plugins/googlecalendar?kinds=",
          );
          const deleting = page.getByRole("switch", {
            name: "Deleting for everyone's Bots",
          });
          await deleting.waitFor({ state: "attached" });
          await styled(page);
          await toTop(page, page.getByText("Action permissions"));
          await fits(page);
          await inside(page, deleting);
          await shoot(page, `kind-setting-admin-${at}.png`);
          await deleting.click();
          await page
            .locator(
              '[role="switch"][aria-label="Deleting for everyone\'s Bots"][aria-checked="false"]',
            )
            .waitFor();
          await page
            .locator("[data-group-switch-result]:not(:empty)")
            .waitFor();
          await styled(page);
          await fits(page);
          await inside(page, deleting);
          await shoot(page, `kind-setting-admin-off-${at}.png`);
          // Each delete under Tools says why it is blocked.
          const reason = page
            .locator('[data-blocked-by-group="deleting"]')
            .first();
          await reason.waitFor();
          await styled(page);
          await toTop(page, reason);
          await fits(page);
          await shoot(page, `kind-setting-admin-tools-${at}.png`);
          await page.close();

          const mine = await open(
            browser,
            theme,
            window,
            "/mine/googlecalendar?kinds=deleting",
          );
          const locked = mine.locator(
            '[role="switch"][aria-label="Deleting for my Bots"][aria-checked="false"]',
          );
          await locked.waitFor({ state: "attached" });
          await styled(mine);
          await fits(mine);
          await inside(mine, locked);
          await shoot(mine, `kind-setting-mine-${at}.png`);
          await mine.close();
        }, 120_000);
      }
});

/**
 * What a Tools row says beside its setting ("1 of 7 Bots", "deletes things") reads whole at every
 * width: each on one line, none over another, over the setting or past the row. On a phone the count
 * broke into "1 of 7" over "Bots" and ran into what the row said next (31 Dec 2026).
 */
describe.skipIf(!asked)("A row of the Tools list", () => {
  for (const engine of engines)
    for (const theme of THEMES)
      for (const window of WINDOWS) {
        const at = `${engine}-${theme}-${window.width}`;

        test(`its count, its kind and its setting each read whole, in ${engine}, ${theme}, ${window.width}px`, async () => {
          const browser = await launch(engine);
          const page = await open(
            browser,
            theme,
            window,
            "/admin/plugins/googlecalendar?bots=7&kinds=",
          );
          const count = page.getByText("1 of 7 Bots").first();
          await count.waitFor();
          await styled(page);
          const rows = page
            .locator("[data-slot=item]")
            .filter({ hasText: "1 of 7 Bots" });
          await toTop(page, rows.first());
          await fits(page);
          await shoot(page, `tools-${at}.png`);
          await toTop(page, rows.last());
          await shoot(page, `tools-end-${at}.png`);
          const broken = await page.evaluate(() => {
            const found: string[] = [];
            const rows = [
              ...document.querySelectorAll("[data-slot=item]"),
            ].filter((row) => row.textContent?.includes("1 of 7 Bots"));
            if (rows.length === 0) return ["no rows"];
            for (const row of rows) {
              const edge = row.getBoundingClientRect();
              const parts = [
                ...row.querySelectorAll(
                  "[data-slot=item-actions] span.text-xs, [data-slot=item-actions] [data-slot=select-trigger]",
                ),
              ].map((part) => ({
                said: part.textContent ?? "",
                lines: Math.round(
                  part.getBoundingClientRect().height /
                    Number.parseFloat(getComputedStyle(part).lineHeight),
                ),
                trigger: part.matches("[data-slot=select-trigger]"),
                box: part.getBoundingClientRect(),
              }));
              for (const part of parts) {
                if (!part.trigger && part.lines > 1)
                  found.push(`${part.said}: ${part.lines} lines`);
                if (part.box.right > edge.right || part.box.left < edge.left)
                  found.push(`${part.said}: past the row`);
                for (const other of parts)
                  if (
                    other !== part &&
                    part.box.left < other.box.right - 1 &&
                    other.box.left < part.box.right - 1 &&
                    part.box.top < other.box.bottom - 1 &&
                    other.box.top < part.box.bottom - 1
                  )
                    found.push(`${part.said} over ${other.said}`);
              }
              const value = row.querySelector("[data-slot=select-value]");
              if (value && value.scrollWidth > value.clientWidth + 1)
                found.push(`${value.textContent}: cut short`);
            }
            return [...new Set(found)];
          });
          expect(broken).toEqual([]);
          await page.close();
        }, 120_000);
      }
});

/** The control's whole box is inside the window: nothing pushed it off the row's right side. */
async function inside(page: Page, locator: Locator) {
  const box = await locator.boundingBox();
  const width = await page.evaluate(() => window.innerWidth);
  expect(box).not.toBeNull();
  expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(width);
}
