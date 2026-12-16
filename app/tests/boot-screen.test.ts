import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page, Route } from "playwright-core";
import { compile } from "tailwindcss";
import { type Mode, scheme } from "../../tokens/src/scheme";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";

/**
 * THE SCREEN BEFORE THE APP: NEVER A BLANK WHITE PAGE.
 *
 * FOUND ON OPENBOT CLOUD, 3 DEC 2026. On a conference's Wi-Fi, OpenBot in a phone's Home Screen app
 * stayed plain white for two minutes, with nothing to press. Every request that reached OpenBot was
 * answered: the app's code had not arrived, and until it does `index.html` drew nothing at all. Now
 * the page draws its ground in the person's theme at once, "Loading…" after a second, and "OpenBot
 * couldn't load" with Try again when the app's code or styles fail to download or the app hasn't
 * started ten seconds in, as Gmail does. It goes the moment the app draws.
 *
 * The page is the app's real `index.html`, with its entry script and stylesheet where Vite's build
 * puts them, a React app standing in for `main.tsx` (`boot-screen.fixture.tsx`) and the app's real
 * stylesheet. The connection is the test's: a file that downloads, one that fails, one that never
 * answers. In Chromium and in WebKit, the engine of Safari and of a phone's Home Screen app.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/boot-screen.test.ts
 *
 * Chromium by default; OPENBOT_APP_ENGINES=chromium,webkit adds WebKit, as CI runs it. With
 * OPENBOT_APP_SHOTS=<dir> the screens are saved as boot-<state>-<engine>-<theme>-<width>.png.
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
const ORIGIN = "https://openbot.test";
const HTML = readFileSync(join(APP, "index.html"), "utf8");
const THEMES = ["light", "dark"] as const satisfies readonly Mode[];
const WIDTHS = {
  phone: { width: 390, height: 844 },
  desktop: { width: 1280, height: 800 },
};

const FAILED = "OpenBot couldn't load";

/** The boot screen's stylesheet, as written in `index.html`. */
function bootStyles(): string {
  const style = /<style>([\s\S]*?)<\/style>/.exec(HTML)?.[1];
  if (!style) throw new Error("index.html has no boot screen stylesheet");
  return style;
}

describe("the screen before the app, as index.html writes it", () => {
  test("its colors are the scheme's tokens, in light and in dark", () => {
    // Every `var(--token, value)`: the app's own token once its stylesheet is in, the scheme's own
    // value until then, light or dark by the rule it is in.
    const rules = [...bootStyles().matchAll(/([^{}]+)\{([^{}]*)\}/g)];
    let read = 0;
    for (const [, selector, body] of rules) {
      const mode: Mode = /\.dark\b/.test(selector ?? "") ? "dark" : "light";
      for (const [, token, value] of (body ?? "").matchAll(
        /var\(--([a-z-]+),\s*(oklch\([^)]*\))\)/g,
      )) {
        read += 1;
        expect({ token, mode, value }).toEqual({
          token,
          mode,
          value: scheme[mode][token as keyof (typeof scheme)[Mode]],
        });
      }
    }
    expect(read).toBeGreaterThan(10);
  });

  test("it says what failed and offers one thing to do, in OpenBot's words", () => {
    expect(HTML).toContain(`<h1>${FAILED}</h1>`);
    expect(HTML).toContain("<p>Check your connection.</p>");
    expect(HTML).toContain(">Try again</button>");
    expect(HTML).not.toMatch(/reload the page/i);
  });

  test("the theme's script stays the page's first, before the boot screen's", () => {
    const first = /<script>([\s\S]*?)<\/script>/.exec(HTML)?.[1] ?? "";
    expect(first).toContain("openbot-theme-choice");
    expect(first).not.toContain("openbot-boot");
    expect(HTML.indexOf("openbot-theme-choice")).toBeLessThan(
      HTML.indexOf("<style>"),
    );
  });
});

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
  const dir = packageDir(name ?? id);
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const subpath = `.${id.slice((name ?? id).length)}`;
  const entry = pkg.exports?.[subpath];
  const file =
    typeof entry === "string"
      ? entry
      : (entry?.style ?? entry?.default ?? pkg.main ?? "index.css");
  return join(dir, file);
}

/** The app's stylesheet, built by Tailwind as the app's build does: its tokens, a skin's, its fonts. */
async function appStylesheet(): Promise<string> {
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
  return compiler.build([]);
}

/** `index.html` as the build writes it: the entry script and the stylesheet at the end of the head. */
function builtPage(): string {
  const entry = '    <script type="module" src="/src/main.tsx"></script>\n';
  if (!HTML.includes(entry) || !HTML.includes("</head>"))
    throw new Error("index.html no longer has the shape this test reads");
  return HTML.replace(entry, "").replace(
    "</head>",
    '<script type="module" crossorigin src="/assets/main.js"></script>\n<link rel="stylesheet" crossorigin href="/assets/main.css">\n</head>',
  );
}

/**
 * How each of the app's two files reaches the page: it downloads, it fails, it never answers, or
 * (the code only) it arrives and never starts the app.
 */
type Delivery = "downloads" | "fails" | "hangs" | "stalls";
type Connection = {
  script: Delivery;
  styles: Delivery;
  /** Page loads, Try again's included. */
  loads: number;
  /** Requests left unanswered, answered (or failed) when the test says. */
  held: Route[];
};

function connection(
  script: Delivery = "downloads",
  styles: Delivery = "downloads",
): Connection {
  return { script, styles, loads: 0, held: [] };
}

const browsers = new Map<string, Browser>();
let appScript = "";
let stylesheet = "";
let page = "";

beforeAll(async () => {
  if (!asked) return;
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "boot-screen.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
  });
  if (!built.success) throw new AggregateError(built.logs, "bundle failed");
  const entry = built.outputs.find((output) => output.kind === "entry-point");
  if (!entry) throw new Error("bundle has no entry point");
  appScript = await entry.text();
  stylesheet = await appStylesheet();
  page = builtPage();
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

function deliver(route: Route, how: Delivery, body: () => Promise<void>) {
  if (how === "fails") return route.abort("internetdisconnected");
  if (how === "hangs") return;
  if (how === "stalls")
    return route.fulfill({
      contentType: "text/javascript",
      body: "await new Promise(() => {});",
    });
  return body();
}

async function open(
  engine: string,
  state: Connection,
  options: {
    theme?: (typeof THEMES)[number];
    size?: keyof typeof WIDTHS;
    clock?: boolean;
  } = {},
): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const tab = await browser.newPage({
    viewport: WIDTHS[options.size ?? "desktop"],
    colorScheme: options.theme ?? "light",
    reducedMotion: "reduce",
  });
  if (options.clock) {
    // Held still, so only `runFor` moves the page's time: a slow test can't use up its seconds.
    const start = new Date("2026-12-03T23:00:00Z");
    await tab.clock.install({ time: start });
    await tab.clock.pauseAt(start);
  }
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await tab.route(`${ORIGIN}/**`, (route) => {
    const where = new URL(route.request().url()).pathname;
    const font = join(inter, where.split("/").pop() ?? "");
    if (/\.woff2?$/.test(where) && existsSync(font))
      return route.fulfill({ path: font });
    if (where === "/assets/main.js") {
      if (state.script === "hangs") state.held.push(route);
      return deliver(route, state.script, () =>
        route.fulfill({ contentType: "text/javascript", body: appScript }),
      );
    }
    if (where === "/assets/main.css") {
      if (state.styles === "hangs") state.held.push(route);
      return deliver(route, state.styles, () =>
        route.fulfill({ contentType: "text/css", body: stylesheet }),
      );
    }
    if (route.request().isNavigationRequest()) {
      state.loads += 1;
      return route.fulfill({
        contentType: "text/html",
        headers: { "cache-control": "no-cache" },
        body: page,
      });
    }
    return route.fulfill({ status: 404, contentType: "text/plain", body: "" });
  });
  await tab.goto(`${ORIGIN}/`, { waitUntil: "commit" });
  return tab;
}

/** "OpenBot couldn't load", as a person sees it. */
function failure(tab: Page) {
  return tab.getByRole("heading", { name: FAILED });
}

async function shot(tab: Page, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await tab.screenshot({ path: join(shots, `${name}.png`) });
}

/** The colour `value` resolves to in this page, as the page writes colours. */
function resolved(tab: Page, value: string): Promise<string> {
  return tab.evaluate((value) => {
    const probe = document.createElement("i");
    probe.style.color = value;
    document.documentElement.append(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  }, value);
}

function background(tab: Page, selector: string): Promise<string> {
  return tab.evaluate(
    (selector) =>
      getComputedStyle(document.querySelector(selector) as Element)
        .backgroundColor,
    selector,
  );
}

describe.skipIf(!asked)("The screen before the app", () => {
  for (const engine of engines) {
    test(`the app's code didn't download: says so with Try again, in its theme, in ${engine}`, async () => {
      for (const theme of THEMES)
        for (const size of ["phone", "desktop"] as const) {
          const state = connection("fails");
          const tab = await open(engine, state, { theme, size });
          try {
            // Well before the ten seconds: the failed download is what tells it.
            // clock: a look for something that may not come, so it stops looking after this long.
            await failure(tab)
              .waitFor({ timeout: 5_000 })
              .catch(() => shot(tab, `boot-failed-${engine}-${theme}-${size}`));
            await shot(tab, `boot-failed-${engine}-${theme}-${size}`);
            await expectSettled(() => failure(tab).isVisible()).toBe(true);
            await expectSettled(() =>
              tab.getByText("Check your connection.").isVisible(),
            ).toBe(true);
            await expectSettled(() =>
              tab.getByRole("button", { name: "Try again" }).isVisible(),
            ).toBe(true);
            // The app's own ground, from its stylesheet, never the browser's white.
            expect(await background(tab, "#openbot-boot")).toBe(
              await background(tab, "body"),
            );
            expect(await background(tab, "#openbot-boot")).toBe(
              await resolved(tab, scheme[theme].background),
            );
          } finally {
            await tab.close();
          }
        }
    }, 60_000);

    test(`the app's styles didn't download: says so, over the unstyled app, in ${engine}`, async () => {
      for (const theme of THEMES) {
        const state = connection("downloads", "fails");
        const tab = await open(engine, state, { theme });
        try {
          await tab.locator("[data-app]").waitFor({ state: "attached" });
          await failure(tab).waitFor();
          await shot(tab, `boot-unstyled-${engine}-${theme}-desktop`);
          // The scheme's own ground, with no stylesheet to read it from.
          expect(await background(tab, "#openbot-boot")).toBe(
            await resolved(tab, scheme[theme].background),
          );
        } finally {
          await tab.close();
        }
      }
    }, 60_000);

    test(`the app's code never answers: "Loading…", then the failure at ten seconds, in ${engine}`, async () => {
      for (const theme of THEMES)
        for (const size of ["phone", "desktop"] as const) {
          const state = connection("hangs");
          const tab = await open(engine, state, { theme, size, clock: true });
          try {
            await tab.locator("#openbot-boot").waitFor({ state: "attached" });
            const loading = tab.getByText("Loading…");
            await expectSettled(() => loading.isVisible()).toBe(false);
            await tab.clock.runFor(1_000);
            await loading.waitFor();
            await tab.clock.runFor(8_000);
            await expectSettled(() => failure(tab).isVisible()).toBe(false);
            await tab.clock.runFor(1_000);
            await failure(tab).waitFor();
            await expectSettled(() => loading.isVisible()).toBe(false);
          } finally {
            for (const route of state.held) await route.abort().catch(() => {});
            await tab.close();
          }
          // A picture of "Loading…", of an app whose code arrived and hasn't started: WebKit takes
          // none while the page is still loading (it waits for the fonts' `ready`, which waits for
          // the page). It draws the screen meanwhile all the same, as a recording of it shows.
          if (shots) {
            const waiting = connection("stalls");
            const real = await open(engine, waiting, { theme, size });
            try {
              await real.getByText("Loading…").waitFor();
              await shot(real, `boot-loading-${engine}-${theme}-${size}`);
            } finally {
              for (const route of waiting.held)
                await route.abort().catch(() => {});
              await real.close();
            }
          }
        }
    }, 90_000);

    test(`the app arriving late still shows, and the screen goes, in ${engine}`, async () => {
      const state = connection("hangs");
      const tab = await open(engine, state, { clock: true });
      try {
        await tab.locator("#openbot-boot").waitFor({ state: "attached" });
        await tab.clock.runFor(10_000);
        await failure(tab).waitFor();
        // The code arrives after all.
        const [held] = state.held;
        if (!held) throw new Error("the app's code was never asked for");
        await held.fulfill({ contentType: "text/javascript", body: appScript });
        state.held = [];
        await tab.getByText("OpenBot is up").waitFor();
        await tab.locator("#openbot-boot").waitFor({ state: "detached" });
      } finally {
        for (const route of state.held) await route.abort().catch(() => {});
        await tab.close();
      }
    }, 60_000);

    test(`Try again loads the page again, and the app comes up, in ${engine}`, async () => {
      const state = connection("fails");
      const tab = await open(engine, state);
      try {
        await failure(tab).waitFor();
        expect(state.loads).toBe(1);
        // The connection is back.
        state.script = "downloads";
        await tab.getByRole("button", { name: "Try again" }).click();
        await tab.getByText("OpenBot is up").waitFor();
        expect(state.loads).toBe(2);
        await tab.locator("#openbot-boot").waitFor({ state: "detached" });
      } finally {
        await tab.close();
      }
    }, 60_000);

    test(`an app that loads never sees the screen, even after ten seconds, in ${engine}`, async () => {
      const state = connection();
      const tab = await open(engine, state, { clock: true });
      try {
        await tab.getByText("OpenBot is up").waitFor();
        await tab.locator("#openbot-boot").waitFor({ state: "detached" });
        await tab.clock.runFor(11_000);
        await expectSettled(() => failure(tab).count()).toBe(0);
        await expectSettled(() =>
          tab.getByText("OpenBot is up").isVisible(),
        ).toBe(true);
      } finally {
        await tab.close();
      }
    }, 60_000);
  }
});
