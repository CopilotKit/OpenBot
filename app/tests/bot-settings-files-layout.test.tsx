import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";
import geometry from "./bot-settings-geometry.json";
import { browserBuild } from "./browser-bundle";
import { ownBrowsersAsked } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";

/**
 * A Bot's files in Bot settings (components/bot-settings/instructions-files.tsx), in a real
 * Chromium, light and dark, on a computer's screen and a phone's: Setup's files group in the design's
 * rows, INSTRUCTIONS.md read and edited, a skill's files, a file, and New skill, each a page of the
 * panel. The same fixture as Bot settings' own layout test (bot-settings-panel.fixture.tsx).
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/bot-settings-files-layout.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> it also saves the panel at each step.
 */
const asked = ownBrowsersAsked();
const shots = process.env.OPENBOT_APP_SHOTS;

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "bot-settings-panel.fixture.tsx")],
    target: "browser",
    external: ["maplibre-gl"],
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

function packageStylesheet(id: string): string {
  const parts = id.split("/");
  const name = id.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
  const dir = [
    join(APP, "node_modules", name),
    join(APP, "..", "node_modules", name),
  ].find(existsSync);
  if (!dir) throw new Error(`no package ${name}`);
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const entry = pkg.exports?.[`.${id.slice(name.length)}`];
  const file =
    typeof entry === "string"
      ? entry
      : (entry?.style ?? entry?.default ?? pkg.main ?? "index.css");
  return join(dir, file);
}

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
let browser: Promise<Browser> | undefined;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
});

afterAll(async () => {
  await (await browser)?.close();
}, BROWSER_TEARDOWN_MS);

/** Style the page for every class it has drawn so far. */
async function style(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
  await still(page);
}

type Theme = "light" | "dark";

/**
 * The moment the page's clock is pinned to, in the page's UTC: midday, so every time the fixture
 * makes is today's.
 */
const MIDDAY = new Date("2026-12-16T12:00:00Z");

async function open(
  theme: Theme,
  viewport: { width: number; height: number },
): Promise<Page> {
  const playwright = await import("playwright-core");
  browser ??= playwright.chromium.launch({ channel: "chromium" });
  const page = await (await browser).newPage({
    viewport,
    colorScheme: theme,
    reducedMotion: "reduce",
    timezoneId: "UTC",
  });
  page.on("pageerror", (error) => console.error(error));
  // The fixture makes its times off the page's clock, so the page draws them at a stated moment
  // (browser-clock-pinned.test.ts), not whatever hour the test happens to run.
  await page.clock.setFixedTime(MIDDAY);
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
  await page.goto(`${ORIGIN}/`, { waitUntil: "domcontentloaded" });
  return page;
}

const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };

/** An element's box and the computed values the design measures. */
async function measure(page: Page, selector: string) {
  return page
    .locator(selector)
    .first()
    .evaluate((element) => {
      const box = element.getBoundingClientRect();
      const css = getComputedStyle(element);
      return {
        x: box.x,
        w: box.width,
        h: box.height,
        size: Number.parseFloat(css.fontSize),
        padTop: Number.parseFloat(css.paddingTop),
        padLeft: Number.parseFloat(css.paddingLeft),
        gap: Number.parseFloat(css.columnGap),
        radius: Number.parseFloat(css.borderTopLeftRadius),
        ruleTop: Number.parseFloat(css.borderTopWidth),
      };
    });
}

const near = (actual: number, expected: number) =>
  expect(Math.abs(actual - expected)).toBeLessThan(1);

async function save(page: Page, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

/** Nothing spills past the panel's body sideways. */
async function noSideways(page: Page) {
  const spill = await page
    .locator("#side-panel-body")
    .evaluate((body) => body.scrollWidth - body.clientWidth);
  expect(spill).toBeLessThanOrEqual(0);
}

describe.skipIf(!asked)("A Bot's files in Bot settings", () => {
  for (const theme of ["light", "dark"] as const)
    for (const [device, viewport] of [
      ["desktop", DESKTOP],
      ["phone", PHONE],
    ] as const) {
      test(`${device}: Setup's files and each file's page hold the design's rows, in chromium, ${theme}`, async () => {
        const page = await open(theme, viewport);
        const at = `${device}-${theme}`;
        const want = geometry[device];
        try {
          await page.locator("#open-bot-settings").waitFor();
          await style(page);
          await page.locator("#open-bot-settings").click();
          await page.getByRole("button", { name: /^Setup/ }).click();
          const files = page.locator("[data-bot-files]");
          await files
            .getByRole("button", { name: /^INSTRUCTIONS\.md/ })
            .waitFor();
          await files.scrollIntoViewIfNeeded();
          await style(page);
          // Setup's files: a group with its rule, each row as every row of Bot settings.
          expect((await measure(page, "[data-bot-files]")).ruleTop).toBe(1);
          const row = await measure(page, "[data-bot-files] .bot-settings-row");
          near(row.padTop, want.row.padTop);
          near(row.padLeft, want.row.padLeft);
          near(row.gap, want.row.gap);
          near(row.size, want.row.size);
          near(row.radius, want.row.radius);
          await noSideways(page);
          await save(page, `files-setup-${at}`);

          // INSTRUCTIONS.md, read rendered, then in its editor.
          await files
            .getByRole("button", { name: /^INSTRUCTIONS\.md/ })
            .click();
          await page.getByRole("heading", { name: "Growth Analyst" }).waitFor();
          await style(page);
          await noSideways(page);
          await save(page, `files-instructions-${at}`);
          await page.getByRole("button", { name: "Edit" }).click();
          await page
            .getByRole("textbox", { name: "Text of INSTRUCTIONS.md" })
            .waitFor();
          await style(page);
          await noSideways(page);
          await save(page, `files-instructions-edit-${at}`);
          await page.getByRole("button", { name: "Cancel" }).click();
          await page.getByRole("button", { name: "Back" }).click();

          // A skill's files, SKILL.md first, then SKILL.md and a reference file.
          await page.getByRole("button", { name: /^Weekly report/ }).click();
          await page.getByRole("button", { name: /^SKILL\.md/ }).waitFor();
          await style(page);
          await noSideways(page);
          await save(page, `files-skill-${at}`);
          await page.getByRole("button", { name: /^SKILL\.md/ }).click();
          await page.getByRole("heading", { name: "Weekly report" }).waitFor();
          await style(page);
          await noSideways(page);
          await save(page, `files-skill-md-${at}`);
          await page.getByRole("button", { name: "Back" }).click();
          await page.getByRole("button", { name: /^channels\.csv/ }).click();
          await page.getByRole("button", { name: /^Delete file/ }).waitFor();
          // Its text is read after the page draws: styled once it is there.
          await page.locator("[data-file-text]").waitFor();
          await style(page);
          await noSideways(page);
          // A text file that isn't markdown, as the design's `.sampleFile`: 13px monospace, padded 14px
          // on the inset fill, its corner the design's 3px.
          const sample = await measure(page, "[data-file-text]");
          near(sample.padTop, 14);
          near(sample.padLeft, 14);
          near(sample.size, 13);
          near(sample.radius, 3);
          await save(page, `files-reference-${at}`);
          await page.getByRole("button", { name: /^Delete file/ }).click();
          await page
            .getByRole("group", { name: "Delete channels.csv" })
            .waitFor();
          await style(page);
          await save(page, `files-delete-${at}`);
          await page.getByRole("button", { name: "Cancel" }).click();
          await page.getByRole("button", { name: "Back" }).click();
          await page.getByRole("button", { name: "Back" }).click();

          // New skill, the design's form.
          await page
            .locator("[data-bot-files]")
            .getByRole("button", { name: /^New skill/ })
            .click();
          await page.getByRole("textbox", { name: "Name" }).waitFor();
          await style(page);
          await noSideways(page);
          await save(page, `files-new-skill-${at}`);
        } finally {
          await page.close();
        }
      }, 120_000);
    }
});
