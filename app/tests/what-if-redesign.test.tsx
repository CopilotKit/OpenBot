import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { marksPlugin } from "./marks-plugin";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import answers from "./what-if.fixture.json";

/**
 * Admin's What would happen in the new design: reached from Approvals, each part of the action a
 * pick list (the design's what-if scene) where today's page has chips, and the same answer today's
 * form gives for the same action. Approvals also ends with the design's Connector actions row, which
 * opens Connectors, where each action's limits are set.
 *
 * Drawn in a real browser from the app's own pages (what-if-redesign.fixture.tsx), in Settings'
 * frame, with the new design on. The what-if server answers as what-if.test.tsx's does (the same
 * captured answers). Measures are the design's what-if scene (#settingsScroll in geometry.js, the
 * rows from its settings stylesheet: `.setItem` 44px, a pressed row's name at 620, a 15px tick).
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/what-if-redesign.test.tsx
 *
 * Chromium by default. OPENBOT_APP_ENGINES=webkit for WebKit. With OPENBOT_APP_SHOTS=<dir> each
 * screen is saved as <scene>-<engine>-<theme>-<width>.png.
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
const WIDE = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const THEMES = ["light", "dark"] as const;
type Theme = (typeof THEMES)[number];
type Window = { width: number; height: number };

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "what-if-redesign.fixture.tsx")],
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

const browsers = new Map<string, Browser>();
let script: string;
let sheet: string | undefined;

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

/**
 * The page at `path`. The stylesheet is built once, from the classes every screen here draws (the
 * Approvals page and the what-if page with its popovers open), so a screen reached by a click has
 * its classes too.
 */
async function open(
  path: string,
  engine: string,
  theme: Theme,
  window: Window,
): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: window,
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, async (route) => {
    const at = new URL(route.request().url()).pathname;
    if (at === "/screens.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, at.split("/").pop() ?? "");
    if (at.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (at.startsWith("/api/"))
      return route.fulfill({ status: 404, json: { detail: "Not found." } });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/screens.js"></script></body></html>`,
    });
  });
  if (!sheet) sheet = await allClasses(browser);
  await page.goto(`${ORIGIN}${path}`);
  await page.locator("[data-slot=page-title]").first().waitFor();
  await page.addStyleTag({ content: sheet });
  await page.evaluate(() => document.fonts.ready);
  await still(page);
  return page;
}

/** Every class the screens here draw, with the pickers open, built into one stylesheet. */
async function allClasses(browser: Browser): Promise<string> {
  const page = await browser.newPage({ viewport: WIDE });
  try {
    await page.route(`${ORIGIN}/**`, (route) => {
      const at = new URL(route.request().url()).pathname;
      if (at === "/screens.js")
        return route.fulfill({ contentType: "text/javascript", body: script });
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="/screens.js"></script></body></html>`,
      });
    });
    const classes = new Set<string>();
    const gather = async () => {
      for (const name of await page.evaluate(() =>
        [...document.querySelectorAll("[class]")].flatMap((element) => [
          ...element.classList,
        ]),
      ))
        classes.add(name);
    };
    await page.goto(`${ORIGIN}/admin/approvals`);
    await page.locator("[data-row=what-if]").waitFor();
    await gather();
    await page.goto(`${ORIGIN}/admin/what-if`);
    await page.locator("[data-row=bot]").waitFor();
    await gather();
    await page.locator("[data-row=bot]").click();
    await page.getByRole("option").first().waitFor();
    await gather();
    return await stylesheet([...classes]);
  } finally {
    await page.close();
  }
}

/** What a person would see wrong anywhere: sideways scroll, or a control cut off at the edge. */
async function broken(page: Page) {
  return page.evaluate(() => ({
    sideways: document.documentElement.scrollWidth > innerWidth,
    cut: [...document.querySelectorAll("button, a")]
      .filter((control) => {
        const rect = control.getBoundingClientRect();
        return (
          rect.width > 0 && (rect.left < -0.5 || rect.right > innerWidth + 0.5)
        );
      })
      .map((control) => control.textContent?.trim() || control.tagName),
  }));
}

/** An element's box and the type it draws. */
async function look(page: Page, selector: string) {
  return page
    .locator(selector)
    .first()
    .evaluate((element) => {
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      const round = (value: number) => Math.round(value * 10) / 10;
      return {
        x: round(rect.left),
        y: round(rect.top),
        width: round(rect.width),
        height: round(rect.height),
        size: style.fontSize,
        weight: style.fontWeight,
        padding: `${style.paddingTop} ${style.paddingRight}`,
      };
    });
}

/** The what-if's pick list for one part: its row for `value`, a button that is pressed once chosen. */
const pick = (page: Page, part: string, value: string) =>
  page.locator(`[data-row="${part}-${value}"]`);

/** Sets the action today's form is tested with: Sales, as Sam Lee, from a routine, Gmail's Send email. */
async function setTheTestedAction(page: Page) {
  await page.locator("[data-row=bot]").click();
  await page.getByRole("option", { name: /^Sales/ }).click();
  // A Bot runs on its owner's account unless somebody says otherwise.
  await expectSettled(() =>
    page.locator("[data-row=person]").textContent(),
  ).toBe("Sam Lee");
  await pick(page, "initiator", "routine").click();
  await pick(page, "app", "whatif-gmail").click();
  await page.locator("[data-row=tool]").click();
  await page.getByRole("option", { name: /^Send email/ }).click();
}

describe.skipIf(!asked)("What would happen in the new design", () => {
  for (const engine of engines)
    test(`from Approvals, pick the action from the lists and Check gives today's answer, in ${engine}`, async () => {
      const page = await open("/admin/approvals", engine, "light", WIDE);
      try {
        // Approvals links to it, as the design's Organization rules end.
        await page.locator("[data-row=what-if]").click();
        await expectSettled(() => page.evaluate(() => location.pathname)).toBe(
          "/admin/what-if",
        );
        // And its Back goes to Approvals.
        await expectSettled(() =>
          page.locator(".settings-back").getAttribute("href"),
        ).toBe("/admin/approvals");

        // Nothing chosen yet: Check waits.
        await expectSettled(() =>
          page.getByRole("button", { name: "Check" }).isDisabled(),
        ).toBe(true);
        // A pick list's current choice is its pressed row: a person chatting, a connector.
        await expectSettled(() =>
          pick(page, "initiator", "person").getAttribute("aria-pressed"),
        ).toBe("true");
        await expectSettled(() =>
          pick(page, "surface", "app").getAttribute("aria-pressed"),
        ).toBe("true");

        await setTheTestedAction(page);
        await expectSettled(() =>
          pick(page, "initiator", "routine").getAttribute("aria-pressed"),
        ).toBe("true");
        await expectSettled(() =>
          pick(page, "initiator", "person").getAttribute("aria-pressed"),
        ).toBe("false");
        await expectSettled(() =>
          pick(page, "app", "whatif-gmail").getAttribute("aria-pressed"),
        ).toBe("true");

        await page.getByRole("button", { name: "Check" }).click();
        // The same action today's form checks, and the same answer: refused, Boundaries decide.
        await expectSettled(() =>
          page.evaluate(() => window.whatIfChecks),
        ).toEqual([{ action: answers.checked.action }]);
        await expectSettled(() =>
          page
            .locator("[data-what-if-result]")
            .getAttribute("data-what-if-result"),
        ).toBe("refused");
        await expectSettled(() =>
          page
            .locator("[data-layer][data-decides=true]")
            .getAttribute("data-layer"),
        ).toBe("boundaries");
        await expectSettled(() =>
          page
            .locator("[data-layer]")
            .evaluateAll((rows) =>
              rows.map((row) => row.getAttribute("data-layer")),
            ),
        ).toEqual(answers.checked.result.layers.map((layer) => layer.id));
        // Headed, as the design heads it, with who acts and as whom.
        await expectSettled(() =>
          page.getByText("Sales · Sam Lee", { exact: true }).isVisible(),
        ).toBe(true);

        // A new pick makes the answer stale, so it goes.
        await pick(page, "initiator", "person").click();
        await expectSettled(() => page.locator("[data-layer]").count()).toBe(0);
      } finally {
        await page.close();
      }
    }, 60_000);

  for (const engine of engines)
    test(`Approvals' Connector actions row opens Connectors, in ${engine}`, async () => {
      const page = await open("/admin/approvals", engine, "light", WIDE);
      try {
        await expectSettled(() =>
          page.getByText("Connector actions", { exact: true }).isVisible(),
        ).toBe(true);
        await page.locator("[data-row=manage-restrictions]").click();
        await expectSettled(() => page.evaluate(() => location.pathname)).toBe(
          "/admin/plugins",
        );
        await expectSettled(() =>
          page.locator("[data-slot=page-title]").textContent(),
        ).toBe("Connectors");
      } finally {
        await page.close();
      }
    }, 60_000);

  for (const engine of engines)
    for (const theme of THEMES)
      for (const size of [WIDE, PHONE])
        test(`the what-if scene in ${engine}, ${theme}, ${size.width}px`, async () => {
          const phone = size.width === PHONE.width;
          const page = await open("/admin/what-if", engine, theme, size);
          try {
            await page.locator("[data-row=bot]").waitFor();
            await setTheTestedAction(page);
            await page.getByRole("button", { name: "Check" }).click();
            await page.locator("[data-what-if-result]").waitFor();
            if (shots) {
              // The page scrolls inside its own scroller: its top, then the answer at its foot.
              mkdirSync(shots, { recursive: true });
              await page
                .locator("[data-slot=page-scroll]")
                .evaluate((scroller) => scroller.scrollTo(0, 0));
              await still(page);
              await page.screenshot({
                path: join(
                  shots,
                  `what-if-${engine}-${theme}-${size.width}.png`,
                ),
              });
              await page
                .locator("[data-slot=page-scroll]")
                .evaluate((scroller) =>
                  scroller.scrollTo(0, scroller.scrollHeight),
                );
              await still(page);
              await page.screenshot({
                path: join(
                  shots,
                  `what-if-answer-${engine}-${theme}-${size.width}.png`,
                ),
              });
            }
            await still(page);
            expect(await broken(page)).toEqual({ sideways: false, cut: [] });

            // #settingsScroll: 376,130.4 1064 wide, padding 8 188 at 1440; 0,54 390 wide,
            // padding 8 21.25 on a phone.
            const scroll = await look(page, "[data-slot=page-scroll]");
            if (phone) {
              expect([scroll.x, scroll.y, scroll.width]).toEqual([0, 54, 390]);
              expect(scroll.padding).toMatch(/^8px 21\.2\d*px$/);
            } else {
              expect(scroll.x).toBe(376);
              expect(scroll.y).toBeCloseTo(130.4, 0);
              expect(scroll.width).toBe(1064);
              expect(scroll.padding).toBe("8px 188px");
            }
            const title = await look(page, "[data-slot=page-title]");
            expect([title.size, title.weight]).toEqual([
              phone ? "20px" : "28px",
              "615",
            ]);
            if (!phone) expect(title.x).toBe(564);

            // `.setItem`: a 44px row (48 on a phone), its name 15px; the chosen one's at 620, the
            // others' at the row's 535, and a 15px tick at the chosen row's end.
            const row = await look(page, '[data-row="initiator-routine"]');
            expect(row.height).toBe(phone ? 48 : 44);
            const chosen = await look(
              page,
              '[data-row="initiator-routine"] [data-slot=item-title]',
            );
            expect([chosen.size, chosen.weight]).toEqual(["15px", "620"]);
            const other = await look(
              page,
              '[data-row="initiator-person"] [data-slot=item-title]',
            );
            expect(other.weight).toBe("535");
            const tick = await look(
              page,
              '[data-row="initiator-routine"] .what-if-tick',
            );
            expect([tick.width, tick.height]).toEqual([15, 15]);
            // A row that opens a search (the tool's) lines up with the pick lists' rows.
            const searchRow = await look(page, "[data-row=tool]");
            expect([searchRow.x, searchRow.width]).toEqual([row.x, row.width]);
            // at once: the rows are drawn and still; only the chosen row carries a tick.
            expect(
              await page
                .locator('[data-row^="initiator-"] .what-if-tick')
                .count(),
            ).toBe(1);
          } finally {
            await page.close();
          }
        }, 60_000);

  // The Approvals page as the link is found on it, for the screenshots.
  if (shots)
    for (const engine of engines)
      for (const theme of THEMES)
        for (const size of [WIDE, PHONE])
          test(`Approvals in ${engine}, ${theme}, ${size.width}px`, async () => {
            const page = await open("/admin/approvals", engine, theme, size);
            try {
              mkdirSync(shots, { recursive: true });
              // Its foot, where the organization's rules end and Connector actions follow.
              await page
                .locator("[data-slot=page-scroll]")
                .evaluate((scroller) =>
                  scroller.scrollTo(0, scroller.scrollHeight),
                );
              await still(page);
              await page.screenshot({
                path: join(
                  shots,
                  `approvals-${engine}-${theme}-${size.width}.png`,
                ),
              });
              expect(await broken(page)).toEqual({ sideways: false, cut: [] });
            } finally {
              await page.close();
            }
          }, 60_000);
});
