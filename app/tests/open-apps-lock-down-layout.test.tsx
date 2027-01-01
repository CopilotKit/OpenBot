import { afterAll, beforeAll, describe } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { expectSettled } from "../../tests/support/settled-read";
import type { AppsLockDownPreview } from "@/lib/api/generated/model";
import { overviewResponse, SETTINGS_PATH } from "./admin-settings-api";
import { browserBuild } from "./browser-bundle";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";

/**
 * Require approval for connector access?, in a real browser: the dialog an admin confirms before
 * locking connectors down. Where the server says `appsLockDownPreview` it says how many Bots lose
 * which connectors, and that turning automatic access back on gives none of it back; a long list of
 * connectors scrolls inside the dialog's body, under its title and above its buttons. Drawn in the
 * app's stylesheet, light and dark, at a laptop's width and a phone's: nothing scrolls sideways, the
 * body never runs under the buttons, and Require approval is there to press once the count is in.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/open-apps-lock-down-layout.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each state is saved as lock-down-<state>-<engine>-<theme>-<width>.png.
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
const APPS_SETTING_PATH = `${SETTINGS_PATH}/apps`;
const PREVIEW_PATH = `${APPS_SETTING_PATH}/lock-down-preview`;

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [
      join(import.meta.dir, "open-apps-lock-down-layout.fixture.tsx"),
    ],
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

type Window = { width: number; height: number };
type State = "before" | "count" | "many" | "none" | "failed";

const MANY: AppsLockDownPreview = {
  bots: 14,
  apps: [
    { id: "github", name: "GitHub", bots: 9 },
    { id: "notion", name: "Notion", bots: 7 },
    { id: "gmail", name: "Gmail", bots: 6 },
    { id: "google-drive", name: "Google Drive", bots: 5 },
    { id: "slack", name: "Slack", bots: 4 },
    { id: "linear", name: "Linear", bots: 3 },
    { id: "hubspot", name: "HubSpot", bots: 2 },
    { id: "salesforce", name: "Salesforce Sales Cloud", bots: 2 },
    { id: "jira", name: "Jira Service Management", bots: 1 },
    { id: "confluence", name: "Confluence", bots: 1 },
    { id: "outlook", name: "Microsoft Outlook Calendar", bots: 1 },
    { id: "figma", name: "Figma", bots: 1 },
  ],
};

/** What the server answers previewAppsLockDown with in each state, or the status it fails with. */
const PREVIEW: Record<
  Exclude<State, "before">,
  AppsLockDownPreview | number
> = {
  count: {
    bots: 3,
    apps: [
      { id: "github", name: "GitHub", bots: 2 },
      { id: "notion", name: "Notion", bots: 1 },
    ],
  },
  many: MANY,
  none: { bots: 0, apps: [] },
  failed: 500,
};

/** The app's stylesheet for every class now on the page, and its fonts. */
async function style(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({
    content: await stylesheet([...new Set(classes)]),
  });
  await page.evaluate(() => document.fonts.ready);
}

async function open(
  engine: string,
  theme: "light" | "dark",
  window: Window,
  state: State,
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
  let lockedDown = false;
  await page.route(`${ORIGIN}/**`, async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/lock-down.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (path === APPS_SETTING_PATH) {
      // Locking down answers what it took back: here, what the preview said. Reads after it say locked.
      if (route.request().method() === "PATCH") {
        lockedDown = true;
        const answer = state === "before" ? undefined : PREVIEW[state];
        return route.fulfill({
          json:
            typeof answer === "object"
              ? { lockedDown, takenBack: answer }
              : { lockedDown },
        });
      }
      return route.fulfill({ json: { lockedDown } });
    }
    if (path === PREVIEW_PATH && state !== "before") {
      const answer = PREVIEW[state];
      return typeof answer === "number"
        ? route.fulfill({
            status: answer,
            contentType: "application/problem+json",
            body: JSON.stringify({
              title: "Something went wrong",
              status: answer,
            }),
          })
        : route.fulfill({ json: answer });
    }
    const overview = overviewResponse(path, {});
    if (overview)
      return route.fulfill({
        status: overview.status,
        contentType: "application/json",
        body: await overview.text(),
      });
    if (path.startsWith("/api/")) return route.fulfill({ status: 404 });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/lock-down.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/${state === "before" ? "" : "?preview=1"}`);
  const toggle = page.getByRole("switch", {
    name: "Give Bots access automatically",
  });
  // Unstyled, the switch has no size to be seen by: styled once it is there, then pressed.
  await toggle.waitFor({ state: "attached", timeout: 15_000 });
  await expectSettled(() => toggle.isEnabled()).toBe(true);
  await style(page);
  await toggle.click();
  await page
    .getByRole("dialog", { name: "Require approval for connector access?" })
    .waitFor({ timeout: 15_000 });
  // Require approval waits for the count; once it can be pressed, the dialog says all it will say.
  await expectSettled(() =>
    page.getByRole("button", { name: "Require approval" }).isEnabled(),
  ).toBe(true);
  await style(page);
  // Styled after it was drawn, the dialog slides to the middle and fades in: measured once still.
  await still(page);
  return page;
}

async function shoot(page: Page, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

/** Where the dialog's body ends, and where its buttons start. */
function bodyAndFooter(page: Page) {
  return page.evaluate(() => {
    const dialog = document.querySelector('[role="dialog"]');
    const body = dialog?.querySelector('[data-slot="dialog-body"]');
    const footer = dialog?.querySelector('[data-slot="dialog-footer"]');
    if (!body || !footer || !dialog) return null;
    const box = dialog.getBoundingClientRect();
    return {
      bodyBottom: Math.round(body.getBoundingClientRect().bottom),
      footerTop: Math.round(footer.getBoundingClientRect().top),
      footerBottom: Math.round(footer.getBoundingClientRect().bottom),
      dialogBottom: Math.round(box.bottom),
      windowHeight: innerHeight,
    };
  });
}

const WINDOWS: Window[] = [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
];

describe.skipIf(!asked)("Require approval for connector access?", () => {
  for (const engine of engines)
    for (const theme of ["light", "dark"] as const)
      for (const window of WINDOWS)
        for (const state of [
          "before",
          "count",
          "many",
          "none",
          "failed",
        ] as const) {
          const name = `${state}-${engine}-${theme}-${window.width}`;
          test(`is drawn ${state}, in ${engine}, ${theme}, ${window.width}px`, async () => {
            const page = await open(engine, theme, window, state);
            try {
              await shoot(page, `lock-down-${name}`);
              const dialog = page.getByRole("dialog", {
                name: "Require approval for connector access?",
              });
              if (state === "failed")
                await expectSettled(() =>
                  dialog.getByRole("alert").isVisible(),
                ).toBe(true);
              await expectSettled(() =>
                page.evaluate(
                  () => document.documentElement.scrollWidth > innerWidth,
                ),
              ).toBe(false);
              const parts = await bodyAndFooter(page);
              if (!parts) throw new Error("no dialog body or footer");
              // The body never runs under the buttons, and the buttons are on screen.
              if (parts.bodyBottom > parts.footerTop)
                throw new Error(
                  `body ends at ${parts.bodyBottom}, under buttons at ${parts.footerTop}`,
                );
              if (parts.footerBottom > parts.windowHeight)
                throw new Error(
                  `buttons end at ${parts.footerBottom}, below the window at ${parts.windowHeight}`,
                );
            } finally {
              await page.close();
            }
          }, 90_000);
        }
});

/*
 * Once locked, the row under Give Bots access automatically says how many Bots lost which connectors,
 * from what the server took back: a short list and a long one, wrapped inside the row.
 */
describe.skipIf(!asked)("Give Bots access automatically, once locked", () => {
  for (const engine of engines)
    for (const theme of ["light", "dark"] as const)
      for (const window of WINDOWS)
        for (const state of ["count", "many"] as const) {
          const name = `${state}-${engine}-${theme}-${window.width}`;
          test(`says what was taken back, ${state}, in ${engine}, ${theme}, ${window.width}px`, async () => {
            const page = await open(engine, theme, window, state);
            try {
              await page
                .getByRole("button", { name: "Require approval" })
                .click();
              const status = page.getByRole("status");
              await status.waitFor({ state: "attached", timeout: 15_000 });
              await style(page);
              await still(page);
              await shoot(page, `lock-down-lost-${name}`);
              await expectSettled(() => status.isVisible()).toBe(true);
              await expectSettled(() =>
                page
                  .getByRole("switch", {
                    name: "Give Bots access automatically",
                  })
                  .getAttribute("aria-checked"),
              ).toBe("false");
              await expectSettled(() =>
                page.evaluate(
                  () => document.documentElement.scrollWidth > innerWidth,
                ),
              ).toBe(false);
              const box = await status.boundingBox();
              if (!box) throw new Error("the status has no box");
              if (box.x < 0 || box.x + box.width > window.width)
                throw new Error(
                  `status runs from ${box.x} to ${box.x + box.width}, past a ${window.width}px window`,
                );
            } finally {
              await page.close();
            }
          }, 90_000);
        }
});
