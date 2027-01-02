import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { setDefaultTimeout, test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";

// Past its longest wait, 15 s for a screen to be drawn (scripts/test-waits.ts).
setDefaultTimeout(30_000);

/**
 * Admin's page of an app added by its address and reached as the person asking, in a real browser:
 * the Connection card's "How this is reached" row says how, shows where the token comes from, and
 * names it on the right. A server reached through the app OpenBot is part of names the host of its
 * token endpoint (`auth.example.com`); one reached through Microsoft Entra names Microsoft Entra,
 * beside its scope. Neither offers a token to paste. In the app's stylesheet, light and dark, at a
 * laptop's width and a phone's: nothing scrolls sideways and the row is whole inside the window.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/reached-as-the-person-browser.test.tsx
 *
 * Chromium by default. With OPENBOT_APP_SHOTS=<dir> each page is saved as
 * reached-as-the-person-<app>-<engine>-<theme>-<width>.png.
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
const SCRIPT = "/reached-as-the-person.js";

/** The fixture bundled for the browser. `@/lib/marks` is Vite's `import.meta.glob`, so no marks. */
async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [
      join(import.meta.dir, "reached-as-the-person-browser.fixture.tsx"),
    ],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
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
let script = "";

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

/** The app's page, styled and still, once its "How this is reached" row (or `drawn`) is drawn. */
async function open(
  engine: string,
  theme: "light" | "dark",
  window: { width: number; height: number },
  app: string,
  drawn = "How this is reached",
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
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === SCRIPT)
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    // The fixture answers the API itself; anything that reaches the network has nowhere to go.
    if (path.startsWith("/api/")) return route.fulfill({ status: 404 });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="${SCRIPT}"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/?app=${app}&theme=${theme}`);
  await page.getByText(drawn, { exact: true }).waitFor({ timeout: 15_000 });
  await restyle(page);
  return page;
}

/** The app's stylesheet for every class drawn now, such as a screen opened since, and still. */
async function restyle(page: Page): Promise<void> {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
  await page.evaluate(() => document.fonts.ready);
  await still(page);
}

type Row = {
  description: string;
  source: string;
  badge: string;
  inside: boolean;
};

/** The Connection card's description and its "How this is reached" row, as drawn. */
function read(page: Page): Promise<{ card: string; row: Row | null }> {
  return page.evaluate(() => {
    const words = (node: Element | null | undefined) =>
      (node?.textContent ?? "").replace(/\s+/g, " ").trim();
    const title = [
      ...document.querySelectorAll('[data-slot="item-title"]'),
    ].find((node) => words(node) === "How this is reached");
    const item = title?.closest('[data-slot="item"]');
    const section = [...document.querySelectorAll("section")].find((node) =>
      [...node.querySelectorAll("h2, h3")].some(
        (heading) => words(heading) === "Connection",
      ),
    );
    const card =
      words(
        [...(section?.querySelectorAll("p") ?? [])].find(
          (p) => !p.closest('[data-slot="item"]'),
        ),
      ) ?? "";
    if (!item) return { card, row: null };
    const box = item.getBoundingClientRect();
    return {
      card,
      row: {
        description: words(
          item.querySelector('[data-slot="item-description"]'),
        ),
        source: words(item.querySelector("code")),
        badge: words(item.querySelector('[data-slot="item-actions"]')),
        inside: box.left >= 0 && box.right <= innerWidth + 0.5,
      },
    };
  });
}

const EXPECTED = {
  orders: {
    card: "This server answers as whoever is asking. Each call carries that person's token from the app OpenBot is part of. A Bot only sees what they can see.",
    row: {
      description:
        "As the person asking, through the app OpenBot is part of. There is no token to paste.",
      source: "https://auth.example.com/oauth/token",
      badge: "auth.example.com",
      inside: true,
    },
  },
  sharepoint: {
    card: "This server answers as whoever is asking. Each call carries a token Microsoft Entra issues for that person, so a Bot only sees what they can see.",
    row: {
      description:
        "As the person asking, through their Microsoft sign-in. There is no token to paste.",
      source: "api://sharepoint-mcp/.default",
      badge: "Microsoft Entra",
      inside: true,
    },
  },
} as const;

describe.skipIf(!asked)(
  "an app reached as the person asking, on Admin's page",
  () => {
    for (const engine of engines)
      for (const theme of ["light", "dark"] as const)
        for (const window of [
          { width: 1440, height: 900 },
          { width: 390, height: 844 },
        ])
          for (const app of ["orders", "sharepoint"] as const)
            test(`${app === "orders" ? "through the app OpenBot is part of" : "through Microsoft Entra"}, in ${engine}, ${theme}, ${window.width}px`, async () => {
              const page = await open(engine, theme, window, app);
              try {
                if (shots) {
                  mkdirSync(shots, { recursive: true });
                  await page.screenshot({
                    path: join(
                      shots,
                      `reached-as-the-person-${app}-${engine}-${theme}-${window.width}.png`,
                    ),
                    fullPage: true,
                  });
                }
                const sideways = await page.evaluate(
                  () => document.documentElement.scrollWidth > innerWidth,
                );
                expect(sideways).toBe(false);
                expect(await read(page)).toEqual(EXPECTED[app]);
                // Nothing to paste: no row offers a token.
                await expectSettled(() =>
                  page.getByText("Access token", { exact: true }).count(),
                ).toBe(0);
                // The other way in is not offered beside it.
                const other =
                  app === "orders" ? "Microsoft Entra" : "auth.example.com";
                await expectSettled(() =>
                  page.getByText(other, { exact: true }).count(),
                ).toBe(0);
              } finally {
                await page.close();
              }
            });
  },
);

/*
 * A server added by its address and reached on a shared key, where the deployment can reach it as
 * the person asking instead: the row offering it, and the screen it opens, whole inside the window.
 */
describe.skipIf(!asked)(
  "reaching a server on a shared key as the person asking instead, on Admin's page",
  () => {
    for (const engine of engines)
      for (const theme of ["light", "dark"] as const)
        for (const window of [
          { width: 1440, height: 900 },
          { width: 390, height: 844 },
        ])
          test(`the offer and its screen, in ${engine}, ${theme}, ${window.width}px`, async () => {
            const page = await open(
              engine,
              theme,
              window,
              "wiki",
              "Reach as the person asking",
            );
            try {
              const shot = async (name: string) => {
                if (!shots) return;
                mkdirSync(shots, { recursive: true });
                await page.screenshot({
                  path: join(
                    shots,
                    `host-token-${name}-${engine}-${theme}-${window.width}.png`,
                  ),
                  fullPage: true,
                });
              };
              await shot("offer");
              const sideways = () =>
                page.evaluate(
                  () => document.documentElement.scrollWidth > innerWidth,
                );
              expect(await sideways()).toBe(false);
              await page
                .getByRole("link", { name: /Reach as the person asking/ })
                .click();
              await page.waitForURL("**/admin/plugins/wiki/host-token");
              const endpoint = page.getByLabel("Token endpoint");
              await endpoint.waitFor();
              await restyle(page);
              await shot("screen");
              expect(await sideways()).toBe(false);
              const box = await endpoint.boundingBox();
              expect(box).not.toBeNull();
              if (box) {
                expect(box.x).toBeGreaterThanOrEqual(0);
                expect(box.x + box.width).toBeLessThanOrEqual(
                  window.width + 0.5,
                );
              }
            } finally {
              await page.close();
            }
          });
  },
);
