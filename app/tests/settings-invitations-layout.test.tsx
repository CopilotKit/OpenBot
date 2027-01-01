import { afterAll, beforeAll, describe } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";

/**
 * SETTINGS' PAGES WHEREVER THE APP KEEPS THEM, AND YOUR INVITATIONS, in the new design, in light and
 * dark, at 1440 and 390, in a real browser (settings-invitations-layout.fixture.tsx lays the routes
 * out as the app does: Settings' own pages under Settings' frame, the rest under the frame the app's
 * layout picks).
 *
 * Found on staging: Your invitations (/invitations, outside /settings) was drawn in the chat's frame,
 * the subthread list beside it and the rails' toggle before its Back, with no search; its Decline and
 * Accept were 36px; a sentence under its title the design doesn't have; no line and note under the
 * row; and "Expires next week" where the design gives the day. The design (scene invitations): the
 * Settings navigation with Organization current, the search at the top right, 44px answers
 * (`#globalSettings button{min-height:44px}`), the note under a line 26 below the answers
 * (`.inviteReceipt+.setHint`), "Expires January 5".
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/settings-invitations-layout.test.tsx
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

/** Pages of Settings, the entry each sits under, and whether the app keeps it outside /settings. */
const SETTINGS_PAGES = {
  invitations: { path: "/invitations", section: "organization" },
  invitation: { path: "/invitations/inv_1", section: "organization" },
  connectors: { path: "/connections", section: "connectors" },
  organization: { path: "/settings/organization", section: "organization" },
} as const;
type Scene = keyof typeof SETTINGS_PAGES;

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [
      join(import.meta.dir, "settings-invitations-layout.fixture.tsx"),
    ],
    target: "browser",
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
    await page.locator(ready).first().waitFor({ timeout: 10_000 });
  } catch (error) {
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

async function shoot(page: Page, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ fullPage: true, path: join(shots, `${name}.png`) });
}

/** The Settings frame's parts, as a person meets them. */
const frame = (page: Page) =>
  page.evaluate(() => {
    const visible = (element: Element | null) =>
      !!element && (element as HTMLElement).getClientRects().length > 0;
    return {
      current: [
        ...document.querySelectorAll('.settings-nav [aria-current="page"]'),
      ].map((entry) => (entry as HTMLElement).dataset.section),
      subthreads: document.querySelectorAll(".settings-nav").length === 0,
      search: visible(document.querySelector('[data-slot="settings-search"]')),
      toggle: visible(document.querySelector(".shell-rails-toggle")),
    };
  });

/** The invitation's answers, the line and note under them, and what the page says above the row. */
const receipt = (page: Page) =>
  page.evaluate(() => {
    const answers = [
      ...document.querySelectorAll(
        '.org-invite .org-actions [data-slot="button"]',
      ),
    ].map((control) => Math.round(control.getBoundingClientRect().height));
    // The design's 26 is from the receipt, whose answers keep their 4 under them (`.setActions`).
    const row = [...document.querySelectorAll(".org-invite")].at(-1);
    const note = document.querySelector('[data-slot="invitation-note"]');
    const style = note ? getComputedStyle(note) : undefined;
    return {
      answers,
      intro: document.querySelectorAll('[data-slot="page-intro"]').length,
      noteBelow:
        note && row
          ? Math.round(
              note.getBoundingClientRect().top -
                row.getBoundingClientRect().bottom,
            )
          : null,
      line: style
        ? [style.borderTopStyle, style.borderTopWidth, style.paddingTop]
        : null,
      // The day as a person reads it: the shared date words keep month and day together.
      expiry: document
        .querySelector('.org-invite [data-slot="item-description"]')
        ?.textContent?.match(/Expires [^.]+/)?.[0]
        ?.replaceAll(" ", " "),
    };
  });

describe.skipIf(!asked)("Settings' pages, wherever the app keeps them", () => {
  for (const scene of Object.keys(SETTINGS_PAGES) as Scene[])
    for (const engine of engines)
      for (const theme of THEMES)
        for (const size of [WIDE, PHONE])
          test(`${scene} in Settings' frame, ${engine}, ${theme}, ${size.width}px`, async () => {
            const { path, section } = SETTINGS_PAGES[scene];
            const page = await open(
              path,
              engine,
              theme,
              size,
              ".redesign-page [data-slot=page-title]",
            );
            try {
              await shoot(page, `${scene}-${engine}-${theme}-${size.width}`);
              // The Settings navigation, with the page's entry current; the search in the bar and
              // no rails toggle, at every width.
              await expectSettled(() => frame(page)).toEqual({
                current: [section],
                subthreads: false,
                search: true,
                toggle: false,
              });
            } finally {
              await page.close();
            }
          }, 60_000);

  for (const engine of engines)
    test(`a page of the app's own stays in the chat's frame, ${engine}`, async () => {
      const page = await open("/", engine, "light", WIDE, ".redesign-shell");
      try {
        await expectSettled(() => page.locator(".settings-nav").count()).toBe(
          0,
        );
      } finally {
        await page.close();
      }
    }, 60_000);
});

describe.skipIf(!asked)("An invitation to you, as the design draws it", () => {
  for (const scene of ["invitations", "invitation"] as const)
    for (const engine of engines)
      for (const theme of THEMES)
        for (const size of [WIDE, PHONE])
          test(`${scene}: 44px answers, a line and a note under them, the day it runs out, ${engine}, ${theme}, ${size.width}px`, async () => {
            const page = await open(
              SETTINGS_PAGES[scene].path,
              engine,
              theme,
              size,
              ".org-invite .org-actions",
            );
            try {
              await expectSettled(() => receipt(page)).toEqual({
                answers: [44, 44],
                intro: 0,
                noteBelow: 26,
                line: ["solid", "1px", "16px"],
                expiry: "Expires January 5",
              });
            } finally {
              await page.close();
            }
          }, 60_000);

  for (const engine of engines)
    test(`an OpenBot with its own sign-in says the same, with its own Accept, ${engine}`, async () => {
      const page = await open(
        "/invitations?self-hosted",
        engine,
        "light",
        WIDE,
        ".org-invite .org-actions",
      );
      try {
        await expectSettled(() => receipt(page)).toEqual({
          answers: [44, 44],
          intro: 0,
          noteBelow: 26,
          line: ["solid", "1px", "16px"],
          expiry: "Expires January 5",
        });
        await expectSettled(() =>
          page
            .getByRole("button", { name: "Accept invitation to Acme Research" })
            .count(),
        ).toBe(1);
      } finally {
        await page.close();
      }
    }, 60_000);
});
