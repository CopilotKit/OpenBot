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

/**
 * The organization group's pages in the new design hold the design's measurements, in light and
 * dark, wide and at a phone's width: Organization (scene members), a member's page, Invite a member
 * (inviting), Teams, Billing (billing), Usage (usage) and Monthly spend (Admin settings' limits).
 *
 * Drawn in a real browser from the app's own components (org-settings-layout.fixture.tsx) inside
 * Settings' frame, with the new design on. The design's geometry measures these scenes' frame only
 * (#settingsScroll: 376,130.4, 1064 wide at 1440, a 688 column); the parts hold its stylesheet:
 * `.initials` 32, `.billHero` 169 tall with a 121 gauge (87 at a phone's 390), `.bigMetric` 40px
 * (32 at 390), `.daysGraph` 116 tall, `.planOptions` a 39 button.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/org-settings-layout.test.tsx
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
const SCENES = {
  members: "/settings/organization",
  member: "/settings/organization/members/u3",
  inviting: "/settings/organization/invite",
  teams: "/settings/teams",
  billing: "/settings/billing",
  billingAddress: "/settings/billing?address-needed",
  estimate: "/settings/billing/estimate",
  estimateTotals: "/settings/billing/estimate?no-rates",
  usage: "/settings/usage",
  tokens: "/settings/usage/tokens",
  spend: "/admin/spend",
} as const;
type Scene = keyof typeof SCENES;

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "org-settings-layout.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    // Teams' rows reach the models' marks, which the app's build reads with `import.meta.glob`.
    plugins: [marksPlugin],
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
const css = new Map<string, string>();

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

async function open(
  path: string,
  engine: string,
  theme: Theme,
  window: Window,
  ready: string,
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
  await page.goto(`${ORIGIN}${path}`);
  try {
    await page.locator(".redesign-page [data-slot=page-title]").waitFor();
    await page.locator(ready).first().waitFor();
  } catch (error) {
    // clock: a look for the error overlay's button, which is there only when the page threw.
    await page
      .getByRole("button", { name: "Show Error" })
      .click({ timeout: 1000 })
      .catch(() => {});
    console.error(
      path,
      await page.evaluate(() => document.body.innerHTML.slice(0, 3000)),
    );
    throw error;
  }
  const key = `${path}-${window.width}`;
  let sheet = css.get(key);
  if (!sheet) {
    const classes = await page.evaluate(() =>
      [...document.querySelectorAll("[class]")].flatMap((element) => [
        ...element.classList,
      ]),
    );
    sheet = await stylesheet([...new Set(classes)]);
    css.set(key, sheet);
  }
  await page.addStyleTag({ content: sheet });
  await page.evaluate(() => document.fonts.ready);
  await still(page);
  return page;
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

/** What each scene waits for before it is measured: the part its server answer draws. */
const READY: Record<Scene, string> = {
  members: "[data-row=person]",
  member: "[data-slot=page-intro]",
  inviting: "form, .org-form",
  teams: "[data-slot=page-body]",
  billing: ".org-bill-hero",
  billingAddress: "[data-row=billing-details]",
  estimate: "[data-slot=price-breakdown][data-estimate]",
  estimateTotals: "[data-slot=price-breakdown]",
  usage: "[data-slot=usage-days]",
  tokens: "[data-slot=usage-days]",
  spend: "[data-slot=page-rows] [data-slot=item]",
};

const box = (page: Page, selector: string) =>
  page
    .locator(selector)
    .first()
    .evaluate((element) => {
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return {
        width: Math.round(rect.width * 10) / 10,
        height: Math.round(rect.height * 10) / 10,
        fontSize: style.fontSize,
        fontWeight: style.fontWeight,
      };
    });

/**
 * What Usage steps down on a narrow pane: the total's size, a range option's side padding, the
 * space above the day being read, and (in percent of what holds them) a Bot's small bar and a day's
 * bar.
 */
const narrowUsage = (page: Page) =>
  page.evaluate(() => {
    const style = (selector: string) => {
      const element = document.querySelector(selector);
      return element ? getComputedStyle(element) : undefined;
    };
    const share = (selector: string) => {
      const element = document.querySelector(selector);
      const whole = element?.parentElement?.getBoundingClientRect().width ?? 0;
      const part = element?.getBoundingClientRect().width ?? 0;
      return whole ? Math.round((part / whole) * 100) : 0;
    };
    return {
      total: style(".org-usage-top strong")?.fontSize,
      option: style('.org-usage-top [data-slot="segmented-option"]')
        ?.paddingLeft,
      reading: style(".org-chart-read")?.marginTop,
      tinyBar: share(".org-use-row > .org-tiny-bar"),
      dayBar: share(".org-day > span"),
    };
  });

describe.skipIf(!asked)("The organization group in the new design", () => {
  for (const scene of Object.keys(SCENES) as Scene[])
    for (const engine of engines)
      for (const theme of THEMES)
        for (const size of [WIDE, PHONE])
          test(`${scene} in ${engine}, ${theme}, ${size.width}px`, async () => {
            const phone = size.width === PHONE.width;
            const page = await open(
              SCENES[scene],
              engine,
              theme,
              size,
              READY[scene],
            );
            try {
              if (shots) {
                mkdirSync(shots, { recursive: true });
                await page.screenshot({
                  fullPage: true,
                  path: join(
                    shots,
                    `${scene}-${engine}-${theme}-${size.width}.png`,
                  ),
                });
              }
              expect(await broken(page)).toEqual({ sideways: false, cut: [] });

              // The column: 688px at 1440 (#settingsScroll's 1064 less 188 each side).
              if (!phone) {
                const body = await page
                  .locator("[data-slot=page-body]")
                  .evaluate((element) => element.getBoundingClientRect().width);
                expect(body).toBe(688);
              }

              if (scene === "members") {
                // `.initials`: 32 round; `.miniState`: 12px at 510.
                const initials = await box(page, ".org-initials");
                expect([initials.width, initials.height]).toEqual([32, 32]);
                const pill = await box(page, ".org-pill");
                expect([pill.fontSize, pill.fontWeight]).toEqual([
                  "12px",
                  "510",
                ]);
                await expectSettled(() =>
                  page.locator("[data-row=person]").count(),
                ).toBe(3);
                // The owner reads every other member's page.
                await expectSettled(() =>
                  page.locator("a[data-row=person]").count(),
                ).toBeGreaterThan(0);
              }
              if (scene === "member") {
                await expectSettled(() =>
                  page
                    .getByRole("button", { name: "Remove from organization" })
                    .count(),
                ).toBe(1);
              }
              if (scene === "inviting") {
                // `.setForm`: 485 at most.
                const form = await box(page, ".org-form");
                expect(form.width).toBeLessThanOrEqual(485);
                await expectSettled(() =>
                  page.getByLabel("Email").count(),
                ).toBe(1);
              }
              if (scene === "billing") {
                const hero = await box(page, ".org-bill-hero");
                const gauge = await box(page, ".org-gauge");
                const metric = await box(page, ".org-big-metric");
                if (phone) {
                  // @container ≤540 (the pane is 390 on a phone).
                  expect(gauge.width).toBe(87);
                  expect(metric.fontSize).toBe("32px");
                } else {
                  expect(hero.height).toBeGreaterThanOrEqual(169);
                  expect(gauge.width).toBe(121);
                  expect(metric.fontSize).toBe("40px");
                }
                await expectSettled(() =>
                  page.locator('.org-gauge path[data-lit="true"]').count(),
                ).toBe(34);
                await expectSettled(() =>
                  page
                    .getByRole("meter", { name: "Trial runs used" })
                    .getAttribute("aria-valuenow"),
                ).toBe("212");
                // The design's "Upgrade to Team" on the trial's plan row (`planOptions`, a 39 button):
                // the payment page Add a card opens, the server's billingUrl.
                const upgrade = page
                  .locator(".org-plan-options")
                  .getByRole("link", { name: "Set up billing" });
                await expectSettled(() => upgrade.getAttribute("href")).toBe(
                  "https://pay.example/session",
                );
                const button = await box(
                  page,
                  ".org-plan-options > .org-plan-action a",
                );
                expect(button.height).toBe(39);
                // The plan's line prices from the server's list: its first band, $5 a seat.
                await expectSettled(() =>
                  page
                    .locator(".org-plan-options > div:first-child > span")
                    .textContent(),
                ).toContain("$5");
                // Billing details always shows, opening the payment page, as a row 70 tall (61 on a
                // phone's pane, `.paymentRows`).
                const details = page.locator("a[data-row=billing-details]");
                await expectSettled(() => details.getAttribute("href")).toBe(
                  "https://pay.example/session",
                );
                const row = await box(page, "[data-row=billing-details]");
                expect(row.height).toBeGreaterThanOrEqual(phone ? 61 : 70);
              }
              if (scene === "billingAddress") {
                // While the address is missing the row asks for it, and is no link of its own.
                await expectSettled(() =>
                  page
                    .locator("[data-row=billing-details]")
                    .getByRole("link", { name: "Add address" })
                    .getAttribute("href"),
                ).toBe("https://pay.example/session");
                await expectSettled(() =>
                  page.locator("a[data-row=billing-details]").count(),
                ).toBe(0);
              }
              if (scene === "estimate") {
                // `.formPair.estimateInput`: two to a row, 14 apart, in the 688 column (337 each);
                // one to a row on a phone. Fields 44 tall.
                const seats = page.getByRole("spinbutton", { name: "Seats" });
                await expectSettled(() => seats.inputValue()).toBe("3");
                const field = await seats.evaluate((input) => {
                  const rect = input.getBoundingClientRect();
                  const column = input
                    .closest("[data-slot=page-body]")
                    ?.getBoundingClientRect();
                  return {
                    width: Math.round(rect.width),
                    height: Math.round(rect.height),
                    column: Math.round(column?.width ?? 0),
                  };
                });
                expect(field.height).toBe(44);
                expect(field.width).toBe(
                  phone ? field.column : (field.column - 14) / 2,
                );
                // `.moneyLine.total>span+span`: 17px at 610.
                const amount = await box(
                  page,
                  "[data-slot=price-breakdown] > [data-total] dd",
                );
                expect([amount.fontSize, amount.fontWeight]).toEqual([
                  "17px",
                  "610",
                ]);
                // The design's gaps: 18 from the words to the fields, 21 around the breakdown.
                const gaps = () =>
                  page.evaluate(() => {
                    const edge = (selector: string) =>
                      document.querySelector(selector)?.getBoundingClientRect();
                    const lead = edge(".org-estimate-lead");
                    const fields = edge(".org-estimate-fields");
                    const breakdown = edge("[data-slot=price-breakdown]");
                    const note = edge(
                      ".org-estimate-live + .org-estimate-note",
                    );
                    return [
                      Math.round((fields?.top ?? 0) - (lead?.bottom ?? 0)),
                      Math.round((breakdown?.top ?? 0) - (fields?.bottom ?? 0)),
                      Math.round((note?.top ?? 0) - (breakdown?.bottom ?? 0)),
                    ];
                  });
                await expectSettled(gaps).toEqual([18, 21, 21]);
                // Ten seats: five at $5 and five at $29, by the server's list.
                await seats.fill("10");
                await expectSettled(() =>
                  page
                    .locator("[data-slot=price-breakdown] > [data-total] dd")
                    .textContent(),
                ).toBe("$170.00");
                await expectSettled(() =>
                  page
                    .locator("[data-slot=price-breakdown] > [data-band]")
                    .count(),
                ).toBe(2);
                // "All seat rates": the list's three bands, folded until opened.
                const rates = page.locator("[data-slot=seat-rates]");
                await rates.locator("summary").click();
                await expectSettled(() =>
                  rates.evaluate(
                    (details) =>
                      details instanceof HTMLDetailsElement && details.open,
                  ),
                ).toBe(true);
                await expectSettled(() =>
                  rates.locator("dl > [data-rate]").count(),
                ).toBe(3);
                const summary = await box(
                  page,
                  "[data-slot=seat-rates] summary",
                );
                expect(summary.height).toBe(44);
                // The action bar, before the plan starts, for the owner.
                const bar = page.locator("[data-slot=estimate-actions]");
                await expectSettled(() =>
                  bar
                    .getByRole("link", { name: "Set up billing" })
                    .getAttribute("href"),
                ).toBe("https://pay.example/session");
                await expectSettled(() =>
                  bar
                    .getByRole("link", { name: "Back to billing" })
                    .getAttribute("href"),
                ).toBe("/settings/billing");
                // Past the last listed seat the breakdown says so, and nothing breaks sideways.
                await seats.fill("150");
                await expectSettled(() =>
                  page.locator("[data-past-list]").count(),
                ).toBe(1);
                expect(await broken(page)).toEqual({
                  sideways: false,
                  cut: [],
                });
                if (shots)
                  await page.screenshot({
                    fullPage: true,
                    path: join(
                      shots,
                      `estimate-typed-${engine}-${theme}-${size.width}.png`,
                    ),
                  });
              }
              if (scene === "estimateTotals") {
                // A server without the price list: its three numbers as they are, no field.
                await expectSettled(() =>
                  page.getByRole("spinbutton").count(),
                ).toBe(0);
                // `.priceBreakdown`: the page's pale, 21px in; `.moneyLine.total` 14px.
                const total = await box(
                  page,
                  "[data-slot=price-breakdown] > [data-total]",
                );
                expect(total.fontSize).toBe("14px");
                await expectSettled(() =>
                  page.locator("[data-slot=price-breakdown] > div").count(),
                ).toBe(3);
                // `.priceBreakdown{margin-block:21px}` (prototype 1880): 21 from the words above
                // and to what comes below (the action bar here, for the owner on the trial).
                const gaps = () =>
                  page.evaluate(() => {
                    const edge = (selector: string) =>
                      document.querySelector(selector)?.getBoundingClientRect();
                    const lead = edge(".org-estimate-lead");
                    const breakdown = edge("[data-slot=price-breakdown]");
                    const next = document
                      .querySelector("[data-slot=price-breakdown]")
                      ?.nextElementSibling?.getBoundingClientRect();
                    return [
                      Math.round((breakdown?.top ?? 0) - (lead?.bottom ?? 0)),
                      Math.round((next?.top ?? 0) - (breakdown?.bottom ?? 0)),
                    ];
                  });
                await expectSettled(gaps).toEqual([21, 21]);
                await expectSettled(() =>
                  page
                    .locator("[data-slot=estimate-actions]")
                    .getByRole("link", { name: "Back to billing" })
                    .count(),
                ).toBe(1);
              }
              if (scene === "usage" || scene === "tokens") {
                const chart = await box(page, "[data-slot=usage-days]");
                expect(chart.height).toBe(116);
                // One Tab stop in the chart: the last day.
                await expectSettled(() =>
                  page.locator('.org-day[tabindex="0"]').count(),
                ).toBe(1);
                await expectSettled(() =>
                  page.locator(".org-use-row").count(),
                ).toBe(3);
                // Every Bot's bar starts at one place, whatever its count's width.
                const starts = await page
                  .locator(".org-tiny-bar")
                  .evaluateAll((bars) =>
                    bars.map((bar) =>
                      Math.round(bar.getBoundingClientRect().left),
                    ),
                  );
                expect(new Set(starts).size).toBe(1);
                if (phone) {
                  // A 390 pane: `@container preferences (max-width:540px)` (prototype 1931-1934).
                  await expectSettled(() => narrowUsage(page)).toEqual({
                    total: "20px",
                    option: "7px",
                    reading: "13px",
                    tinyBar: 25,
                    dayBar: 72,
                  });
                  // A 375 pane: `@container preferences (max-width:385px)` as well
                  // (prototype 1947-1949).
                  await page.setViewportSize({
                    width: 375,
                    height: PHONE.height,
                  });
                  await expectSettled(() => narrowUsage(page)).toEqual({
                    total: "18px",
                    option: "7px",
                    reading: "13px",
                    tinyBar: 19,
                    dayBar: 66,
                  });
                }
              }
              if (scene === "usage") {
                // The owner reads the whole organization's runs: thirty days, one bar a day.
                await expectSettled(() =>
                  page
                    .getByRole("button", { name: "Everyone in Northstar" })
                    .getAttribute("aria-pressed"),
                ).toBe("true");
                await expectSettled(() =>
                  page
                    .getByRole("button", { name: "30 days" })
                    .getAttribute("aria-pressed"),
                ).toBe("true");
                await expectSettled(() =>
                  page.locator(".org-day").count(),
                ).toBe(30);
              }
              if (scene === "spend") {
                await expectSettled(() =>
                  page.locator('.org-pill[data-spend-state="reached"]').count(),
                ).toBe(1);
              }
            } finally {
              await page.close();
            }
          }, 60_000);

  for (const engine of engines)
    for (const theme of THEMES)
      test(`the rail's runs ring says the used count in ${engine}, ${theme}`, async () => {
        const page = await open(
          SCENES.members,
          engine,
          theme,
          WIDE,
          READY.members,
        );
        try {
          const count = page.locator(".bot-rail .rail-usage .runs-ring text");
          await expectSettled(() => count.textContent()).toBe("212");
          // `#usageShortcut .miniMeter text`: 6.25 of the ring's 20, at 600 (prototype 4918), in
          // the middle of the ring.
          const look = () =>
            count.evaluate((text) => {
              const style = getComputedStyle(text);
              const ring = text.closest("svg")?.getBoundingClientRect();
              const box = text.getBoundingClientRect();
              return {
                fontSize: style.fontSize,
                fontWeight: style.fontWeight,
                off: ring
                  ? Math.round(
                      Math.abs(
                        box.left + box.width / 2 - (ring.left + ring.width / 2),
                      ),
                    )
                  : -1,
              };
            });
          await expectSettled(look).toEqual({
            fontSize: "6.25px",
            fontWeight: "600",
            off: 0,
          });
          if (shots) {
            mkdirSync(shots, { recursive: true });
            await page
              .locator(".bot-rail .rail-bottom")
              .screenshot({ path: join(shots, `ring-${engine}-${theme}.png`) });
          }
        } finally {
          await page.close();
        }
      }, 60_000);

  for (const engine of engines)
    test(`the rail's plan entry says no number when the server sends no count in ${engine}`, async () => {
      // Billing's hero is drawn from the same plan the entry reads, so once it shows the plan is in.
      const page = await open(
        `${SCENES.billing}?no-runs-count`,
        engine,
        "light",
        WIDE,
        READY.billing,
      );
      try {
        const entry = page.locator(".bot-rail [data-settings-opener=billing]");
        await expectSettled(() => entry.count()).toBe(1);
        await expectSettled(() =>
          page.getByRole("meter", { name: "Trial runs used" }).count(),
        ).toBe(0);
        await expectSettled(() => entry.locator(".runs-ring").count()).toBe(0);
        await expectSettled(() =>
          entry.getAttribute("aria-description"),
        ).toBeNull();
        await expectSettled(async () =>
          (await entry.textContent())?.trim(),
        ).toBe("Billing");
      } finally {
        await page.close();
      }
    }, 60_000);
});
