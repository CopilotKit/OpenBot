import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { launchBrowserEngines } from "./browser-engines";
import { still } from "./page-still";
import { test } from "./renderer-crash";

/**
 * TEN THOUSAND CONVERSATIONS, AND THE SIDEBAR STAYS SMOOTH.
 *
 * The roster used to draw every conversation it had loaded and keep every page it had read, so at
 * a few thousand the sidebar held a few thousand rows and every scroll, keystroke and live update
 * slowed with it; nobody could scroll back to an old conversation. Now it draws only the rows in
 * sight (virtual-roster.tsx), holds a bounded number of pages (`CONVERSATION_MAX_PAGES`), reads a
 * page it let go of again when scrolled back to, and goes back to the top in one read.
 *
 * In a real browser, the real Conversations panel kept live by the app's own socket hook, against a
 * stand-in server that pages the way OpenBot's does: pinned first, then newest, fifty to a page, a
 * keyset cursor.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/sidebar-long-roster.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> it saves each screen as sidebar-long-roster-<engine>-<case>.png.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";
const ORGANIZATION = "/api/v2/organizations/default";
const PAGE = 50;
/** The sidebar's bound of pages held (`CONVERSATION_MAX_PAGES`). */
const MAX_PAGES = 20;

const TITLES = [
  "Quarterly planning with the finance team",
  "Draft the launch announcement",
  "Summarise yesterday's support tickets",
  "Compare the three vendor quotes",
  "Prepare notes for the board meeting",
];

/** The person's conversations as the server holds them: `pinned` pinned ones, then newest first. */
function roster(total: number, pinned: number, now: number) {
  return Array.from({ length: total }, (_, n) => {
    const isPinned = n < pinned;
    const at = new Date(now - (n + 1) * 37 * 60_000).toISOString();
    return {
      id: isPinned ? `p${n}` : `c${n - pinned}`,
      name: n % 3 === 0 ? "Research Bot" : "Personal Assistant",
      botIds: [n % 3 === 0 ? "research" : "assistant"],
      threadId: `thread-${n}`,
      active: true,
      lastMessageAt: at,
      summary: isPinned
        ? `Pinned: ${TITLES[n % TITLES.length]}`
        : `Conversation ${n - pinned}: ${TITLES[n % TITLES.length]}`,
      opening: null,
      lastMessage: "Here is what I found.",
      lastMessageBotId: n % 4 === 0 ? null : "assistant",
      createdAt: at,
      pinned: isPinned,
      // Every seventh is unread: a Bot spoke after the person last looked.
      lastReadAt:
        n % 7 === 3 ? new Date(Date.parse(at) - 60_000).toISOString() : at,
      canRename: true,
      task: false,
      work: [],
      // A pinned row and a row under the pins came from ChatGPT: each has the import mark.
      ...(n === 1 || n === 4
        ? {
            importedFrom: {
              source: "chatgpt",
              sourceName: "ChatGPT",
              importedAt: at,
            },
          }
        : {}),
    };
  });
}

async function bundle(): Promise<string> {
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, "sidebar-long-roster.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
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
let css: string;
const engines: [string, Browser][] = [];

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  // Every class the sidebar can draw, read from its source.
  const sources = [
    ...["ui", "layout", "app-sidebar"].flatMap((dir) =>
      readdirSync(join(APP, "src", "components", dir))
        .filter((file) => file.endsWith(".tsx"))
        .map((file) => `components/${dir}/${file}`),
    ),
    "components/agents/bot-orb.tsx",
    "components/channels/avatar.tsx",
    "../tests/sidebar-long-roster.fixture.tsx",
  ].flatMap((file) =>
    readFileSync(join(APP, "src", file), "utf8").split(/[\s"'`]+/),
  );
  css = await stylesheet([...new Set(sources)].sort());
  await launchBrowserEngines(
    await import("playwright-core"),
    process.env.OPENBOT_APP_ENGINES,
    engines,
  );
});

afterAll(async () => {
  for (const [, browser] of engines) await browser.close();
});

type Server = {
  rows: ReturnType<typeof roster>;
  /** Every read of the roster, by its cursor ("" for the first page). */
  reads: string[];
  /** Errors the page raised. */
  errors: string[];
  /** Told of the next read of the roster (`nextRead`). */
  waiting: (() => void)[];
};

/** The next read of the roster, or false after `ms` with none. */
function nextRead(server: Server, ms: number): Promise<boolean> {
  return new Promise((done) => {
    const timer = setTimeout(() => done(false), ms);
    server.waiting.push(() => {
      clearTimeout(timer);
      done(true);
    });
  });
}

/**
 * Nothing on the page raised an error. Found in CI: WebKit raised "ResizeObserver loop completed
 * with undelivered notifications" while the roster was scrolled, from rows measured inside the
 * observer's own callback; the app's error reporting would have taken each one.
 */
function noPageErrors(server: Server) {
  expect(server.errors).toEqual([]);
}

type Options = {
  total: number;
  pinned?: number;
  theme?: "light" | "dark";
  width?: number;
  view?: "compact" | "detailed";
};

async function open(
  browser: Browser,
  {
    total,
    pinned = 3,
    theme = "light",
    width = 1280,
    view = "compact",
  }: Options,
): Promise<{ page: Page; server: Server }> {
  const page = await browser.newPage({
    viewport: { width, height: width < 768 ? 844 : 800 },
    // Sharp for the eye; plain otherwise, to keep the browser's work small beside the other tests.
    deviceScaleFactor: shots ? 2 : 1,
    colorScheme: theme,
  });
  const now = Date.now();
  const server: Server = {
    rows: roster(total, pinned, now),
    reads: [],
    errors: [],
    waiting: [],
  };
  // Every error the page raises: none is allowed (`noPageErrors`).
  page.on("pageerror", (error) => server.errors.push(error.message));
  await page.routeWebSocket(/conversation-events/, () => {});
  const figtree = join(packageDir("@fontsource-variable/figtree"), "files");
  await page.route(`${ORIGIN}/**`, (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path === "/")
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${css}</style></head><body class="bg-background text-foreground"><div id="root"></div><script type="module" src="/shell.js"></script></body></html>`,
      });
    if (path === "/shell.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(figtree, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (path === `${ORGANIZATION}/conversations`) {
      const q = url.searchParams.get("q");
      const cursor = url.searchParams.get("cursor") ?? "";
      const limit = Number(url.searchParams.get("limit") ?? PAGE);
      if (!q) {
        server.reads.push(cursor);
        for (const heard of server.waiting.splice(0)) heard();
      }
      const rows = q
        ? server.rows.filter((row) =>
            row.summary.toLowerCase().includes(q.toLowerCase()),
          )
        : server.rows;
      // The cursor names the last row of the page before: the rows after it, wherever it is now.
      const start = cursor
        ? rows.findIndex((row) => row.id === atob(cursor)) + 1
        : 0;
      const page = rows.slice(start, start + limit);
      const last = page.at(-1);
      return route.fulfill({
        json: {
          conversations: page,
          nextCursor:
            start + limit < rows.length && last ? btoa(last.id) : null,
        },
      });
    }
    if (path === `${ORGANIZATION}/tasks`)
      return route.fulfill({ json: { tasks: [], nextCursor: null } });
    if (path === `${ORGANIZATION}/bots`)
      return route.fulfill({
        json: {
          bots: [
            ["assistant", "Personal Assistant"],
            ["research", "Research Bot"],
          ].map(([id, name]) => ({
            id,
            name,
            title: "",
            roleDescription: "",
            avatarSeed: name,
            lastConversationAt: new Date(now).toISOString(),
          })),
          nextCursor: null,
        },
      });
    if (path === `${ORGANIZATION}/people/me/bot-attention`)
      return route.fulfill({
        json: { attention: [], lastPingId: null, nextCursor: null },
      });
    return route.fulfill({ status: 404, json: { detail: "Not found." } });
  });
  await page.goto(`${ORIGIN}/?${new URLSearchParams({ theme, view })}`);
  if (width < 768)
    await page.getByRole("button", { name: "Show sidebar" }).click();
  await page.getByText("Conversation 0:").first().waitFor();
  await page.evaluate(() => document.fonts.ready);
  return { page, server };
}

/** The Conversations panel's scroller. */
function scroller(page: Page) {
  return page.locator('[data-sidebar="content"]').filter({
    has: page.getByRole("searchbox", { name: "Search conversations" }),
  });
}

/** Rows of conversations drawn in the page right now. */
async function rowsDrawn(page: Page): Promise<number> {
  return scroller(page).locator('a[href^="/channel/"]').count();
}

/** The conversations whose rows are in sight, top to bottom, by their number. */
async function inSight(page: Page): Promise<string[]> {
  return scroller(page).evaluate((root) => {
    const box = root.getBoundingClientRect();
    return [...root.querySelectorAll<HTMLElement>('a[href^="/channel/"]')]
      .filter((row) => {
        const at = row.getBoundingClientRect();
        return at.bottom > box.top && at.top < box.bottom;
      })
      .sort(
        (a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top,
      )
      .map((row) => row.getAttribute("href")?.split("/").pop() ?? "");
  });
}

/** Scroll the roster down until `depth` conversations have been loaded. */
async function scrollDown(page: Page, server: Server, depth: number) {
  const deadline = Date.now() + 90_000;
  for (;;) {
    const held = await page.evaluate(() => window.rosterHeld?.());
    if (!held) throw new Error("the fixture says nothing of the roster");
    if (held.firstOffset + held.rows >= depth) return;
    if (Date.now() > deadline) {
      const seen = await scroller(page).evaluate((root) => ({
        top: root.scrollTop,
        height: root.scrollHeight,
        client: root.clientHeight,
        buttons: [...root.querySelectorAll("button")].map(
          (button) => button.textContent,
        ),
        alerts: [...root.querySelectorAll('[role="alert"]')].map(
          (alert) => alert.textContent,
        ),
        lines: [...root.querySelectorAll<HTMLElement>("[data-index]")]
          .slice(0, 6)
          .map((line) => line.getBoundingClientRect().height),
      }));
      throw new Error(
        `scrolled for 90s and loaded ${held.firstOffset + held.rows} of ${depth}: ${JSON.stringify({ held, seen, reads: server.reads.length })}`,
      );
    }
    const read = nextRead(server, 5_000);
    await scroller(page).evaluate((root) => {
      root.scrollTop = root.scrollHeight;
    });
    // The page the scroll asked for, read; then its rows drawn, before scrolling on.
    await read;
    await page.evaluate(
      () =>
        new Promise((done) =>
          requestAnimationFrame(() => requestAnimationFrame(done)),
        ),
    );
  }
}

async function shot(page: Page, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await still(page);
  await page.screenshot({
    path: join(shots, `sidebar-long-roster-${name}.png`),
  });
}

describe.skipIf(!asked)("a sidebar with thousands of conversations", () => {
  for (const theme of ["light", "dark"] as const)
    test(`scrolled thousands deep it draws only the rows in sight, holds at most its bound of pages, and goes back to the top in one read (${theme})`, async () => {
      for (const [engine, browser] of engines) {
        const { page, server } = await open(browser, { total: 10_000, theme });
        const name = `${engine}-${theme}`;
        try {
          // Pinned first, under their label, then Recents.
          const labels = await scroller(page)
            .locator('[data-sidebar="group-label"]')
            .allInnerTexts();
          expect(labels).toEqual(["Pinned", "Recents"]);
          expect((await inSight(page)).slice(0, 4)).toEqual([
            "p0",
            "p1",
            "p2",
            "c0",
          ]);
          await shot(page, `${name}-10000-top`);

          // Past the thousand held, so the top is let go of.
          await scrollDown(page, server, 1_200);
          await still(page);
          // What is in sight is the end of what was loaded, in order, with nothing missing.
          const deep = await inSight(page);
          expect(deep.length).toBeGreaterThan(5);
          const numbers = deep.map((id) => Number(id.slice(1)));
          expect(numbers[0]).toBeGreaterThan(1_100);
          expect(numbers).toEqual(
            numbers.map((_, at) => (numbers[0] ?? 0) + at),
          );
          // Only the rows in sight, and a few either side, are in the page.
          expect(await rowsDrawn(page)).toBeLessThan(80);
          // At most the bound of pages is held: the top ones were let go of.
          const held = await page.evaluate(() => window.rosterHeld?.());
          expect(held?.pages).toBeLessThanOrEqual(MAX_PAGES);
          expect(held?.firstOffset).toBeGreaterThan(0);
          await shot(page, `${name}-10000-deep`);

          // Back to the top: the newest conversations again, in one read, not one per page.
          const readsBefore = server.reads.length;
          await scroller(page).evaluate((root) => {
            root.scrollTop = 0;
          });
          await page.waitForFunction(
            () =>
              document.querySelector('a[href="/channel/p0"]') !== null &&
              document.querySelector('a[href="/channel/c0"]') !== null,
            undefined,
            { timeout: 10_000 },
          );
          expect(server.reads.slice(readsBefore)).toEqual([""]);
          expect((await inSight(page)).slice(0, 4)).toEqual([
            "p0",
            "p1",
            "p2",
            "c0",
          ]);
          await shot(page, `${name}-10000-back-to-top`);
          noPageErrors(server);
        } finally {
          await page.close();
        }
      }
    }, 240_000);

  test("scrolled back up a little from far down, the pages let go of come back where they were", async () => {
    for (const [, browser] of engines) {
      const { page, server } = await open(browser, { total: 10_000 });
      try {
        await scrollDown(page, server, 1_150);
        const held = await page.evaluate(() => window.rosterHeld?.());
        const firstHeld = held?.firstOffset ?? 0;
        expect(firstHeld).toBeGreaterThan(0);
        /*
         * Back up, a little at a time, as a person scrolls, until the conversation just above the
         * first one held (three pinned come before the rest) is drawn: its page was let go of, and
         * is read again, from the page that led to it, as it comes near.
         */
        const above = `c${firstHeld - 3 - 1}`;
        const readsBefore = server.reads.length;
        const reached = await scroller(page).evaluate(async (root, id) => {
          const drawn = () =>
            root.querySelector(`a[href="/channel/${id}"]`) !== null;
          for (
            let step = 0;
            step < 400 && !drawn() && root.scrollTop > 0;
            step++
          ) {
            root.scrollTop -= 200;
            await new Promise((done) => requestAnimationFrame(done));
            await new Promise((done) => setTimeout(done, 30));
          }
          return drawn();
        }, above);
        expect(reached).toBe(true);
        const again = server.reads.slice(readsBefore);
        expect(again.length).toBeGreaterThan(0);
        expect(again).not.toContain("");
        const ids = (await inSight(page)).map((id) => Number(id.slice(1)));
        expect(ids).toEqual(ids.map((_, at) => (ids[0] ?? 0) + at));
        noPageErrors(server);
      } finally {
        await page.close();
      }
    }
  }, 240_000);

  test("Tab moves through the rows past the ones first drawn, and focus is never dropped", async () => {
    for (const [engine, browser] of engines) {
      // Safari moves between links on Option-Tab, as WebKit does here; Tab alone skips them.
      const tab = engine === "webkit" ? "Alt+Tab" : "Tab";
      const { page, server } = await open(browser, { total: 1_000 });
      try {
        // Long enough to be virtualized: a second page.
        await scrollDown(page, server, 100);
        await scroller(page).evaluate((root) => {
          root.scrollTop = 0;
        });
        await page.locator('a[href="/channel/p0"]').focus();
        for (let press = 0; press < 90; press++) {
          await page.keyboard.press(tab);
          const focus = await page.evaluate(
            () =>
              document.activeElement?.getAttribute("href") ??
              `${document.activeElement?.tagName}.${document.activeElement?.className}`,
          );
          expect(`${press}:${focus}`).toMatch(/^\d+:\/channel\/[pc]\d+$/);
        }
        // p1, p2, then c0 onwards: the ninetieth press is on c87, far past the rows first drawn.
        const last = await page.evaluate(
          () => document.activeElement?.getAttribute("href") ?? "",
        );
        expect(last).toBe("/channel/c87");
        noPageErrors(server);
      } finally {
        await page.close();
      }
    }
  }, 240_000);

  /*
   * THE LONG LIST LOOKS AS THE SHORT ONE DOES. Found merging main into the redesigned sidebar: the
   * virtualized roster laid its lines out to the old look (8px in from the panel's gutter, 1px
   * apart, its labels and placeholders with the old padding and a 20px orb), while the rows drawn in
   * full are in the gutter, 4px apart, 36px tall with a 24px orb. Once a second page loaded, every
   * row moved. So the top of a long roster, drawn virtualized, must sit where the top of a short one,
   * drawn in full, does: each label and row in the same place, at the same size. And a placeholder
   * for a page let go of is the size of the row it stands for, so nothing moves when it is read again.
   */
  for (const view of ["compact", "detailed"] as const)
    test(`drawn virtualized, the roster's lines sit where they do drawn in full, and a placeholder is a row's size (${view})`, async () => {
      /** The roster's first lines, labels and rows, where they sit in the scroller and how big. */
      const layout = (page: Page) =>
        scroller(page).evaluate((root) => {
          const box = root.getBoundingClientRect();
          return [
            ...root.querySelectorAll<HTMLElement>(
              '[data-sidebar="group-label"], a[href^="/channel/"]',
            ),
          ]
            .map((line) => {
              const at = line.getBoundingClientRect();
              return {
                line:
                  line.getAttribute("href") ?? line.textContent?.trim() ?? "",
                top: Math.round(at.top - box.top + root.scrollTop),
                left: Math.round(at.left - box.left),
                width: Math.round(at.width),
                height: Math.round(at.height),
              };
            })
            .sort((a, b) => a.top - b.top)
            .slice(0, 12);
        });
      for (const [engine, browser] of engines) {
        const short = await open(browser, { total: 50, view });
        let full: Awaited<ReturnType<typeof layout>> = [];
        try {
          await still(short.page);
          full = await layout(short.page);
          await shot(short.page, `${engine}-${view}-50-drawn-in-full`);
        } finally {
          await short.page.close();
        }
        expect(full.map((one) => one.line).slice(0, 5)).toEqual([
          "Pinned",
          "/channel/p0",
          "/channel/p1",
          "/channel/p2",
          "Recents",
        ]);

        const { page, server } = await open(browser, { total: 10_000, view });
        try {
          // A second page: drawn virtualized from here, with the top still held.
          await scrollDown(page, server, 100);
          await scroller(page).evaluate((root) => {
            root.scrollTop = 0;
          });
          await still(page);
          const lines = await layout(page);
          await shot(page, `${engine}-${view}-10000-virtualized`);
          expect({ engine, lines }).toEqual({
            engine,
            lines: full,
          });

          // Past the pages held, so the top is let go of and its rows are placeholders.
          await scrollDown(page, server, 1_050);
          // The first placeholder drawn, measured the moment it is in the page: in sight, its page
          // is read again at once and it goes.
          const placeholder = await scroller(page).evaluate(async (root) => {
            const measure = () => {
              const gap = root.querySelector<HTMLElement>(
                '[data-slot="roster-gap"]',
              );
              if (!gap) return null;
              const box = root.getBoundingClientRect();
              const at = gap.getBoundingClientRect();
              return {
                left: Math.round(at.left - box.left),
                width: Math.round(at.width),
                height: Math.round(at.height),
              };
            };
            const seen = new Promise<ReturnType<typeof measure>>((done) => {
              const observer = new MutationObserver(() => {
                const found = measure();
                if (!found) return;
                observer.disconnect();
                done(found);
              });
              observer.observe(root, { childList: true, subtree: true });
              setTimeout(() => {
                observer.disconnect();
                done(null);
              }, 20_000);
            });
            for (let step = 0; step < 400 && root.scrollTop > 0; step++) {
              if (measure()) break;
              root.scrollTop -= 400;
              await new Promise((done) => requestAnimationFrame(done));
            }
            return measure() ?? seen;
          });
          const row = full.find((one) => one.line === "/channel/c0");
          expect(row).toBeDefined();
          expect({ engine, placeholder }).toEqual({
            engine,
            placeholder: row
              ? { left: row.left, width: row.width, height: row.height }
              : null,
          });
          noPageErrors(server);
        } finally {
          await page.close();
        }
      }
    }, 240_000);

  /*
   * A PINNED ROW'S AGE ENDS WHERE EVERY OTHER ROW'S DOES. Reported with a screenshot: the pin sat in
   * the row's line after the age, so a pinned row's age stood a pin's width left of the others' and
   * the column of ages had a step in it. The design hangs the pin on the row's top-right corner, half
   * outside it: a 16px place 6px above the row and 5.5px past its right edge. Measured in the real
   * panel: every row's age ends at the same distance from its row's right edge, and a pinned row's pin
   * is on its corner, whole: nothing that clips what it paints cuts it (the row's link clips to its
   * own box, `content-visibility`, so a pin inside the link would be cut).
   *
   * An imported conversation's mark (#3210) came after the age, which put the same step back: it
   * stands before the age, so an imported row's age ends in the column too.
   */
  for (const view of ["compact", "detailed"] as const)
    test(`a pinned row's pin hangs on its corner, and every row's age ends in one column (${view})`, async () => {
      for (const [engine, browser] of engines) {
        const { page, server } = await open(browser, { total: 50, view });
        try {
          await still(page);
          await shot(page, `${engine}-${view}-pins`);
          const rows = await scroller(page).evaluate((root) => {
            const half = (n: number) => Math.round(n * 2) / 2;
            /** Whether an ancestor that clips what it paints cuts this box. */
            const cut = (element: HTMLElement) => {
              const at = element.getBoundingClientRect();
              for (
                let up = element.parentElement;
                up && up !== document.body;
                up = up.parentElement
              ) {
                const style = getComputedStyle(up);
                const clips =
                  style.overflowX !== "visible" ||
                  style.overflowY !== "visible" ||
                  style.contentVisibility === "auto" ||
                  /paint|strict|content/.test(style.contain);
                if (!clips) continue;
                const box = up.getBoundingClientRect();
                if (
                  at.left < box.left ||
                  at.right > box.right ||
                  at.top < box.top ||
                  at.bottom > box.bottom
                )
                  return true;
              }
              return false;
            };
            return [
              ...root.querySelectorAll<HTMLElement>('a[href^="/channel/"]'),
            ]
              .slice(0, 8)
              .map((row) => {
                const box = row.getBoundingClientRect();
                const age = row
                  .querySelector('[data-slot="last-used"]')
                  ?.getBoundingClientRect();
                const mark = row
                  .querySelector('[data-slot="imported-from"]')
                  ?.getBoundingClientRect();
                const pin = row.parentElement?.querySelector<HTMLElement>(
                  ':scope > [data-slot="pinned"]',
                );
                const at = pin?.getBoundingClientRect();
                return {
                  row: row.getAttribute("href") ?? "",
                  ageFromEdge: age ? half(box.right - age.right) : null,
                  markBeforeAge: mark && age ? mark.right <= age.left : null,
                  pin:
                    pin && at
                      ? {
                          above: half(box.top - at.top),
                          past: half(at.right - box.right),
                          size: half(at.width),
                          cut: cut(pin),
                        }
                      : null,
                };
              });
          });
          expect(rows.map((one) => one.row).slice(0, 4)).toEqual([
            "/channel/p0",
            "/channel/p1",
            "/channel/p2",
            "/channel/c0",
          ]);
          const edge = rows[0]?.ageFromEdge;
          expect(edge).not.toBeNull();
          expect({ engine, rows }).toEqual({
            engine,
            rows: rows.map((one) => ({
              row: one.row,
              ageFromEdge: edge ?? null,
              markBeforeAge:
                one.row === "/channel/p1" || one.row === "/channel/c1"
                  ? true
                  : null,
              pin: one.row.startsWith("/channel/p")
                ? { above: 6, past: 5.5, size: 16, cut: false }
                : null,
            })),
          });
          noPageErrors(server);
        } finally {
          await page.close();
        }
      }
    }, 240_000);

  /*
   * THE ROW UNDER THE POINTER TAKES THE OPEN ROW'S TINT, ALL OF IT. The design fills a hovered row
   * with `sidebar-accent`, the fill of the open conversation; the panel drew half of it, which read
   * as almost nothing. Measured in the real panel, light and dark: the hovered row's fill is the
   * token itself, as this engine resolves it.
   */
  test("the row under the pointer is filled with the whole of the sidebar's accent", async () => {
    for (const [engine, browser] of engines)
      for (const theme of ["light", "dark"] as const) {
        const { page, server } = await open(browser, { total: 50, theme });
        try {
          await still(page);
          const row = page.locator('a[href="/channel/c1"]');
          const at = await row.boundingBox();
          await page.mouse.move(
            (at?.x ?? 0) + (at?.width ?? 0) / 2,
            (at?.y ?? 0) + (at?.height ?? 0) / 2,
            { steps: 4 },
          );
          await still(page);
          const fills = await row.evaluate((element) => {
            const probe = document.createElement("span");
            probe.style.backgroundColor = "var(--sidebar-accent)";
            document.body.append(probe);
            const accent = getComputedStyle(probe).backgroundColor;
            probe.remove();
            return { row: getComputedStyle(element).backgroundColor, accent };
          });
          expect({ engine, theme, fill: fills.row }).toEqual({
            engine,
            theme,
            fill: fills.accent,
          });
          noPageErrors(server);
        } finally {
          await page.close();
        }
      }
  }, 240_000);

  // The screens a person sees, for the eye: short and long, deep, pinned, search, light and dark,
  // two lines a row, and the phone's sheet. Saved only with OPENBOT_APP_SHOTS.
  test.skipIf(!shots)(
    "the screens, for the eye",
    async () => {
      for (const [engine, browser] of engines) {
        for (const theme of ["light", "dark"] as const) {
          const name = `${engine}-${theme}`;
          for (const total of [50, 1_000]) {
            const { page, server } = await open(browser, { total, theme });
            await shot(page, `${name}-${total}-top`);
            if (total === 1_000) {
              await scrollDown(page, server, 1_000);
              await scroller(page).evaluate((root) => {
                root.scrollTop = root.scrollHeight;
              });
              await shot(page, `${name}-1000-bottom`);
              // Back at the top, drawn virtualized now: it must look as the top drawn in full did.
              await scroller(page).evaluate((root) => {
                root.scrollTop = 0;
              });
              await shot(page, `${name}-1000-top-after-scrolling`);
            }
            await page.close();
          }
          const detailed = await open(browser, {
            total: 10_000,
            theme,
            view: "detailed",
          });
          await scrollDown(detailed.page, detailed.server, 400);
          await shot(detailed.page, `${name}-10000-detailed-scrolled`);
          await detailed.page.close();

          const search = await open(browser, { total: 10_000, theme });
          await search.page
            .getByRole("searchbox", { name: "Search conversations" })
            .fill("board meeting");
          // The server's answer drawn: a match, not the roster's first row or "Searching…".
          await search.page
            .getByRole("link", { name: /Conversation 1: Prepare notes/ })
            .waitFor();
          await shot(search.page, `${name}-10000-search`);
          await search.page.close();

          const phone = await open(browser, {
            total: 10_000,
            theme,
            width: 390,
          });
          await scrollDown(phone.page, phone.server, 300);
          await shot(phone.page, `${name}-10000-phone-scrolled`);
          await phone.page.close();
        }
      }
    },
    600_000,
  );
});
