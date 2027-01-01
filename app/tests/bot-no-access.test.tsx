import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";
import { ownBrowsersAsked } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";

/**
 * A THING THE SERVER REFUSES THIS PERSON (403), opened in the new design, in a real Chromium at 1440
 * by 900 and 390 by 844, light and dark, on the real route tree: every kind of thing lands on the
 * frame's one denied state, never a red error line.
 *
 * - It is the frame's denied state (`data-frame-state="denied"`), inside the frame, at the address
 *   that was opened: one heading, Back (to Home, as the link was opened from outside), and nothing
 *   of the unavailable or error states.
 * - Each kind: a Bot's page, a Bot opened from the rail (a new conversation with it), a
 *   conversation, a group conversation, a routine, an Inbox item on its own page and as a finding,
 *   a file, and any page whose read throws the refusal to the error screen.
 * - Kept apart: a Bot that isn't there (404) is still unavailable, and without the new design a
 *   refused Bot is today's line.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/bot-no-access.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> it also saves each screen.
 */
const asked = ownBrowsersAsked();
const shots = process.env.OPENBOT_APP_SHOTS;

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "bot-no-access.fixture.tsx")],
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

// Bundling the whole app takes longer than bun's 5 seconds on a busy machine.
beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
}, 120_000);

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
type Viewport = { width: number; height: number };

async function open(
  path: string,
  theme: Theme,
  viewport: Viewport,
): Promise<Page> {
  if (!browser) {
    const playwright = await import("playwright-core");
    browser = playwright.chromium.launch({ channel: "chromium" });
  }
  const page = await (await browser).newPage({
    viewport,
    colorScheme: theme,
    reducedMotion: "reduce",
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
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}${path}`, { waitUntil: "domcontentloaded" });
  return page;
}

const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };

async function save(page: Page, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

const pathname = (page: Page) => new URL(page.url()).pathname;

/** Nothing of the page runs past the window's right edge. */
async function noOverflow(page: Page) {
  const wide = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(wide).toBeLessThanOrEqual(0);
}

/** The page's Back starts after the rails toggle, never under it. */
async function backClearOfToggle(page: Page) {
  const toggle = page.locator("#shell-rails-toggle");
  if (!(await toggle.isVisible())) return;
  const toggleRight = await toggle.evaluate(
    (node) => node.getBoundingClientRect().right,
  );
  const backLeft = await page
    .locator(".redesign-page .settings-back")
    .evaluate((node) => node.getBoundingClientRect().left);
  expect(backLeft).toBeGreaterThanOrEqual(toggleRight);
}

/** Each kind of thing the server can refuse, the address that opens it, and the address it stays at. */
const KINDS = [
  ["bot", "/bots/bot_locked?frame=app", "/bots/bot_locked"],
  ["bot-from-rail", "/channel/new?agent=bot_locked&frame=app", "/channel/new"],
  ["conversation", "/channel/chan_locked?frame=app", "/channel/chan_locked"],
  ["group", "/group/chan_locked?frame=app", "/group/chan_locked"],
  [
    "routine",
    "/routines/schedules/r_locked?frame=app",
    "/routines/schedules/r_locked",
  ],
  // An Inbox item's old address opens it as a finding in the new design.
  ["item", "/items/item_locked?frame=app", "/inbox/findings/item_locked"],
  [
    "finding",
    "/inbox/findings/item_locked?frame=app",
    "/inbox/findings/item_locked",
  ],
  ["file", "/artifacts/art_locked?frame=app", "/artifacts/art_locked"],
  ["page", "/?frame=refused", "/"],
] as const;

describe.skipIf(!asked)("a thing the server refuses, in the new design", () => {
  for (const [kind, path, stays] of KINDS)
    for (const theme of ["light", "dark"] as const)
      for (const [size, viewport] of [
        ["desktop", DESKTOP],
        ["phone", PHONE],
      ] as const) {
        test(`a refused ${kind} is the frame's denied state, with the way back, ${size}, ${theme}`, async () => {
          const page = await open(path, theme, viewport);
          try {
            const state = page.locator('[data-frame-state="denied"]');
            await state.first().waitFor({ state: "attached" });
            await state.locator('[data-slot="page-title"]').waitFor();
            // In the frame, at the address that was opened: not taken elsewhere.
            await expectSettled(() => pathname(page)).toBe(stays);
            await expectSettled(() =>
              page.locator(".redesign-shell").count(),
            ).toBe(1);
            await expectSettled(() =>
              page.getByRole("heading", { level: 1 }).count(),
            ).toBe(1);
            // Its own state: not the unavailable one, not the error one.
            await expectSettled(() =>
              page
                .locator(
                  '[data-frame-state="unavailable"], [data-frame-state="error"]',
                )
                .count(),
            ).toBe(0);
            // No report or reload for what isn't a failure.
            await expectSettled(() =>
              page.getByRole("button", { name: "Reload" }).count(),
            ).toBe(0);
            // Back: opened from a link, there is no page before it, so it goes Home.
            const back = page.locator(".redesign-page .settings-back");
            await expectSettled(() => back.getAttribute("href")).toBe("/");
            await style(page);
            await noOverflow(page);
            await backClearOfToggle(page);
            await save(page, `denied-${kind}-${size}-${theme}`);
          } finally {
            await page.close();
          }
        });
      }

  test("a Bot that isn't there is still unavailable, not denied", async () => {
    const page = await open("/bots/bot_gone?frame=app", "light", DESKTOP);
    try {
      await page
        .locator('[data-frame-state="unavailable"] [data-slot="page-title"]')
        .waitFor();
      await expectSettled(() =>
        page.locator('[data-frame-state="denied"]').count(),
      ).toBe(0);
    } finally {
      await page.close();
    }
  });

  test("without the new design a refused Bot is today's line, as it always was", async () => {
    const page = await open(
      "/bots/bot_locked?frame=app&redesign=0",
      "light",
      DESKTOP,
    );
    try {
      await page.getByRole("alert").first().waitFor();
      await expectSettled(() => pathname(page)).toBe("/bots/bot_locked");
      await expectSettled(() =>
        page.locator("[data-frame-state]").count(),
      ).toBe(0);
    } finally {
      await page.close();
    }
  });
});
