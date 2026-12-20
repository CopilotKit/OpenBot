import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { test } from "./renderer-crash";
import { browserBuild } from "./browser-bundle";

/**
 * Memory, past its first page: reaching the end of the list reads one more page and the person stays
 * where they were, and Show more reads one page.
 *
 * FOUND CHASING THE BACKEND'S PAGINATION RUN (one press of Show more read ten pages in WebKit): once
 * the second page landed the list turned into one that draws only the rows near the screen, and that
 * list started by scrolling the page to the top. The person who had scrolled to the end of the first
 * fifty was thrown back to the first memory, in every browser. It now starts where the page is
 * scrolled to, with the rows not measured yet guessed at the height the drawn rows had, so the rows
 * on screen stay put.
 *
 * Drawn in a real browser from memory-show-more.fixture.tsx, the server answered at the API's
 * address: 700 memories, 50 a page, newest first.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/memory-show-more-browser.test.tsx
 *
 * Chromium by default. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit, as CI's WebKit job runs it.
 * With OPENBOT_APP_SHOTS=<dir> the screen as the next page lands is saved as
 * memory-show-more-<engine>-<theme>.png.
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
const MEMORIES = "/api/v2/organizations/default/people/me/memories";
const COUNT = 700;

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "memory-show-more.fixture.tsx")],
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
      // The CI job installs full Chromium without the headless shell.
      await type.launch(engine === "chromium" ? { channel: "chromium" } : {}),
    );
  }
}, 120_000);

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
}, BROWSER_TEARDOWN_MS);

/** 700 memories, newest first, as the server lists them: a Bot's, with the day it read each. */
const memory = (index: number) => ({
  id: `mem_${index}`,
  content: `Fact ${index}: takes the Kestrel ferry on Thursdays and prefers the window seat.`,
  provenance: "Conversation, observed 2026-12-02T10:00:00.000Z",
  sourceId: null,
  enabled: true,
  reviewState: index % 3 === 0 ? "unreviewed" : "confirmed",
  formedBy: "bot",
  formedByBotId: "assistant",
  sourceApp: "Conversation",
  sourceLink: null,
  observedAt: "2026-12-02T10:00:00.000Z",
  createdAt: "2026-12-02T10:00:00.000Z",
  updatedAt: "2026-12-02T10:00:00.000Z",
});

/** The page of the list a read asks for: `limit` after the cursor, and the cursor to the next. */
function listed(url: URL) {
  const limit = Number(url.searchParams.get("limit") ?? 50);
  const cursor = url.searchParams.get("cursor");
  const start = cursor ? Number(cursor.replace("after", "")) + 1 : 0;
  const end = Math.min(start + limit, COUNT);
  return {
    memories: Array.from({ length: end - start }, (_, at) =>
      memory(start + at),
    ),
    nextCursor: end < COUNT ? `after${end - 1}` : null,
  };
}

type Opened = { page: Page; reads: URL[]; hold: () => () => void };

async function open(
  engine: string,
  theme: "light" | "dark",
  width: number,
): Promise<Opened> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: { width, height: 900 },
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  const reads: URL[] = [];
  let held = Promise.withResolvers<void>();
  held.resolve();
  /** Holds the pages past the first until the answer it gives is called. */
  const hold = () => {
    held = Promise.withResolvers<void>();
    return held.resolve;
  };
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/screens.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, url.pathname.split("/").pop() ?? "");
    if (url.pathname.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (url.pathname === MEMORIES) {
      reads.push(url);
      // A page past the first waits while the test holds it, as a slow answer would.
      if (url.searchParams.has("cursor")) await held.promise;
      return route.fulfill({ json: listed(url) });
    }
    if (url.pathname.startsWith("/api/"))
      return route.fulfill({
        status: 404,
        contentType: "application/problem+json",
        body: JSON.stringify({
          type: "about:blank",
          title: "Not found",
          status: 404,
          detail: "Not found.",
        }),
      });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">${css ? `<style>${css}</style>` : ""}</head><body><div id="root"></div><script type="module" src="/screens.js"></script></body></html>`,
    });
  });
  /*
   * Styled from the start, as the app's build has it: the list finds the box that scrolls it by its
   * style as it first draws, so a stylesheet added later would leave it a list with nothing to scroll
   * it. The classes come from the screen drawn once unstyled, with those of the rows drawn near the
   * screen, which show only once the list is long.
   */
  if (!css) {
    await page.goto(`${ORIGIN}/memory`);
    await page.getByText("Fact 0:").waitFor({ timeout: 15_000 });
    const classes = await page.evaluate(() =>
      [...document.querySelectorAll("[class]")].flatMap((element) => [
        ...element.classList,
      ]),
    );
    css = await stylesheet([...new Set([...classes, ...NEAR_SCREEN_CLASSES])]);
  }
  reads.length = 0;
  await page.goto(`${ORIGIN}/memory`);
  await page.getByText("Fact 0:").waitFor({ timeout: 15_000 });
  await page.evaluate(() => document.fonts.ready);
  return { page, reads, hold };
}

/** The classes of the rows drawn near the screen (`NearScreenRows`), not drawn on the first page. */
const NEAR_SCREEN_CLASSES = [
  "relative",
  "absolute",
  "top-0",
  "left-0",
  "w-full",
];
let css: string | undefined;

/** Waits until the reads stop: the same count twice, 600 ms apart. */
async function settled(reads: URL[]): Promise<number> {
  let last = -1;
  for (let round = 0; round < 50 && reads.length !== last; round++) {
    last = reads.length;
    await Bun.sleep(600);
  }
  return reads.length;
}

/** The memory rows on screen in the page's scroller, each by its fact's number and where it sits. */
function onScreen(page: Page) {
  return page.evaluate(() =>
    [...document.querySelectorAll("[data-slot=item-title]")].flatMap(
      (title) => {
        const box = title.getBoundingClientRect();
        if (box.bottom <= 0 || box.top >= innerHeight) return [];
        const fact = /^Fact (\d+):/.exec(title.textContent ?? "")?.[1];
        return fact ? [{ fact, top: Math.round(box.top) }] : [];
      },
    ),
  );
}

describe.skipIf(!asked)("Memory past its first page, in a real browser", () => {
  for (const engine of engines)
    for (const theme of ["light", "dark"] as const)
      test(`reaching the end of the first 50 reads the next 50 once, and the rows on screen stay where they were, in ${engine} ${theme}`, async () => {
        const { page, reads, hold } = await open(engine, theme, 1440);
        try {
          expect(await settled(reads)).toBe(1);
          // The person scrolls to the end of the first page; the next is read, slowly.
          const answer = hold();
          await page.evaluate(() =>
            document
              .querySelector("[data-memory-more]")
              ?.scrollIntoView({ block: "end" }),
          );
          await page.getByRole("button", { name: "Loading…" }).waitFor();
          const before = await onScreen(page);
          expect(before.length).toBeGreaterThan(3);
          answer();
          // A hundred read: the list now draws only the rows near the screen.
          await page
            .locator("[data-memory-rows=near-screen]")
            .waitFor({ state: "attached" });
          await page.getByRole("button", { name: "Show more" }).waitFor({
            state: "attached",
          });
          expect(await settled(reads)).toBe(2);
          expect(reads.map((read) => read.searchParams.get("cursor"))).toEqual([
            null,
            "after49",
          ]);
          /*
           * The page didn't move: every row that was on screen is, where it was, give or take the
           * pixel a row's measured height rounds to.
           */
          await page.evaluate(
            () => new Promise((done) => requestAnimationFrame(done)),
          );
          const after = await onScreen(page);
          if (shots) {
            mkdirSync(shots, { recursive: true });
            await page.screenshot({
              path: join(shots, `memory-show-more-${engine}-${theme}.png`),
            });
          }
          const moved = before.map((row) => {
            const now = after.find((one) => one.fact === row.fact);
            return {
              fact: row.fact,
              shown: !!now,
              within2px: !!now && Math.abs(now.top - row.top) <= 2,
            };
          });
          expect(moved).toEqual(
            before.map((row) => ({
              fact: row.fact,
              shown: true,
              within2px: true,
            })),
          );
        } finally {
          await page.close();
        }
      }, 120_000);

  /*
   * The keyboard through the long list, as the sidebar's roster (#3512): with no frame drawn between
   * presses, so the page never hears that the browser scrolled, Tab still moves from row to row past
   * the rows first drawn, because the rows around the one with focus are drawn for it
   * (`useFocusBand`). Without that it left the list at the last row drawn.
   */
  for (const engine of engines)
    test(`Tab moves through the long list's rows with no frame drawn between presses, in ${engine}`, async () => {
      // Safari moves between buttons on Option-Tab, as WebKit does here.
      const tab = engine === "webkit" ? "Alt+Tab" : "Tab";
      const { page, reads } = await open(engine, "light", 1440);
      try {
        expect(await settled(reads)).toBe(1);
        await page
          .getByRole("button", { name: "Show more" })
          .dispatchEvent("click");
        const list = page.locator("[data-memory-rows=near-screen]");
        await list.waitFor({ state: "attached" });
        expect(await settled(reads)).toBe(2);
        await list.getByRole("button", { name: "Edit" }).first().focus();
        await page.evaluate(() => {
          for (const type of ["scroll", "scrollend"])
            window.addEventListener(
              type,
              (event) => event.stopImmediatePropagation(),
              true,
            );
        });
        const drawnAtFirst = await list.locator("[data-index]").count();
        let deepest = 0;
        for (let press = 0; press < 150; press++) {
          await page.keyboard.press(tab);
          const at = await page.evaluate(() => {
            const line = document.activeElement?.closest<HTMLElement>(
              "[data-memory-rows=near-screen] > [data-index]",
            );
            return line ? Number(line.dataset.index) : -1;
          });
          expect(`${press}:${at}`).not.toBe(`${press}:-1`);
          deepest = Math.max(deepest, at);
        }
        // Well past the rows drawn before the first press.
        expect(deepest).toBeGreaterThan(drawnAtFirst);
      } finally {
        await page.close();
      }
    }, 120_000);

  for (const engine of engines)
    test(`a press of Show more reads one page, in ${engine}`, async () => {
      const { page, reads } = await open(engine, "light", 1440);
      try {
        expect(await settled(reads)).toBe(1);
        /*
         * Pressed where it is, without scrolling to it first: bringing the foot of the list into
         * view reads the next page by itself (the test above), and this holds the press on its own.
         */
        await page
          .getByRole("button", { name: "Show more" })
          .dispatchEvent("click");
        await page
          .locator("[data-memory-rows=near-screen]")
          .waitFor({ state: "attached" });
        expect(await settled(reads)).toBe(2);
        expect(reads[1]?.searchParams.get("cursor")).toBe("after49");
      } finally {
        await page.close();
      }
    }, 120_000);
});
