import { beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { browserBuild } from "./browser-bundle";
import { ownBrowsersAsked, selectedEngines } from "./browser-engines";
import { marksPlugin } from "./marks-plugin";
import { test } from "./renderer-crash";

/**
 * Every tab row and segmented control on a Bot's pages fits a phone's window: on Bot admin's Bot
 * page (six tabs) and the Bot's own page with Bot admin on (four, Instructions & skills last), at
 * 320, 360 and 390px, light and dark. A row wider than its column scrolls sideways inside itself,
 * as Material's scrollable tabs and GitHub's underline nav do, so nothing runs past the window; every
 * tab can be scrolled to; the open tab is on screen as the page opens; and the open tab's underline
 * is drawn whole, not clipped by the row that scrolls.
 *
 * Found in dogfooding (17 Dec 2026): at 360px the Bot page's row cut its fourth tab, "Instructions
 * & skills", off at the window's edge, with no way to reach it.
 *
 * Rendered in real browsers, one at a time, with the app's stylesheet and the real components, from
 * bot-admin-screens-layout.fixture.tsx.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/tab-rows-narrow-layout.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> it also saves the top of each page at each width, light and dark, as
 * tabs-<browser>-<width>-<theme>-<view>.png. OPENBOT_APP_ENGINES=chromium,webkit adds Safari's engine.
 */
const asked = ownBrowsersAsked();
const shots = process.env.OPENBOT_APP_SHOTS;

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";
const WIDTHS = [320, 360, 390] as const;
/** Each page with a tab row, and words it draws once its reads are in. */
const VIEWS = {
  overview: "Answer from the help centre first.",
  skills: "refund-requests",
  activity: "Audit log",
  "bot-instructions": "Instructions & skills",
} as const;
type View = keyof typeof VIEWS;

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [
      join(import.meta.dir, "bot-admin-screens-layout.fixture.tsx"),
    ],
    target: "browser",
    plugins: [marksPlugin],
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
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

/** Every class the primitives and these pages can draw. */
const COMPONENTS = join(APP, "src", "components");
const PRIMITIVES = [
  ...readdirSync(join(COMPONENTS, "ui")).map((file) =>
    join(COMPONENTS, "ui", file),
  ),
  join(COMPONENTS, "layout", "page-shell.tsx"),
  join(COMPONENTS, "layout", "page-parts.tsx"),
  ...["bot-admin", "bot-connectors", "bot-profile"].flatMap((folder) =>
    readdirSync(join(COMPONENTS, folder), { recursive: true })
      .map(String)
      .filter((file) => file.endsWith(".tsx"))
      .map((file) => join(COMPONENTS, folder, file)),
  ),
].flatMap((path) =>
  path.endsWith(".tsx") && existsSync(path)
    ? readFileSync(path, "utf8").split(/[\s"'`]+/)
    : [],
);

let script: string;
const engines: { name: string; type: BrowserType; channel?: string }[] = [];

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  const playwright = await import("playwright-core");
  const selected = selectedEngines(process.env.OPENBOT_APP_ENGINES);
  engines.push({
    name: "chromium",
    type: playwright.chromium,
    channel: "chromium",
  });
  if (selected.has("webkit"))
    engines.push({ name: "webkit", type: playwright.webkit });
});

/** Each engine in turn, one browser open at a time, always closed. */
async function eachBrowser(
  use: (name: string, browser: Browser) => Promise<void>,
) {
  for (const { name, type, channel } of engines) {
    let browser: Browser;
    try {
      browser = await type.launch(channel ? { channel } : {});
    } catch (error) {
      if (name === "chromium") throw error;
      console.warn(`${name} not installed, skipped: ${String(error)}`);
      continue;
    }
    try {
      await use(name, browser);
    } finally {
      await browser.close();
    }
  }
}

const settled = (page: Page) =>
  page.waitForFunction(() => document.getAnimations().length === 0);

async function open(
  browser: Browser,
  view: View,
  width: number,
  theme: "light" | "dark" = "light",
): Promise<Page> {
  const page = await browser.newPage({
    viewport: { width, height: 700 },
    deviceScaleFactor: 2,
  });
  await page.clock.setFixedTime(new Date("2026-12-16T12:00:00Z"));
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/")
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="en" class="${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head><body class="bg-background text-foreground"><div id="root"></div><script type="module" src="/page.js"></script></body></html>`,
      });
    if (path === "/page.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    return route.fulfill({ status: 404 });
  });
  await page.goto(`${ORIGIN}/?view=${view}`);
  await page.getByText(VIEWS[view]).first().waitFor();
  await page.getByRole("tablist").first().waitFor();
  const classes = await page.evaluate(() => [
    ...new Set(
      [...document.querySelectorAll("[class]")].flatMap((element) => [
        ...element.classList,
      ]),
    ),
  ]);
  await page.addStyleTag({
    content: await stylesheet([
      ...new Set([...classes, ...PRIMITIVES]),
      "bg-background",
      "text-foreground",
      "dark",
    ]),
  });
  await page.evaluate(() => document.fonts.ready);
  await settled(page);
  return page;
}

type RowReport = {
  row: string;
  /** Each item that a person can't bring fully into view by scrolling the row. */
  unreachable: string[];
  /** The open item, when it isn't fully in view as the page opens. */
  openOffScreen: string | null;
  /** The row, or the box that scrolls it, runs past the window's edges. */
  pastTheWindow: boolean;
  /** The row is wider than its column, and what scrolls it sideways is the whole page. */
  pageSlides: boolean;
  /** The box that scrolls the row also scrolls up and down: the open tab's underline is cut. */
  scrollsUpAndDown: boolean;
};

/**
 * Every tab row and segmented control on the page (`tablist`, `radiogroup`), measured as drawn.
 * An item counts as reachable when it is fully inside the window and the box that clips the row,
 * or when that box is one a person can scroll sideways (overflow `auto` or `scroll`) and scrolling
 * it brings the item fully in.
 */
function rows(page: Page): Promise<{ scrolls: boolean; rows: RowReport[] }> {
  return page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    /** The nearest box, the row itself included, that clips what runs past its sides. */
    const clipOf = (element: Element): HTMLElement | null => {
      for (
        let up: HTMLElement | null = element as HTMLElement;
        up;
        up = up.parentElement
      )
        if (getComputedStyle(up).overflowX !== "visible") return up;
      return null;
    };
    const inside = (item: Element, clip: HTMLElement | null) => {
      const box = item.getBoundingClientRect();
      const bounds = clip
        ? clip.getBoundingClientRect()
        : { left: 0, right: width };
      const left = Math.max(0, bounds.left);
      const right = Math.min(width, bounds.right);
      return box.left >= left - 1 && box.right <= right + 1;
    };
    const label = (element: Element) =>
      (element.textContent ?? "").trim().slice(0, 40);
    const found = [
      ...document.querySelectorAll("[role=tablist], [role=radiogroup]"),
    ].filter((row) => row.getBoundingClientRect().width > 0);
    const report = found.map((row) => {
      const items = [...row.querySelectorAll("[role=tab], [role=radio]")];
      const clip = clipOf(row);
      const scrollable =
        clip !== null &&
        ["auto", "scroll"].includes(getComputedStyle(clip).overflowX);
      const open = items.find(
        (item) =>
          item.getAttribute("aria-selected") === "true" ||
          item.getAttribute("aria-checked") === "true",
      );
      const openOffScreen = open && !inside(open, clip) ? label(open) : null;
      const unreachable = items
        .filter((item) => {
          if (inside(item, clip)) return false;
          if (!clip || !scrollable) return true;
          const before = clip.scrollLeft;
          const box = item.getBoundingClientRect();
          const bounds = clip.getBoundingClientRect();
          clip.scrollLeft +=
            box.right > bounds.right
              ? box.right - bounds.right
              : box.left - bounds.left;
          const reached = inside(item, clip);
          clip.scrollLeft = before;
          return !reached;
        })
        .map(label);
      const edge = (clip ?? row).getBoundingClientRect();
      return {
        row: label(row),
        unreachable,
        openOffScreen,
        pastTheWindow: edge.left < -1 || edge.right > width + 1,
        // The row is wider than the box that scrolls it, and that box holds more than the row:
        // the page itself slides sideways under a finger to reach the last tab.
        pageSlides:
          clip !== null &&
          clip.scrollWidth > clip.clientWidth + 1 &&
          (clip.textContent ?? "").trim() !== (row.textContent ?? "").trim(),
        scrollsUpAndDown:
          scrollable && clip !== null && clip.scrollHeight > clip.clientHeight,
      };
    });
    return {
      scrolls: document.documentElement.scrollWidth > width,
      rows: report,
    };
  });
}

describe.skipIf(!asked)("tab rows on a narrow window", () => {
  for (const width of WIDTHS) {
    test(`at ${width}px, every tab row fits its column, every tab can be reached, and the open one is in view`, async () => {
      // Every page in every browser, then one comparison, so a failure lists each row at fault.
      const drawn: ({ browser: string; view: View } & Awaited<
        ReturnType<typeof rows>
      >)[] = [];
      await eachBrowser(async (name, browser) => {
        for (const view of Object.keys(VIEWS) as View[]) {
          const page = await open(browser, view, width);
          try {
            drawn.push({ browser: name, view, ...(await rows(page)) });
          } finally {
            await page.close();
          }
        }
      });
      for (const one of drawn) expect(one.rows.length).toBeGreaterThan(0);
      expect(drawn).toEqual(
        drawn.map((one) => ({
          browser: one.browser,
          view: one.view,
          scrolls: false,
          rows: one.rows.map((row) => ({
            row: row.row,
            unreachable: [],
            openOffScreen: null,
            pastTheWindow: false,
            pageSlides: false,
            scrollsUpAndDown: false,
          })),
        })),
      );
    }, 240_000);
  }

  test.skipIf(!shots)(
    "screenshots of each page's top at each width, light and dark",
    async () => {
      if (!shots) return;
      mkdirSync(shots, { recursive: true });
      await eachBrowser(async (name, browser) => {
        for (const width of WIDTHS)
          for (const theme of ["light", "dark"] as const)
            for (const view of Object.keys(VIEWS) as View[]) {
              const page = await open(browser, view, width, theme);
              try {
                await page.screenshot({
                  path: join(
                    shots,
                    `tabs-${name}-${width}-${theme}-${view}.png`,
                  ),
                  clip: { x: 0, y: 0, width, height: 360 },
                });
              } finally {
                await page.close();
              }
            }
      });
    },
    600_000,
  );
});
