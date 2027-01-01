import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";
import { launchBrowserEngines, selectedEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";

/**
 * Every Bot's Memory and Skills, in the new design, are Settings' pages: opened from Settings →
 * Every Bot they stay in Settings' frame, Every Bot lit in its navigation, with a Back to Every Bot,
 * under the design's titles (scenes memory and skills). Each ends with By Bot: every one of the
 * person's Bots with how many facts, or skills, it has, as that Bot's own page lists them. Skills
 * starts with Teach a Bot, which opens today's Teach a Bot. They used to leave Settings for the chat's
 * frame, Skills under a "Plugins" title, with no By Bot and no Teach a Bot.
 *
 * The whole app on its real route tree (every-bot-pages.fixture.tsx), in a real browser, at a
 * desktop's width and a phone's, light and dark:
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/every-bot-pages-browser.test.tsx
 *
 * Chromium by default; OPENBOT_APP_ENGINES=chromium,webkit for both. With OPENBOT_APP_SHOTS=<dir>
 * each page is saved as <scene>-<engine>-<theme>-<width>.png.
 *
 * The design's measures (the handoff's geometry.js and its settings stylesheet), copied here:
 * - #settingsScroll: 1064 wide at 1440 with 188px each side, so the rows' column is 688px.
 * - .setItem: a row at least 44px high; with a line under its title (.setSub), at least 60.
 * - .wsSuffix: a row's value is 13px.
 * - By Bot's orb: botMark(b, 'idle', 22), 22px.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";
const WIDE = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const THEMES = ["light", "dark"] as const;
type Theme = (typeof THEMES)[number];
type Size = typeof WIDE;

const COLUMN = 688;
const ROW = 44;
const ROW_WITH_LINE = 60;
const VALUE_SIZE = "13px";
const ORB = 22;

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "every-bot-pages.fixture.tsx")],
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

/** Every class the app's source could draw, as the app's build scans it. */
async function appClasses(): Promise<string[]> {
  // Not split on single quotes or brackets: an arbitrary variant holds them.
  const between = /[\s"`]+/;
  const words = new Set<string>();
  for await (const file of new Bun.Glob("**/*.{ts,tsx}").scan(join(APP, "src")))
    for (const word of readFileSync(join(APP, "src", file), "utf8").split(
      between,
    ))
      if (word) words.add(word);
  return [...words];
}

const browsers: [string, Browser][] = [];
let script: string;
let css: string;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  css = await stylesheet(await appClasses());
  await launchBrowserEngines(
    await import("playwright-core"),
    process.env.OPENBOT_APP_ENGINES,
    browsers,
  );
}, 180_000);

afterAll(async () => {
  for (const [, browser] of browsers) await browser.close();
}, BROWSER_TEARDOWN_MS);

/** A fresh load of the app at `path`. */
async function open(
  engine: string,
  size: Size,
  theme: Theme,
  path: string,
): Promise<Page> {
  const browser = browsers.find(([name]) => name === engine)?.[1];
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: size,
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, (route) => {
    const where = new URL(route.request().url()).pathname;
    if (where === "/app.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    if (where === "/app.css")
      return route.fulfill({ contentType: "text/css", body: css });
    const font = join(inter, where.split("/").pop() ?? "");
    if (where.includes("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (where.includes(".")) return route.fulfill({ status: 404, body: "" });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}${path}`, { waitUntil: "domcontentloaded" });
  // The new design is drawn once the server has said it offers it; today's frame until then.
  await page.locator("html[data-redesign]").waitFor({ state: "attached" });
  return page;
}

async function picture(page: Page, name: string) {
  if (!shots) return;
  await page.evaluate(() => document.fonts.ready);
  await still(page);
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${name}.png`) });
  // The page scrolls inside the frame, so By Bot gets a picture of its own.
  await page.locator("#by-bot").scrollIntoViewIfNeeded();
  await still(page);
  await page.screenshot({ path: join(shots, `${name}-by-bot.png`) });
}

/** The Back a person sees (a desktop's and a phone's are separate links). */
function visibleBack(page: Page) {
  return page.locator(".settings-back:visible").first();
}

/**
 * Drawn in Settings' frame under `title`: no Plugins tabs, the Back to Every Bot, and (on a desktop)
 * the navigation with Every Bot lit.
 */
async function inEveryBot(page: Page, title: string, phone: boolean) {
  const heading = page.locator(".redesign-page [data-slot=page-title]");
  await expectSettled(() => heading.first().innerText()).toBe(title);
  await expectSettled(() =>
    page.locator("nav[aria-label=Plugins]").count(),
  ).toBe(0);
  await expectSettled(() => visibleBack(page).getAttribute("href")).toBe(
    "/settings/every-bot",
  );
  if (!phone)
    await expectSettled(() =>
      page
        .locator("nav[aria-label=Settings] [aria-current=page]")
        .first()
        .getAttribute("data-section"),
    ).toBe("every-bot");
}

/** Each By Bot row: which Bot (its `data-row`), where it opens, its value, and its orb's size. */
async function byBot(page: Page) {
  return page.evaluate(() =>
    [
      ...document.querySelectorAll(
        "#by-bot [data-slot=item][data-row^=by-bot-]",
      ),
    ].map((row) => {
      const orb = row.querySelector("[data-slot=item-media] > *");
      return {
        bot: row.getAttribute("data-row"),
        href: row.getAttribute("href"),
        value: row.querySelector("[data-slot=item-value]")?.textContent ?? null,
        orb: orb ? Math.round(orb.getBoundingClientRect().width) : null,
      };
    }),
  );
}

/** What a person would see wrong anywhere: sideways scroll, or a control cut off at the edge. */
async function broken(page: Page) {
  return page.evaluate(() => ({
    sideways: document.documentElement.scrollWidth > innerWidth,
    cut: [...document.querySelectorAll("button, a")]
      .filter((control) => {
        // Not what a person sees: a shut panel's controls, inert and clipped to nothing.
        if (control.closest("[inert]")) return false;
        const rect = control.getBoundingClientRect();
        return (
          rect.width > 0 && (rect.left < -0.5 || rect.right > innerWidth + 0.5)
        );
      })
      .map(
        (control) =>
          control.textContent?.trim() ||
          control.getAttribute("aria-label") ||
          `${control.tagName}.${control.className}`,
      ),
  }));
}

/** The design's measures, held on the page as drawn. */
async function holdsTheDesign(page: Page, phone: boolean) {
  expect(await broken(page)).toEqual({ sideways: false, cut: [] });
  if (!phone) {
    const body = await page
      .locator("[data-slot=page-body]")
      .evaluate((element) => element.getBoundingClientRect().width);
    expect(body).toBe(COLUMN);
  }
  const rows = await page.evaluate(() =>
    [
      ...document.querySelectorAll(
        "#by-bot [data-slot=item], [data-row=teach], [data-row=add-fact], [data-row=import-facts], [data-row=new-skill], [data-row=upload-skill], [data-row=fact], [data-row=skill]",
      ),
    ].map((row) => {
      const value = row.querySelector("[data-slot=item-value]");
      return {
        height: row.getBoundingClientRect().height,
        sub: row.querySelector("[data-slot=item-description]") !== null,
        valueSize: value ? getComputedStyle(value).fontSize : null,
      };
    }),
  );
  expect(rows.length).toBeGreaterThan(0);
  for (const row of rows) {
    expect(row.height).toBeGreaterThanOrEqual(row.sub ? ROW_WITH_LINE : ROW);
    if (row.valueSize !== null) expect(row.valueSize).toBe(VALUE_SIZE);
  }
  for (const row of await byBot(page)) expect(row.orb).toBe(ORB);
}

/**
 * The page's rows in order, by what each is (`data-row`, By Bot's folded to one), and its sections'
 * titles in order.
 */
async function outline(page: Page) {
  return page.evaluate(() => {
    const body = document.querySelector(".redesign-page [data-slot=page-body]");
    const rows = [...(body?.querySelectorAll("[data-row]") ?? [])]
      .map((row) => row.getAttribute("data-row") ?? "")
      .map((row) => (row.startsWith("by-bot-") ? "by-bot" : row))
      .filter((row, index, all) => row !== all[index - 1]);
    const sections = [
      ...(body?.querySelectorAll("[data-slot=page-section-title]") ?? []),
    ].map((title) => title.textContent?.trim() ?? "");
    return { rows, sections };
  });
}

/** Whether two rows are drawn in one card: the second's list follows straight on from the first's. */
async function oneCard(page: Page, first: string, second: string) {
  return page.evaluate(
    ([a, b]) => {
      const card = (row: string) =>
        document
          .querySelector(`[data-row=${row}]`)
          ?.closest("[data-slot=page-rows]");
      const one = card(a);
      const two = card(b);
      return !!one && !!two && (one === two || one.nextElementSibling === two);
    },
    [first, second],
  );
}

/** How far a pixel moved, per row of a picture: the largest change of any channel in the row. */
async function rowChanges(
  page: Page,
  before: Buffer,
  after: Buffer,
): Promise<number[]> {
  return page.evaluate(
    async ([a, b]) => {
      const pixels = async (data: string) => {
        const image = new Image();
        image.src = `data:image/png;base64,${data}`;
        await image.decode();
        const canvas = document.createElement("canvas");
        canvas.width = image.width;
        canvas.height = image.height;
        const context = canvas.getContext("2d");
        if (!context) throw new Error("no canvas");
        context.drawImage(image, 0, 0);
        return context.getImageData(0, 0, image.width, image.height);
      };
      const one = await pixels(a);
      const two = await pixels(b);
      const rows: number[] = [];
      for (let y = 0; y < one.height; y++) {
        let most = 0;
        for (let x = 0; x < one.width; x++)
          for (let channel = 0; channel < 3; channel++) {
            const at = (y * one.width + x) * 4 + channel;
            most = Math.max(most, Math.abs(one.data[at] - two.data[at]));
          }
        rows.push(most);
      }
      return rows;
    },
    [before.toString("base64"), after.toString("base64")],
  );
}

/**
 * The page's sticky search, once a line of the list has scrolled half under it (the report: the
 * line behind the search read through at its foot). The line's top few pixels go under the bar,
 * the rest sits at its foot. The same strip is pictured with the line and with the line hidden, so
 * what changes is the line alone, whatever the face is drawn in:
 *
 * - `inBar`: the most the line changes any row of the bar (none: it doesn't read through);
 * - `atFoot`: the most it changes the first 3 rows under the bar (a cut line is at full strength
 *   there; the design fades what passes under an edge in over 12px, as its reading panel does);
 * - `below`: the most it changes rows 8 to 12 under the bar, where the line is drawn, so the check
 *   knows the line is really there.
 *
 * A short window, so the page always scrolls.
 */
async function underTheSearch(page: Page, size: Size) {
  await page.setViewportSize({ width: size.width, height: 480 });
  // Teach a Bot's line, near the top, so the page can always scroll it up to the bar.
  const line = page.getByText("Show a Bot a task once in your browser.", {
    exact: true,
  });
  const scroll = (by: number) =>
    page.evaluate((top) => {
      const scroller = document.querySelector(
        ".redesign-page [data-slot=page-scroll]",
      );
      if (scroller) scroller.scrollTop = top;
    }, by);
  const where = () =>
    page.evaluate(() => {
      const scroller = document.querySelector(
        ".redesign-page [data-slot=page-scroll]",
      );
      const head = document.querySelector("[data-sticky-head]");
      const text = [...document.querySelectorAll("p, div, span")].find(
        (element) =>
          element.childElementCount === 0 &&
          element.textContent === "Show a Bot a task once in your browser.",
      );
      if (!scroller || !head || !text) return null;
      const view = scroller.getBoundingClientRect();
      const bar = head.getBoundingClientRect();
      return {
        scrollTop: scroller.scrollTop,
        stuck: Math.abs(bar.top - view.top) < 1,
        bar: {
          left: bar.left,
          top: bar.top,
          width: bar.width,
          bottom: bar.bottom,
        },
        line: text.getBoundingClientRect().top,
      };
    });
  // Stick the bar, then put the line's top 4px under its foot.
  await scroll(40);
  await still(page);
  const first = await where();
  if (!first) return null;
  await scroll(first.scrollTop + first.line - (first.bar.bottom - 4));
  await still(page);
  const placed = await where();
  if (!placed) return null;
  const clip = {
    x: Math.round(placed.bar.left),
    y: Math.round(placed.bar.top),
    width: Math.round(placed.bar.width),
    height: Math.round(placed.bar.bottom - placed.bar.top) + 16,
  };
  const withLine = await page.screenshot({ clip });
  await line.evaluate((element: HTMLElement) => {
    element.style.visibility = "hidden";
  });
  await still(page);
  const without = await page.screenshot({ clip });
  await line.evaluate((element: HTMLElement) => {
    element.style.visibility = "";
  });
  const rows = await rowChanges(page, withLine, without);
  const foot = Math.round(placed.bar.bottom - placed.bar.top);
  const most = (from: number, to: number) =>
    Math.max(0, ...rows.slice(from, to));
  return {
    stuck: placed.stuck,
    // Where the line's top ended up against the bar's foot: about -4 when placed as asked.
    placed: Math.round(placed.line - placed.bar.bottom),
    inBar: most(0, foot),
    atFoot: most(foot, foot + 3),
    below: most(foot + 8, foot + 13),
  };
}

/** Settings, then Every Bot: the rail's gear and the navigation, or the Account tab and its list. */
async function toEveryBot(page: Page, phone: boolean) {
  const settings = phone
    ? page.locator("[data-phone-tabs-dock]").getByText("Account")
    : page.getByRole("link", { name: "Global settings", exact: true });
  await settings.first().click();
  await page.waitForURL(`${ORIGIN}/settings`);
  const everyBot = phone
    ? page.locator('[data-slot=page-body] a[href="/settings/every-bot"]')
    : page.locator("nav[aria-label=Settings] [data-section=every-bot]");
  await everyBot.first().click();
  await page.waitForURL(`${ORIGIN}/settings/every-bot`);
}

describe.skipIf(!asked)("Every Bot's Memory and Skills in Settings", () => {
  for (const engine of selectedEngines(process.env.OPENBOT_APP_ENGINES))
    for (const size of [WIDE, PHONE]) {
      const phone = size.width === PHONE.width;

      test(`Settings, Every Bot, then Memory stays in Settings with By Bot, in ${engine}, ${size.width}px`, async () => {
        const page = await open(engine, size, "light", "/");
        try {
          await toEveryBot(page, phone);
          await page
            .locator('[data-slot=page-body] a[href="/memory"]')
            .first()
            .click();
          await page.waitForURL(`${ORIGIN}/memory`);
          await inEveryBot(page, "Memory", phone);
          // Every Bot, with the facts it holds of its own that count: Research's waiting and
          // paused ones are left out, as Research's own Memory page leaves them out. Not the Chief
          // of Staff, whose work is in the Inbox.
          await expectSettled(() =>
            byBot(page).then((rows) => rows.length),
          ).toBe(2);
          await expectSettled(() =>
            byBot(page).then((rows) =>
              rows.map(({ bot, href, value }) => ({ bot, href, value })),
            ),
          ).toEqual([
            {
              bot: "by-bot-research",
              href: "/bots/research/memory",
              value: "2 facts",
            },
            {
              bot: "by-bot-inbox",
              href: "/bots/inbox/memory",
              value: "1 fact",
            },
          ]);
          await still(page);
          await holdsTheDesign(page, phone);
          await picture(page, `memory-${engine}-light-${size.width}`);

          await visibleBack(page).click();
          await page.waitForURL(`${ORIGIN}/settings/every-bot`);
        } finally {
          await page.close();
        }
      }, 120_000);

      test(`Settings, Every Bot, then Skills stays in Settings with Teach a Bot and By Bot, in ${engine}, ${size.width}px`, async () => {
        const page = await open(engine, size, "light", "/");
        try {
          await toEveryBot(page, phone);
          await page
            .locator('[data-slot=page-body] a[href="/skills"]')
            .first()
            .click();
          await page.waitForURL(`${ORIGIN}/skills`);
          await inEveryBot(page, "Skills", phone);
          // Every Bot with the skills it has, the organization's and Tyler's alike. Not the Chief of
          // Staff.
          await expectSettled(() =>
            byBot(page).then((rows) =>
              rows.map(({ bot, href, value }) => ({ bot, href, value })),
            ),
          ).toEqual([
            {
              bot: "by-bot-research",
              href: "/bots/research/skills",
              value: "2",
            },
            { bot: "by-bot-inbox", href: "/bots/inbox/skills", value: "1" },
          ]);
          // Teach a Bot comes first on the page, before the skills.
          const teach = page.locator("[data-row=teach]");
          await expectSettled(() => teach.getAttribute("href")).toBe(
            "/browser",
          );
          await expectSettled(() =>
            page
              .locator("[data-slot=page-body] [data-slot=item]")
              .first()
              .getAttribute("data-row"),
          ).toBe("teach");
          await still(page);
          await holdsTheDesign(page, phone);
          await picture(page, `skills-${engine}-light-${size.width}`);

          // It opens today's Teach a Bot, which stays open (it sends you back to Skills where it
          // isn't offered).
          await teach.click();
          await page.waitForURL(`${ORIGIN}/browser`);
          await expectSettled(() =>
            page.locator("section[aria-label='Teach a Bot'], h1").count(),
          ).not.toBe(0);
          expect(new URL(page.url()).pathname).toBe("/browser");
        } finally {
          await page.close();
        }
      }, 120_000);

      for (const theme of THEMES) {
        test(`Memory adds and imports facts from rows under the facts, in ${engine}, ${theme}, ${size.width}px`, async () => {
          const page = await open(engine, size, theme, "/memory");
          try {
            await inEveryBot(page, "Memory", phone);
            // The design's order: the facts, Add fact and Import facts under them in the same card,
            // then By Bot. Today's search stays above the facts.
            await expectSettled(() => outline(page)).toEqual({
              rows: ["fact", "add-fact", "import-facts", "by-bot"],
              sections: ["By Bot"],
            });
            expect(await oneCard(page, "fact", "add-fact")).toBe(true);
            await expectSettled(() =>
              page.locator("[data-row=fact]").count(),
            ).toBe(6);
            await expectSettled(() =>
              page.getByRole("searchbox", { name: "Search memories" }).count(),
            ).toBe(1);
            // The header's Add fact button is gone: the one Add fact is the row.
            const add = page.getByRole("button", {
              name: "Add fact",
              exact: true,
            });
            await expectSettled(() => add.count()).toBe(1);
            await expectSettled(() => add.getAttribute("data-row")).toBe(
              "add-fact",
            );
            const importFacts = page.getByRole("link", {
              name: "Import facts",
              exact: true,
            });
            await expectSettled(() =>
              importFacts.getAttribute("data-row"),
            ).toBe("import-facts");
            await still(page);
            await holdsTheDesign(page, phone);
            await picture(page, `memory-rows-${engine}-${theme}-${size.width}`);

            // Add fact opens today's form.
            await add.click();
            const form = page.getByRole("dialog", { name: "Add fact" });
            await expectSettled(() => form.count()).toBe(1);
            await expectSettled(() =>
              form
                .getByRole("textbox", {
                  name: "Something you want your Bots to know",
                })
                .count(),
            ).toBe(1);
            await page.keyboard.press("Escape");
            await expectSettled(() => form.count()).toBe(0);

            // Import facts opens today's import page.
            await importFacts.click();
            await page.waitForURL(`${ORIGIN}/memory/import`);
          } finally {
            await page.close();
          }
        }, 120_000);

        test(`Skills lists Every Bot with New skill and Upload skill rows, in ${engine}, ${theme}, ${size.width}px`, async () => {
          const page = await open(engine, size, theme, "/skills");
          try {
            await inEveryBot(page, "Skills", phone);
            // The design's order: Teach a Bot, Every Bot (Tyler's skills, then New skill and
            // Upload skill in the same card), today's Learning (what OpenBot proposes, kept), the
            // organization's skills, then By Bot.
            await expectSettled(() => outline(page)).toEqual({
              rows: [
                "teach",
                "skill",
                "new-skill",
                "upload-skill",
                "skill",
                "by-bot",
              ],
              sections: [
                "Every Bot",
                "Learning",
                "Organization skills",
                "By Bot",
              ],
            });
            expect(await oneCard(page, "skill", "new-skill")).toBe(true);
            await expectSettled(() =>
              page.locator("[data-row=skill]").count(),
            ).toBe(3);
            await expectSettled(() =>
              page.getByRole("searchbox", { name: "Search skills" }).count(),
            ).toBe(1);
            // The toolbar's Add skill menu is gone: its two choices are the rows.
            await expectSettled(() =>
              page.getByRole("button", { name: /Add skill/ }).count(),
            ).toBe(0);
            const newSkill = page.getByRole("link", {
              name: "New skill",
              exact: true,
            });
            await expectSettled(() => newSkill.getAttribute("data-row")).toBe(
              "new-skill",
            );
            const upload = page.getByRole("button", {
              name: "Upload skill",
              exact: true,
            });
            await expectSettled(() => upload.getAttribute("data-row")).toBe(
              "upload-skill",
            );
            await still(page);
            await holdsTheDesign(page, phone);
            await picture(page, `skills-rows-${engine}-${theme}-${size.width}`);

            // Scrolled with a line half under it, the search stays at the top, the line doesn't
            // read through it, and the line fades in under its foot rather than being cut there.
            const under = await underTheSearch(page, size);
            console.log(`under the search, ${theme} ${size.width}:`, under);
            expect(under?.stuck).toBe(true);
            // Placed as asked, give or take WebKit's rounding of the scroll to whole pixels.
            expect(Math.abs((under?.placed ?? 0) + 4)).toBeLessThanOrEqual(1);
            expect(under?.below).toBeGreaterThanOrEqual(60);
            expect(under?.inBar).toBeLessThanOrEqual(10);
            expect(under?.atFoot).toBeLessThanOrEqual(72);
            if (shots)
              await page.screenshot({
                path: join(
                  shots,
                  `skills-scrolled-${engine}-${theme}-${size.width}.png`,
                ),
              });
            await page.setViewportSize(size);
            await page.evaluate(() => {
              const scroller = document.querySelector(
                ".redesign-page [data-slot=page-scroll]",
              );
              if (scroller) scroller.scrollTop = 0;
            });
            await still(page);

            // Upload skill opens today's file picker.
            const chooser = page.waitForEvent("filechooser");
            await upload.click();
            expect((await chooser).isMultiple()).toBe(false);

            // New skill opens today's form, over the list.
            await newSkill.click();
            await expectSettled(() => new URL(page.url()).search).toBe(
              "?new=true",
            );
            await expectSettled(() =>
              page.getByRole("heading", { name: "New skill" }).count(),
            ).not.toBe(0);
          } finally {
            await page.close();
          }
        }, 120_000);
      }

      for (const scene of ["memory", "skills"] as const)
        test(`${scene} holds the design in the dark, in ${engine}, ${size.width}px`, async () => {
          const page = await open(engine, size, "dark", `/${scene}`);
          try {
            await inEveryBot(
              page,
              scene === "memory" ? "Memory" : "Skills",
              phone,
            );
            await expectSettled(() =>
              byBot(page).then((rows) =>
                rows.every((row) => row.value !== null),
              ),
            ).toBe(true);
            // The Chief of Staff is in the Inbox, not By Bot.
            expect((await byBot(page)).map((row) => row.bot)).toEqual([
              "by-bot-research",
              "by-bot-inbox",
            ]);
            await still(page);
            await holdsTheDesign(page, phone);
            await picture(page, `${scene}-${engine}-dark-${size.width}`);
          } finally {
            await page.close();
          }
        }, 120_000);
    }
});
