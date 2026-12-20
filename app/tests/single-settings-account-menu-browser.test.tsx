import { afterAll, beforeAll, describe } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { launchBrowserEngines, selectedEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";

/**
 * The account menu lists Settings once, for an admin too, and Admin is reached through Settings.
 *
 * Asked for in #openbot-dogfooding (Atai, 2026-12-09, approved by David): Settings has a Personal
 * and Admin switch at the top of its sidebar, so the account menu listing Admin and Settings side by
 * side said the same thing twice. Notion and Linear do the same: one Settings in the menu, with the
 * workspace's admin pages inside it.
 *
 * The whole app, as main.tsx mounts it on app/src/routeTree.gen.ts, against a stand-in team-edition
 * server (single-settings-account-menu.fixture.tsx), in a real Chromium and WebKit (the engine
 * OpenBot Desktop's Mac window draws with), light and dark:
 *
 * - An admin opens the account menu and finds one Settings and no Admin. Settings opens on Personal,
 *   and the switch at the top of its sidebar goes to Admin, at /admin, in one press.
 * - A member's menu has Settings and no Admin, as it always had, and their Settings has no switch.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/single-settings-account-menu-browser.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> it saves the open menu as
 * single-settings-menu-<role>-<engine>-<theme>.png, taken before anything is asserted, so a run
 * against the code before the change saves how it looked.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";
const WINDOW = { width: 1440, height: 900 };
const THEMES = ["light", "dark"] as const;
type Theme = (typeof THEMES)[number];
type Role = "admin" | "member";

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [
      join(import.meta.dir, "single-settings-account-menu.fixture.tsx"),
    ],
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

async function open(engine: string, role: Role, theme: Theme): Promise<Page> {
  const browser = browsers.find(([name]) => name === engine)?.[1];
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: WINDOW,
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  await page.addInitScript((who) => {
    (window as unknown as { openbotTestRole: string }).openbotTestRole = who;
  }, role);
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, (route) => {
    const where = new URL(route.request().url()).pathname;
    if (where === "/app.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    if (where === "/app.css")
      return route.fulfill({ contentType: "text/css", body: css });
    const font = join(inter, where.split("/").pop() ?? "");
    if (where.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (where.includes(".")) return route.fulfill({ status: 404, body: "" });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/`, { waitUntil: "domcontentloaded" });
  return page;
}

/** The page at rest: its fonts in, and nothing moving. */
async function settled(page: Page) {
  await page.evaluate(() => document.fonts.ready);
  await still(page);
}

/** Opens the account menu from the person's row at the foot of the sidebar, and pictures it. */
async function openAccountMenu(
  page: Page,
  role: Role,
  engine: string,
  theme: Theme,
) {
  const account = page.getByRole("button", { name: /Tyler Reed/ });
  await account.waitFor();
  await settled(page);
  await account.click();
  const menu = page.getByRole("menu");
  await menu.waitFor();
  // Settings is in every person's menu, before and after the change: the menu has its rows.
  await menu.getByRole("menuitem", { name: "Settings" }).waitFor();
  await settled(page);
  if (shots) {
    mkdirSync(shots, { recursive: true });
    await page.screenshot({
      path: join(shots, `single-settings-menu-${role}-${engine}-${theme}.png`),
    });
  }
  return menu;
}

describe.skipIf(!asked)("one Settings in the account menu", () => {
  for (const engine of selectedEngines(process.env.OPENBOT_APP_ENGINES))
    for (const theme of THEMES) {
      test(`an admin finds one Settings and no Admin, and reaches Admin through Settings' switch, in ${engine}, ${theme}`, async () => {
        const page = await open(engine, "admin", theme);
        try {
          const menu = await openAccountMenu(page, "admin", engine, theme);
          await expectSettled(() =>
            menu.getByRole("menuitem", { name: "Settings" }).count(),
          ).toBe(1);
          await expectSettled(() =>
            menu.getByRole("menuitem", { name: "Admin" }).count(),
          ).toBe(0);
          await expectSettled(() =>
            menu.locator('a[href="/admin"]').count(),
          ).toBe(0);

          await menu.getByRole("menuitem", { name: "Settings" }).click();
          await page.waitForURL(`${ORIGIN}/settings`);
          const switcher = page.getByRole("navigation", {
            name: "Settings or Admin",
          });
          const personal = switcher.getByRole("tab", { name: "Personal" });
          const admin = switcher.getByRole("tab", { name: "Admin" });
          await admin.waitFor();
          await expectSettled(() =>
            personal.getAttribute("aria-selected"),
          ).toBe("true");

          await admin.click();
          await page.waitForURL(`${ORIGIN}/admin`);
          await page
            .getByRole("tab", { name: "Admin", selected: true })
            .waitFor();
        } finally {
          await page.close();
        }
      }, 120_000);

      test(`a member's menu has Settings and no Admin, and their Settings has no switch, in ${engine}, ${theme}`, async () => {
        const page = await open(engine, "member", theme);
        try {
          const menu = await openAccountMenu(page, "member", engine, theme);
          await expectSettled(() =>
            menu.getByRole("menuitem", { name: "Settings" }).count(),
          ).toBe(1);
          await expectSettled(() =>
            menu.getByRole("menuitem", { name: "Admin" }).count(),
          ).toBe(0);

          await menu.getByRole("menuitem", { name: "Settings" }).click();
          await page.waitForURL(`${ORIGIN}/settings`);
          await page.getByRole("link", { name: "Back to app" }).waitFor();
          await settled(page);
          await expectSettled(() =>
            page.getByRole("navigation", { name: "Settings or Admin" }).count(),
          ).toBe(0);
          await expectSettled(() =>
            page.getByRole("tab", { name: "Admin" }).count(),
          ).toBe(0);
        } finally {
          await page.close();
        }
      }, 120_000);
    }
});
