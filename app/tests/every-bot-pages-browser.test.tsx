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

/**
 * The page's sticky search, once the page has scrolled under it: whether its face hides what is under
 * it (a solid fill, or see-through glass only with a blur), and whatever of the page's lists shows
 * above it or at its edges. A short window, so there is always something under it.
 */
async function underTheSearch(page: Page, size: Size) {
  await page.setViewportSize({ width: size.width, height: 480 });
  await page.evaluate(() => {
    const scroller = document.querySelector(
      ".redesign-page [data-slot=page-scroll]",
    );
    if (scroller) scroller.scrollTop = scroller.scrollHeight;
  });
  await still(page);
  return page.evaluate(() => {
    const head = document.querySelector<HTMLElement>("[data-sticky-head]");
    const scroller = document.querySelector(
      ".redesign-page [data-slot=page-scroll]",
    );
    if (!head || !scroller) return { head: false };
    const style = getComputedStyle(head);
    const alpha = (() => {
      const probe = document.createElement("canvas").getContext("2d");
      if (!probe) return 1;
      probe.fillStyle = style.backgroundColor;
      probe.fillRect(0, 0, 1, 1);
      return probe.getImageData(0, 0, 1, 1).data[3] / 255;
    })();
    const blurred =
      style.backdropFilter.includes("blur") ||
      (
        style as CSSStyleDeclaration & { webkitBackdropFilter?: string }
      ).webkitBackdropFilter?.includes("blur") === true;
    const bar = head.getBoundingClientRect();
    const view = scroller.getBoundingClientRect();
    // Anything of a list that is hit, on the strip between the page's top and the bar, and along
    // the bar's own top and bottom lines from one side of the page to the other.
    const seen = new Set<string>();
    const lines = [bar.top + 1, bar.bottom - 1];
    for (let y = view.top + 1; y < bar.top; y += 2) lines.push(y);
    for (const y of lines)
      for (let x = view.left + 1; x < view.right - 1; x += 6) {
        const hit = document.elementFromPoint(x, y);
        if (!hit || head.contains(hit)) continue;
        const list = hit.closest(
          "[data-slot=page-rows], [data-slot=page-section]",
        );
        if (list)
          seen.add(
            hit.closest("[data-row]")?.getAttribute("data-row") ?? hit.tagName,
          );
      }
    return {
      head: true,
      stuck: Math.abs(bar.top - view.top) < 1,
      hides: alpha === 1 || blurred,
      through: [...seen],
    };
  });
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

            // Scrolled, the search stays at the top with a face that hides what passes under it,
            // and nothing of the list shows above it or beside it.
            expect(await underTheSearch(page, size)).toEqual({
              head: true,
              stuck: true,
              hides: true,
              through: [],
            });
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
