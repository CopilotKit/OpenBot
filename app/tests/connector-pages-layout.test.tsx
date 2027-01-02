import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { marksPlugin } from "./marks-plugin";
import { drawnBox, style } from "./page-style";
import { test } from "./renderer-crash";

/**
 * The personal group's connector pages in the new design hold the design's measurements, in light
 * and dark, wide and at a phone's width: a connector's own page (connector), its Bot access
 * (bot-access) and Tools (tools) pages, the custom connector form and its Review step (custom-form,
 * custom-review), Import (import), Vault (vault), Coding agents (coding-agents), and a Bot's Plugins
 * page in the side panel (plugins).
 *
 * Drawn in a real browser from the app's own components (connector-pages-layout.fixture.tsx) inside
 * the new design's frame. The rows hold the settings stylesheet (.setItem 44px, .setItem:has(.setSub)
 * 60px, the 34 by 20 switch); destructive text and buttons are page-danger.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/connector-pages-layout.test.tsx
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
/** The moment the page's clock is pinned to: a stated midday. */
const NOW = new Date("2026-12-31T12:00:00Z");
const WIDE = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const THEMES = ["light", "dark"] as const;
type Theme = (typeof THEMES)[number];
type Window = { width: number; height: number };
const SCENES = {
  connector: "/connections/notion",
  "bot-access": "/connections/notion/bots",
  tools: "/connections/notion/tools",
  "custom-form": "/connections/new",
  "custom-review": "/connections/new",
  import: "/settings/import",
  vault: "/settings/vault",
  "coding-agents": "/settings/computer/coding-agents",
  plugins: "/plugins",
} as const;
type Scene = keyof typeof SCENES;

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "connector-pages-layout.fixture.tsx")],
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
      await type.launch(engine === "chromium" ? { channel: "chromium" } : {}),
    );
  }
}, 120_000);

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
}, BROWSER_TEARDOWN_MS);

/** Take the scene's steps past the page itself: the Review step, or the Bot's Plugins page. */
async function arrive(page: Page, scene: Scene) {
  if (scene === "custom-review") {
    await page.getByLabel("Name", { exact: true }).fill("Figma");
    await page.getByLabel("Server address").fill("https://mcp.figma.com/mcp");
    await page.getByRole("button", { name: "Review" }).click();
    await page.locator("[data-testid=add-server-review]").waitFor();
  }
  if (scene === "plugins") {
    await page.locator("#open-bot-settings").click();
    await page.getByRole("button", { name: /^Plugins/ }).click();
    await page.getByText("Add connector").waitFor();
  }
}

/** The page, with the stylesheet built for every class it draws once it has arrived. */
async function open(
  scene: Scene,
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
  // The fixture's last sync is made off the page's clock ("20 minutes ago"): pinned to a stated
  // midday, the words it draws are the same whenever the test runs (browser-clock-pinned.test.ts).
  await page.clock.setFixedTime(NOW);
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, async (route) => {
    const at = new URL(route.request().url()).pathname;
    if (at === "/screens.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, at.split("/").pop() ?? "");
    if (at.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/screens.js"></script></body></html>`,
    });
  });
  await visit(page, scene);
  return page;
}

/** Load the scene in the page, in the same tab, and take its steps. */
async function visit(page: Page, scene: Scene) {
  await page.goto(`${ORIGIN}${SCENES[scene]}`);
  await page
    .locator(
      scene === "plugins"
        ? "#open-bot-settings"
        : ".redesign-page [data-slot=page-title]",
    )
    .waitFor();
  // The stylesheet is in before the scene's steps, so the controls they press are drawn.
  await style(page);
  await arrive(page, scene);
  await style(page, { settle: "still" });
}

/** Whether the server says Research has Notion now (listBotApps, the read the Plugins page draws). */
function researchHasNotion(page: Page): Promise<boolean> {
  return page.evaluate(async () => {
    const answer = await fetch("/api/v2/organizations/default/bots/b1/apps");
    const body = (await answer.json()) as {
      apps: { id: string; granted: boolean }[];
    };
    return body.apps.some((app) => app.id === "notion" && app.granted);
  });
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

/** Every row in the page's body: its title, its height, and whether it has a line under its title. */
async function rows(page: Page) {
  return page.evaluate(() =>
    [
      ...document.querySelectorAll(
        "[data-slot=page-body] [data-slot=page-rows] [data-slot=item]",
      ),
    ].map((row) => ({
      title: row.querySelector("[data-slot=item-title]")?.textContent ?? "",
      height: Math.round(row.getBoundingClientRect().height * 10) / 10,
      sub: row.querySelector("[data-slot=item-description]") !== null,
    })),
  );
}

describe.skipIf(!asked)("The personal group's connector pages", () => {
  for (const scene of Object.keys(SCENES) as Scene[])
    for (const engine of engines)
      for (const theme of THEMES)
        for (const size of [WIDE, PHONE])
          test(`${scene} in ${engine}, ${theme}, ${size.width}px`, async () => {
            const phone = size.width === PHONE.width;
            const page = await open(scene, engine, theme, size);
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

              if (scene === "plugins") {
                // The Bot's own connectors under its name, each with its account. Avery's own
                // Notion has her switch, on, and a way to its page of its own.
                const notion = page.locator(
                  '[data-your-connector][data-app="notion"]',
                );
                await expectSettled(() => notion.textContent()).toContain(
                  "avery@northstar.example",
                );
                await expectSettled(() =>
                  notion
                    .getByRole("switch", { name: "Let Research use Notion" })
                    .getAttribute("aria-checked"),
                ).toBe("true");
                await expectSettled(() =>
                  notion
                    .getByRole("button", { name: "Open Notion" })
                    .getAttribute("href"),
                ).toBe("/connections/notion");
                const drawn = await drawnBox(
                  notion.locator("[data-slot=switch]"),
                );
                expect([drawn?.width, drawn?.height]).toEqual([34, 20]);
                // Then the organization's other connectors, each with its next step and its button.
                for (const [key, step] of [
                  ["composio-gmail", "Allow access"],
                  ["linear", "Connect account"],
                  ["salesforce", "Request access"],
                ])
                  await expectSettled(() =>
                    page
                      .locator(`[data-add-connector="${key}"] [data-next-step]`)
                      .textContent(),
                  ).toBe(step);
                // The design's line glyph for each service it draws, never a vendor's picture or a
                // bare letter; each row one press with a chevron and nothing to press inside it.
                for (const key of ["composio-gmail", "linear", "salesforce"]) {
                  const row = page.locator(`[data-add-connector="${key}"]`);
                  const tile = row.locator("[data-connector-tile]");
                  await expectSettled(() => tile.locator("svg").count()).toBe(
                    1,
                  );
                  await expectSettled(() => tile.locator("img").count()).toBe(
                    0,
                  );
                  await expectSettled(() => tile.textContent()).toBe("");
                  await expectSettled(() =>
                    row.locator(".icon-chevron-right").count(),
                  ).toBe(1);
                  await expectSettled(() => row.locator("button").count()).toBe(
                    0,
                  );
                }
                // The apps OpenBot runs itself draw their feature's glyph, never a bare letter.
                for (const key of ["routines", "openbot-settings"]) {
                  const tile = page.locator(
                    `[data-app="${key}"] [data-connector-tile]`,
                  );
                  await expectSettled(() => tile.locator("svg").count()).toBe(
                    1,
                  );
                  await expectSettled(() => tile.textContent()).toBe("");
                }
                // Every mark sits in the one tile, centred on its row's words.
                const off = await page.evaluate(() =>
                  [
                    ...document.querySelectorAll(
                      "[data-add-connector], [data-your-connector], a[href^='/connections/'][data-slot=item]",
                    ),
                  ]
                    .map((row) => {
                      const tile = row.querySelector("[data-connector-tile]");
                      const title = row.querySelector(
                        "[data-slot=item-content]",
                      );
                      if (!tile || !title) return row.textContent ?? "";
                      const a = tile.getBoundingClientRect();
                      const b = title.getBoundingClientRect();
                      const gap = a.top + a.height / 2 - (b.top + b.height / 2);
                      return Math.abs(gap) > 1.5 ? (row.textContent ?? "") : "";
                    })
                    .filter(Boolean),
                );
                expect(off).toEqual([]);
                /*
                 * FOUND ON STAGING (1.5, E2E 331): the arrow beside a switch sat 6px left of every
                 * other row's. Every row's arrow ends in one column, the row with a switch too.
                 */
                const arrows = await page.evaluate(() =>
                  [
                    ...document.querySelectorAll(
                      "[data-your-connector], a[href^='/connections/'][data-slot=item]",
                    ),
                  ].map((row) => ({
                    switched: row.hasAttribute("data-your-connector"),
                    end: Math.round(
                      row
                        .querySelector(".icon-chevron-right")
                        ?.getBoundingClientRect().right ?? -1,
                    ),
                  })),
                );
                expect(arrows.some((arrow) => arrow.switched)).toBe(true);
                expect(arrows.some((arrow) => !arrow.switched)).toBe(true);
                expect(new Set(arrows.map((arrow) => arrow.end)).size).toBe(1);
                return;
              }

              // The rows' column: 688px at 1440, as every Settings page of the new design.
              if (!phone)
                expect(
                  await page
                    .locator("[data-slot=page-body]")
                    .evaluate(
                      (element) => element.getBoundingClientRect().width,
                    ),
                ).toBe(688);

              // The form itself has fields, not rows; its Review step has rows.
              const all = await rows(page);
              if (scene === "custom-form")
                await expectSettled(() =>
                  page.locator("[data-slot=add-server-hint]").count(),
                ).toBe(1);
              else expect(all.length).toBeGreaterThan(0);
              for (const row of all)
                expect(row.height).toBeGreaterThanOrEqual(row.sub ? 60 : 44);

              if (scene === "connector") {
                expect(all.map((row) => row.title)).toEqual([
                  "Your account",
                  "Bot access",
                  "Tools",
                ]);
                // Disconnect account: outlined in page-danger, its words page-danger too.
                const button = page.getByRole("button", {
                  name: "Disconnect account",
                });
                const [color, border, text] = await button.evaluate(
                  (element) => {
                    const style = getComputedStyle(element);
                    return [
                      style.color,
                      style.borderTopColor,
                      getComputedStyle(document.body).color,
                    ];
                  },
                );
                expect(border).toBe(color);
                expect(color).not.toBe(text);
              }
              if (scene === "bot-access") {
                const switches = page.locator("[data-slot=switch]");
                await expectSettled(() => switches.count()).toBe(2);
                const box = await drawnBox(switches.first());
                expect([box?.width, box?.height]).toEqual([34, 20]);
              }
              if (scene === "custom-review")
                expect(all.map((row) => row.title)).toEqual([
                  "Figma",
                  "Who it's for",
                  "Access",
                ]);
              if (scene === "coding-agents")
                expect(all.map((row) => row.title)).toContain("Not installed");
            } finally {
              await page.close();
            }
          }, 60_000);
});

/*
 * A BOT'S PLUGINS PAGE KEEPS YOUR CONNECTORS' SWITCHES. Today's Connectors page of a Bot has a switch
 * for each of your connectors ("Let Research use Notion"); the new design's Plugins page dropped it,
 * so a Bot's connector could be turned off only from the connector's Bot access page. Here Avery
 * turns her Notion off for Research on its Plugins page, the server then says Research doesn't have
 * it and Notion's Bot access page agrees, and she turns it back on the same way.
 */
describe.skipIf(!asked)("A Bot's Plugins page", () => {
  for (const engine of engines)
    test(`turns one of your connectors off and back on for the Bot in ${engine}`, async () => {
      const page = await open("plugins", engine, "light", WIDE);
      const research = () =>
        page.getByRole("switch", { name: "Let Research use Notion" });
      try {
        await expectSettled(() => research().getAttribute("aria-checked")).toBe(
          "true",
        );

        await research().click();
        await expectSettled(() => research().getAttribute("aria-checked")).toBe(
          "false",
        );
        await expectSettled(() => research().isEnabled()).toBe(true);
        // Still in its row under Research's name, where it was pressed, and not offered again.
        await expectSettled(() =>
          page.locator('[data-your-connector][data-app="notion"]').count(),
        ).toBe(1);
        await expectSettled(() =>
          page.locator('[data-add-connector="notion"]').count(),
        ).toBe(0);
        await expectSettled(() => researchHasNotion(page)).toBe(false);

        // Back on with the same switch, where it is.
        await research().click();
        await expectSettled(() => research().getAttribute("aria-checked")).toBe(
          "true",
        );
        await expectSettled(() => researchHasNotion(page)).toBe(true);

        // Off again, and Notion's own Bot access page agrees.
        await research().click();
        await expectSettled(() => researchHasNotion(page)).toBe(false);
        await visit(page, "bot-access");
        await expectSettled(() => research().getAttribute("aria-checked")).toBe(
          "false",
        );

        // The Plugins page opened again offers it under Add connector, as the design lists one of
        // yours the Bot doesn't use; its row opens Notion's page for Research, whose Allow puts it
        // back, and Back shows it under Research's name, switched on.
        await visit(page, "plugins");
        const offered = page.locator('[data-add-connector="notion"]');
        await page
          .getByRole("button", { name: "Notion, Allow access" })
          .click();
        await page
          .getByRole("complementary", { name: "Notion" })
          .getByRole("button", { name: "Let Research use Notion" })
          .click();
        await expectSettled(() =>
          page
            .getByRole("complementary", { name: "Notion" })
            .getByRole("button", { name: "Let Research use Notion" })
            .count(),
        ).toBe(0);
        await page.locator("[data-panel-back]").click();
        await expectSettled(() => research().getAttribute("aria-checked")).toBe(
          "true",
        );
        await expectSettled(() => offered.count()).toBe(0);
        await expectSettled(() => researchHasNotion(page)).toBe(true);
        await visit(page, "bot-access");
        await expectSettled(() => research().getAttribute("aria-checked")).toBe(
          "true",
        );
      } finally {
        await page.close();
      }
    }, 60_000);
});
