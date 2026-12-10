import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { ownBrowsersAsked } from "./browser-engines";
import { still } from "./page-still";
/*
 * A WebKit renderer crash under CI's load runs the test again (renderer-crash.ts). Found in CI on
 * 2026-12-03: moved into another shard of the WebKit job by a file added before it, this file's
 * first WebKit test failed twice running with "Target page, context or browser has been closed",
 * for nothing it checks, and passed alone and on that shard at two workers.
 */
import { test } from "./renderer-crash";

/**
 * The sidebar's strip says which section is open, and on a page no section owns it says no page is.
 *
 * Seen on Windows, in OpenBot Desktop and on the web, when the sidebar was a list of rows: open the
 * account menu on Bots, choose Invitations, and on /invitations the Bots row was still drawn as if it
 * were the open page. The menu had opened over the rows, the pointer was left resting on Bots when
 * it went, and a hover fill is the open page's fill.
 *
 * The sidebar is a strip of sections now (section-strip.tsx). The section that is open has its
 * square filled (`data-active`), and Conversations, a panel only, is pressed (`aria-pressed`); the
 * section whose page is open says so (`aria-current="page"`); and a section kept open on a page none
 * of them owns is "shown open, not said current". So: on Bots, Bots is the open section and its page
 * is the one said current.
 * Chosen from the account menu, /invitations is no section's page: no section says it is, and no
 * square is filled but the open one's, whatever the pointer was left resting on. With the pointer
 * moved onto a section afterwards, its square fills as hover always did, with the whole of the
 * sidebar's accent, as the design draws it (Figma's item hover), as a panel's row takes it too.
 *
 * The whole app, as main.tsx mounts it on app/src/routeTree.gen.ts, against a stand-in server
 * (sidebar-current-row.fixture.tsx), in a real Chromium and WebKit, where hover is the browser's
 * own: light and dark, on a desktop and in a phone's sheet.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/sidebar-current-row.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> it also saves the strip on /invitations in each case.
 */
// Opens its own browsers, so it runs where Chromium is selected (browser-engines.ts).
const asked = ownBrowsersAsked();
const shots = process.env.OPENBOT_APP_SHOTS;

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";

async function bundle(): Promise<string> {
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, "sidebar-current-row.fixture.tsx")],
    target: "browser",
    // An optional map renderer a library loads only when asked to draw a map; not installed.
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
const browsers: Browser[] = [];

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
});

afterAll(async () => {
  await Promise.all(browsers.map((browser) => browser.close()));
});

/** Style the page for every class it has drawn so far, menus and dialogs included. */
async function style(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
}

/** One browser per engine, kept for every case it draws. */
const launched = new Map<string, Promise<Browser>>();

type Theme = "light" | "dark";
type Width = 1440 | 390;

async function open(
  engine: "chromium" | "webkit",
  path: string,
  theme: Theme,
  width: Width,
): Promise<Page> {
  const playwright = await import("playwright-core");
  let browser = launched.get(engine);
  if (!browser) {
    browser = (
      engine === "chromium"
        ? // The CI job installs full Chromium without the headless shell.
          playwright.chromium.launch({ channel: "chromium" })
        : playwright.webkit.launch()
    ).then((launchedBrowser) => {
      browsers.push(launchedBrowser);
      return launchedBrowser;
    });
    launched.set(engine, browser);
  }
  const page = await (await browser).newPage({
    viewport: { width, height: width < 768 ? 844 : 900 },
    colorScheme: theme,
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
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}${path}`, { waitUntil: "domcontentloaded" });
  return page;
}

/**
 * What each of the strip's sections says about itself, and whether its square is filled: the open
 * section's fill, or a hover's.
 */
async function strip(page: Page) {
  return page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>("[data-slot=strip-item]")]
      .filter((item) => item.getBoundingClientRect().width > 0)
      .map((item) => {
        const square = item.querySelector("[data-slot=strip-icon]");
        const fill = square ? getComputedStyle(square).backgroundColor : "";
        return {
          label: (
            item.querySelector("[data-slot=strip-label]")?.textContent ?? ""
          ).trim(),
          current: item.getAttribute("aria-current") === "page",
          pressed: item.getAttribute("aria-pressed") === "true",
          open: item.hasAttribute("data-active"),
          // Transparent, in whichever colour syntax the engine writes it.
          filled: !/^(transparent|rgba\(0, 0, 0, 0\)|oklab\([^)]*\/ 0\))$/.test(
            fill.trim(),
          ),
        };
      }),
  );
}

const named = (
  items: Awaited<ReturnType<typeof strip>>,
  key: "current" | "pressed" | "open" | "filled",
) => items.filter((item) => item[key]).map((item) => item.label);

/** On a phone the strip is in the sidebar's sheet, opened from the page's own button. */
async function showStrip(page: Page, width: Width) {
  const account = page.getByRole("button", { name: /Dana Fresh/ });
  if (width < 768) {
    await page.getByRole("button", { name: "Show sidebar" }).first().click();
  }
  await account.waitFor();
  await style(page);
  await still(page);
  return account;
}

describe.skipIf(!asked)("the strip on a page no section owns", () => {
  for (const engine of ["chromium", "webkit"] as const)
    for (const theme of ["light", "dark"] as const)
      for (const width of [1440, 390] as const)
        test(`after choosing Invitations from the account menu on Bots, no section says it is the open page, in ${engine}, ${theme}, ${width}px`, async () => {
          const page = await open(engine, "/bots", theme, width);
          try {
            const account = await showStrip(page, width);
            // On Bots: Bots is the open section, and its page is the one said current.
            const onBots = await strip(page);
            expect(named(onBots, "open")).toEqual(["Bots"]);
            expect(named(onBots, "current")).toEqual(["Bots"]);
            expect(named(onBots, "pressed")).toEqual([]);

            // Invitations is in the organization's switcher, the account menu's organization row
            // (#2644): it lists the invitations waiting, and this person has one.
            // Styled once the menu is open, before its row is pressed: styled after, the page moves
            // under a pointer that has not, and the switcher closes.
            await account.click();
            const switcher = page.locator(
              '[data-slot="organization-switcher"]',
            );
            await switcher.waitFor();
            await style(page);
            await still(page);
            await switcher.click();
            const entry = page.getByRole("menuitem", { name: /Invitations/ });
            await entry.waitFor();
            const box = await entry.boundingBox();
            await entry.click();
            await page.waitForURL(`${ORIGIN}/invitations`);
            // The account menu and its switcher both gone.
            await page.waitForFunction(
              () => document.querySelector('[role="menu"]') === null,
            );
            // A few frames for the browser to work out what is under the pointer now.
            await page.evaluate(
              () =>
                new Promise((done) =>
                  requestAnimationFrame(() => requestAnimationFrame(done)),
                ),
            );
            await page.waitForTimeout(300);
            if (width < 768) await showStrip(page, width);
            await style(page);
            await still(page);
            if (shots) {
              mkdirSync(shots, { recursive: true });
              await page.screenshot({
                path: join(
                  shots,
                  `strip-on-invitations-${engine}-${theme}-${width}.png`,
                ),
              });
            }
            const onInvitations = await strip(page);
            const unanswered = await page.evaluate(
              () => (window as unknown as { unanswered: string[] }).unanswered,
            );
            // No section's page: none says it is, and the only filled square is the open section's,
            // whatever the pointer was left resting on when the menu went.
            expect({
              current: named(onInvitations, "current"),
              filledButNotOpen: onInvitations
                .filter((item) => item.filled && !item.open)
                .map((item) => item.label),
              unanswered,
            }).toMatchObject({ current: [], filledButNotOpen: [] });
            expect(box).toBeTruthy();

            // The pointer moves onto a section: its square fills, as hover always did, with the
            // whole of `sidebar-accent` (it was half, and read as almost nothing on the strip).
            if (width >= 768) {
              const routines = page.locator("[data-slot=strip-item]", {
                hasText: "Routines",
              });
              const at = await routines.boundingBox();
              await page.mouse.move(
                (at?.x ?? 0) + (at?.width ?? 0) / 2,
                (at?.y ?? 0) + (at?.height ?? 0) / 2,
                { steps: 4 },
              );
              await still(page);
              const hovered = await strip(page);
              expect(
                hovered.find((item) => item.label === "Routines")?.filled,
              ).toBe(true);
              const fills = await page.evaluate(() => {
                const circle = [
                  ...document.querySelectorAll<HTMLElement>(
                    "[data-slot=strip-item]",
                  ),
                ]
                  .find(
                    (item) =>
                      item
                        .querySelector("[data-slot=strip-label]")
                        ?.textContent?.trim() === "Routines",
                  )
                  ?.querySelector("[data-slot=strip-icon]");
                // The token as this engine resolves it, in the same syntax as the circle's.
                const probe = document.createElement("span");
                probe.style.backgroundColor = "var(--sidebar-accent)";
                document.body.append(probe);
                const accent = getComputedStyle(probe).backgroundColor;
                probe.remove();
                return {
                  circle: circle
                    ? getComputedStyle(circle).backgroundColor
                    : "",
                  accent,
                };
              });
              expect(fills.circle).toBe(fills.accent);
            }
          } finally {
            await page.close();
          }
        }, 120_000);
});
