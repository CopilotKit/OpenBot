import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { browserBuild } from "./browser-bundle";

/**
 * Reported from OpenBot Desktop connected to OpenBot Cloud (2026-12-03): the strip's foot said
 * "v1.2.10", Cloud's release, while the banner over the page said "OpenBot 1.2.9 is available.
 * Update and restart", the app's own update from an older version. Read together they asked to
 * update from 1.2.10 down to 1.2.9.
 *
 * Inside OpenBot Desktop the page now always shows the app's own version, never the server's,
 * connected or not, and the banner names the app it updates. About OpenBot names both versions
 * (desktop/src-tauri, `desktop_about`). In a browser nothing changed: OpenBot Cloud's strip shows
 * the release the server runs.
 *
 * The whole app, as main.tsx mounts it on app/src/routeTree.gen.ts, against a stand-in server
 * (desktop-versions.fixture.tsx) and, where it is around the page, a stand-in desktop app that
 * answers as desktop/src-tauri/src/desktop_page.rs does, in a real Chromium and WebKit (the engine
 * the Mac window draws with), light and dark, at a desktop width.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/desktop-versions.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> it saves the page and the strip's foot, before anything is asserted
 * (so a run against the code before the change pictures how it looked), as
 * desktop-versions-<case>-<page|foot|help>-<engine>-<theme>.png.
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
const WINDOW = { width: 1440, height: 900 };
const THEMES = ["light", "dark"] as const;
type Theme = (typeof THEMES)[number];

/** What the desktop app around the page says, as desktop_page.rs answers; null for a browser. */
type Desktop = {
  connection: { mode: "connected"; address: string } | { mode: "local" };
  current: string;
  offered: string | null;
} | null;

type Case = {
  name: string;
  server: { version: string; cloud: boolean };
  desktop: Desktop;
};

/** David's: OpenBot Desktop 1.2.8 connected to OpenBot Cloud on 1.2.10, with 1.2.9 out for it. */
const CONNECTED: Case = {
  name: "connected",
  server: { version: "1.2.10", cloud: true },
  desktop: {
    connection: { mode: "connected", address: "https://api.open.bot" },
    current: "1.2.8",
    offered: "1.2.9",
  },
};
/** OpenBot on this computer, the app and the server from one release. */
const SELF_CONTAINED: Case = {
  name: "self-contained",
  server: { version: "1.2.8", cloud: false },
  desktop: { connection: { mode: "local" }, current: "1.2.8", offered: null },
};
/** OpenBot Cloud in a browser: no desktop app around the page. */
const WEB: Case = {
  name: "web",
  server: { version: "1.2.10", cloud: true },
  desktop: null,
};

/**
 * The page's world before it loads: the server's release, and the desktop app when there is one.
 * A command the stand-in has no answer for is refused the way Tauri refuses one it doesn't have.
 */
function world({ server, desktop }: Omit<Case, "name">) {
  (window as unknown as Record<string, unknown>).openbotServer = server;
  if (!desktop) return;
  const answers: Record<string, unknown> = {
    connection:
      desktop.connection.mode === "connected"
        ? {
            mode: "connected",
            address: desktop.connection.address,
            organizationId: null,
          }
        : {
            mode: "local",
            address: null,
            organizationId: null,
            moveToCloud: false,
          },
    update_offer: {
      version: desktop.offered,
      current: desktop.current,
      installing: null,
      updatesItself: true,
      ready: null,
    },
  };
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
    transformCallback: () => 0,
    invoke: async (command: string) => {
      const name = command.replace("plugin:openbot-desktop|", "");
      if (name in answers) return answers[name];
      throw `Command ${command} not found`;
    },
  };
}

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "desktop-versions.fixture.tsx")],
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

const browsers = new Map<string, Browser>();
let script: string;
let css: string;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  css = await stylesheet(await appClasses());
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

async function open(engine: string, theme: Theme, at: Case): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: WINDOW,
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  await page.addInitScript(world, {
    server: at.server,
    desktop: at.desktop,
  });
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

async function shoot(
  page: Page,
  at: Case,
  step: string,
  engine: string,
  theme: Theme,
  clip?: { x: number; y: number; width: number; height: number },
) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({
    path: join(
      shots,
      `desktop-versions-${at.name}-${step}-${engine}-${theme}.png`,
    ),
    clip,
  });
}

/** The strip's foot and the banner's corner, where the two versions were read side by side. */
async function footAndBanner(page: Page) {
  return page.evaluate(() => {
    const strip = document.querySelector('[data-slot="strip"]');
    const box = strip?.getBoundingClientRect();
    return box
      ? { x: 0, y: 0, width: Math.min(innerWidth, 760), height: innerHeight }
      : undefined;
  });
}

/** What the strip's foot, the banner and the page as a whole say. */
async function said(page: Page) {
  return page.evaluate(() => {
    const strip = [...document.querySelectorAll('[data-slot="strip"]')].find(
      (one) => one.getBoundingClientRect().width > 0,
    );
    const version = strip?.querySelector<HTMLElement>(
      '[data-slot="openbot-version"]',
    );
    const box = strip?.getBoundingClientRect();
    const words = version ? document.createRange() : null;
    words?.selectNodeContents(version as HTMLElement);
    const lines = words ? [...words.getClientRects()] : [];
    return {
      strip: version?.textContent ?? null,
      // Whole, inside the strip, on one line.
      inside:
        box !== undefined &&
        lines.every(
          (line) =>
            line.left >= box.left - 0.5 && line.right <= box.right + 0.5,
        ),
      lines: new Set(lines.map((line) => Math.round(line.top))).size,
      banner:
        document.querySelector('[aria-label="OpenBot update"] p')
          ?.textContent ?? null,
      text: document.body.innerText,
    };
  });
}

/** The version at Help's foot in the account menu, as drawn. */
async function helpVersion(page: Page): Promise<string | null> {
  await page.getByRole("button", { name: /Sofía/ }).click();
  await page.getByRole("menuitem", { name: "Help" }).click();
  const help = page.locator('[data-slot="help-version"]');
  await help.waitFor();
  await settled(page);
  return (await help.innerText()).replace(/\s+/g, " ").trim();
}

/**
 * The page drawn: the account, a version at the strip's foot, and the banner when one is offered.
 * Before the change a connected Desktop drew the server's version there, so waiting on any version
 * pictures that too.
 */
async function drawn(page: Page, at: Case) {
  await page.getByRole("button", { name: /Sofía/ }).waitFor();
  if (at.desktop?.offered)
    await page.getByRole("complementary", { name: "OpenBot update" }).waitFor();
  // clock: a look for something that may not come, so it stops looking after this long.
  await page
    .locator('[data-slot="strip"] [data-slot="openbot-version"]')
    .first()
    .waitFor({ timeout: 10_000 })
    .catch(() => {});
  await settled(page);
}

describe.skipIf(!asked)("the versions OpenBot Desktop shows", () => {
  for (const engine of engines)
    for (const theme of THEMES) {
      test(`connected to OpenBot Cloud on v1.2.10, Desktop 1.2.8 shows its own version and offers OpenBot Desktop 1.2.9, in ${engine}, ${theme}`, async () => {
        const page = await open(engine, theme, CONNECTED);
        try {
          await drawn(page, CONNECTED);
          // Before anything is asserted, so the code before the change is pictured too.
          await shoot(page, CONNECTED, "page", engine, theme);
          await shoot(
            page,
            CONNECTED,
            "foot",
            engine,
            theme,
            await footAndBanner(page),
          );
          const now = await said(page);
          expect(now.strip).toBe("v1.2.8");
          expect(now.inside).toBe(true);
          expect(now.lines).toBe(1);
          expect(now.banner).toBe("OpenBot Desktop 1.2.9 is available.");
          // Nothing on screen names a version above the one offered: the server's is in About.
          expect(now.text).not.toContain("1.2.10");

          const help = await helpVersion(page);
          await shoot(page, CONNECTED, "help", engine, theme);
          expect(help).toBe("OpenBot Desktop v1.2.8");
        } finally {
          await page.close();
        }
      }, 120_000);

      test(`with OpenBot on this computer, Desktop shows its own version at the strip's foot, in ${engine}, ${theme}`, async () => {
        const page = await open(engine, theme, SELF_CONTAINED);
        try {
          await drawn(page, SELF_CONTAINED);
          await shoot(page, SELF_CONTAINED, "page", engine, theme);
          const now = await said(page);
          expect(now.strip).toBe("v1.2.8");
          expect(now.inside).toBe(true);
          expect(now.banner).toBeNull();
          expect(await helpVersion(page)).toBe("OpenBot Desktop v1.2.8");
        } finally {
          await page.close();
        }
      }, 120_000);

      test(`OpenBot Cloud in a browser still shows the release the server runs, in ${engine}, ${theme}`, async () => {
        const page = await open(engine, theme, WEB);
        try {
          await drawn(page, WEB);
          await shoot(page, WEB, "page", engine, theme);
          const now = await said(page);
          expect(now.strip).toBe("v1.2.10");
          expect(now.banner).toBeNull();
          expect(await helpVersion(page)).toBe("OpenBot v1.2.10");
        } finally {
          await page.close();
        }
      }, 120_000);
    }
});
