import { afterAll, beforeAll, describe, expect } from "bun:test";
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
 * Reported from OpenBot Desktop with OpenBot on this computer: the account menu said
 * "dev@openbot.local" under the person's name, which read as the account she was signed in with.
 * She looked for Sign out to sign in with another email and found none, and nothing said OpenBot
 * ran on her computer or how to reach her organization's OpenBot.
 *
 * Nobody signs in there, and the email is the server's stand-in for the one person. So the menu says
 * "OpenBot runs on this computer" under the name, and where Sign out sits when there is a sign-in,
 * Connect to an OpenBot opens Settings → Computer at Connection: Move to OpenBot Cloud and Connect
 * to an OpenBot, each saying what it does before anything happens.
 *
 * The whole app, as main.tsx mounts it on app/src/routeTree.gen.ts, against a stand-in server
 * (self-contained-account-menu.fixture.tsx) and desktop app, in a real Chromium and WebKit (the
 * engine the Mac window draws with), light and dark, at a desktop width.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/self-contained-account-menu.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> it saves the open menu, and the page the item opens, as
 * self-contained-<menu|connection>-<engine>-<theme>.png. The menu's is taken before anything is
 * asserted, so a run against the code before the change saves how it looked.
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
const STAND_IN = "dev@openbot.local";

/** What the desktop app says of the earlier OpenBot kept after its move into this one (`earlier_openbot`). */
const KEPT_HERE = {
  said: "Your earlier OpenBot is still on this computer, with its routines off.",
  warning: "Routines are off.",
  question: "Your files are in OpenBot on this computer.",
  stopping: false,
  problem: null,
  openable: false,
};

/**
 * OpenBot Desktop, as the page meets it (`__TAURI_INTERNALS__`): OpenBot runs on this computer, in
 * a build that can connect elsewhere and offers OpenBot Cloud. A command it has no answer for is
 * refused the way Tauri refuses one it doesn't have. `earlier` is what it says of an earlier OpenBot
 * kept on this computer, until Remove; every command it was asked is in `window.askedOfDesktop`.
 */
function desktopApp(earlier: typeof KEPT_HERE | null) {
  const status = {
    openbotRunning: true,
    openbotHeld: true,
    processes: [],
    containers: [],
    intelligenceStack: null,
    intelligenceContainers: [],
    engine: "podman",
    root: "/Users/sofia/OpenBot",
    appPort: 3010,
    version: "1.2.8",
    build: "Built 2026-11-30 from main",
    logFolder: "/Users/sofia/Library/Logs/ai.copilotkit.openbot.desktop",
  };
  const answers: Record<string, unknown> = {
    connection: { mode: "local", address: null, moveToCloud: true },
    status,
    update_offer: { version: null, current: "1.2.8", installing: null },
    usage_data: { shared: true, offByEnvironment: false },
    earlier_openbot: earlier,
    remove_earlier: [],
  };
  const askedOfDesktop: string[] = [];
  const page = window as unknown as Record<string, unknown>;
  page.askedOfDesktop = askedOfDesktop;
  page.__TAURI_INTERNALS__ = {
    transformCallback: () => 0,
    invoke: async (command: string) => {
      const name = command.replace("plugin:openbot-desktop|", "");
      askedOfDesktop.push(name);
      if (name === "remove_earlier") answers.earlier_openbot = null;
      if (name in answers) return answers[name];
      throw `Command ${command} not found`;
    },
  };
}

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [
      join(import.meta.dir, "self-contained-account-menu.fixture.tsx"),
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

/**
 * Every class the app's source could draw, as the app's build scans it. The page has its styles
 * from the first paint, as the real app does: styled after it draws, the page would scroll to
 * Connection and then grow above it as the styles arrived.
 */
async function appClasses(): Promise<string[]> {
  // Not split on single quotes or brackets: an arbitrary variant holds them
  // (`[&_svg:not([class*='size-'])]:size-4`), and cut there it styles nothing.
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

async function open(
  engine: string,
  theme: Theme,
  { at = "/", earlier = null as typeof KEPT_HERE | null } = {},
): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: WINDOW,
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  await page.addInitScript(desktopApp, earlier);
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
  await page.goto(`${ORIGIN}${at}`, { waitUntil: "domcontentloaded" });
  return page;
}

/** The page at rest: its fonts in, and nothing moving. */
async function settled(page: Page) {
  await page.evaluate(() => document.fonts.ready);
  await still(page);
}

async function shoot(page: Page, step: string, engine: string, theme: Theme) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({
    path: join(shots, `self-contained-${step}-${engine}-${theme}.png`),
  });
}

/** The account menu's rows as drawn: each one's words, and whether it sits inside the menu. */
async function menuRows(page: Page) {
  return page.evaluate(() => {
    const menu = document.querySelector('[role="menu"]') as HTMLElement;
    const edge = menu.getBoundingClientRect();
    const rows = [
      ...menu.querySelectorAll<HTMLElement>(
        '[data-slot="account-row"], [role="menuitem"]',
      ),
    ];
    return {
      text: menu.innerText,
      rows: rows.map((row) => row.innerText.replace(/\s+/g, " ").trim()),
      heights: rows
        .filter((row) => row.getAttribute("role") === "menuitem")
        .map((row) => Math.round(row.getBoundingClientRect().height)),
      inside: rows.every((row) => {
        const box = row.getBoundingClientRect();
        return box.left >= edge.left - 0.5 && box.right <= edge.right + 0.5;
      }),
    };
  });
}

describe.skipIf(!asked)(
  "the account menu with OpenBot on this computer",
  () => {
    for (const engine of engines)
      for (const theme of THEMES)
        test(`says OpenBot runs on this computer, not the stand-in email, and Connect to an OpenBot opens the connection choices, in ${engine}, ${theme}`, async () => {
          const page = await open(engine, theme);
          try {
            const account = page.getByRole("button", { name: /Sofía/ });
            await account.waitFor();
            await settled(page);
            await account.click();
            await page.locator('[role="menu"]').waitFor();
            await settled(page);
            // Before anything is asserted, so the code before the change is pictured too.
            await shoot(page, "menu", engine, theme);

            const menu = await menuRows(page);
            expect(menu.text).not.toContain(STAND_IN);
            expect(menu.rows[0]).toBe("S Sofía OpenBot runs on this computer");
            expect(menu.rows.at(-1)).toBe("Connect to an OpenBot");
            expect(menu.rows).not.toContain("Sign out");
            expect(menu.inside).toBe(true);
            // Drawn as every other row of the menu is: one height for all of them.
            expect(new Set(menu.heights).size).toBe(1);

            await page
              .getByRole("menuitem", { name: "Connect to an OpenBot" })
              .click();
            await page.waitForURL(`${ORIGIN}/settings/computer#connection`);
            const move = page.getByRole("button", {
              name: "Move to OpenBot Cloud",
            });
            const connect = page.getByRole("button", {
              name: "Connect to an OpenBot",
            });
            await move.waitFor();
            await connect.waitFor();
            await settled(page);
            await shoot(page, "connection", engine, theme);
            // The page opened at Connection: both choices in view, without scrolling for them.
            await expectSettled(() => move.isVisible()).toBe(true);
            const inView = await page.evaluate(() => {
              const section = document.getElementById("connection");
              if (!section) return false;
              const box = section.getBoundingClientRect();
              return box.top >= -0.5 && box.top < innerHeight / 2;
            });
            expect(inView).toBe(true);
          } finally {
            await page.close();
          }
        }, 120_000);
  },
);

/**
 * An earlier OpenBot can stay after its move into OpenBot on this computer. The move's screen is
 * done then, so Settings → Computer is where the person removes it later.
 */
describe.skipIf(!asked)(
  "Settings → Computer with OpenBot on this computer",
  () => {
    const askedOf = (page: Page) =>
      page.evaluate(
        () =>
          (window as unknown as { askedOfDesktop: string[] }).askedOfDesktop,
      );
    const section = (page: Page) =>
      page.getByRole("heading", { name: "Earlier OpenBot on this computer" });

    for (const engine of engines) {
      test(`an earlier OpenBot kept after its move here is shown, and Remove asks the desktop app, in ${engine}`, async () => {
        const page = await open(engine, "light", {
          at: "/settings/computer",
          earlier: KEPT_HERE,
        });
        try {
          // Below where the section goes, so the picture has it in view.
          await page
            .getByRole("button", { name: "Connect to an OpenBot" })
            .scrollIntoViewIfNeeded();
          await settled(page);
          // Before anything is asserted, so the code before the change is pictured too.
          await shoot(page, "earlier", engine, "light");
          await expectSettled(() => section(page).count()).toBe(1);
          await page.getByText(KEPT_HERE.said).waitFor();
          // Its files are in this OpenBot, not in OpenBot Cloud, and nothing of it opens here.
          await expectSettled(() =>
            page.getByText("once your files are in OpenBot Cloud").count(),
          ).toBe(0);
          await expectSettled(() =>
            page.getByRole("button", { name: "Open earlier OpenBot" }).count(),
          ).toBe(0);
          await page
            .getByRole("button", { name: "Remove earlier OpenBot" })
            .click();
          await expectSettled(() => askedOf(page)).toContain("remove_earlier");
          await expectSettled(() => section(page).count()).toBe(0);
        } finally {
          await page.close();
        }
      }, 120_000);

      // `openable`: this window is on the earlier OpenBot itself, open for a look.
      for (const [name, earlier] of [
        ["with none kept", null],
        ["in the earlier OpenBot itself", { ...KEPT_HERE, openable: true }],
      ] as const)
        test(`${name}, no such section is shown, in ${engine}`, async () => {
          const page = await open(engine, "light", {
            at: "/settings/computer",
            earlier,
          });
          try {
            await page
              .getByRole("button", { name: "Connect to an OpenBot" })
              .waitFor();
            await expectSettled(() => askedOf(page)).toContain(
              "earlier_openbot",
            );
            await settled(page);
            await expectSettled(() => section(page).count()).toBe(0);
          } finally {
            await page.close();
          }
        }, 120_000);
    }
  },
);
