import { afterAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";
import { still } from "./page-still";
import { test } from "./renderer-crash";

/**
 * The Vault's Add key form, in a real browser, light and dark, wide and on a phone, in both editions.
 *
 * FOUND IN DOGFOODING (16 Dec 2026): a person was told to put an events app's API key in the Vault.
 * The form offered a Connector key under any provider typed in, and nothing read one: an app's key
 * goes with the app. The form now asks only which AI provider the key is for, and saves a model key.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/add-key-form-layout.test.tsx
 *
 * Chromium by default. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With OPENBOT_APP_SHOTS=<dir>
 * each state is saved as <state>-<edition>-<engine>-<theme>-<width>.png.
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
const THEMES = ["light", "dark"] as const;
const WINDOWS = [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
];
const EDITIONS = [
  { edition: "personal", path: "/settings/vault/new", title: "Add key" },
  { edition: "team", path: "/admin/credentials/new", title: "Add credential" },
] as const;

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "add-key-form-layout.fixture.tsx")],
    target: "browser",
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

let script: string;
if (asked) script = await bundle();
const browsers: Browser[] = [];

afterAll(async () => {
  await Promise.all(browsers.map((browser) => browser.close()));
}, 30_000);

/** Style what is on the page now, as the app's build would have, and wait until it is still. */
async function styled(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
  await page.evaluate(() => document.fonts.ready);
  await still(page);
}

async function launch(name: "chromium" | "webkit"): Promise<Browser> {
  const playwright = await import("playwright-core");
  const engine = playwright[name];
  const browser =
    name === "chromium"
      ? // The CI job installs full Chromium without the headless shell.
        await engine.launch({ channel: "chromium" })
      : await engine.launch();
  browsers.push(browser);
  return browser;
}

async function open(
  browser: Browser,
  theme: (typeof THEMES)[number],
  window: { width: number; height: number },
  path: string,
): Promise<Page> {
  const page = await browser.newPage({
    viewport: window,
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
  await page.goto(`${ORIGIN}${path}?theme=${theme}`, {
    waitUntil: "domcontentloaded",
  });
  return page;
}

async function shoot(page: Page, file: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, file) });
}

describe.skipIf(!asked)("the Vault's Add key form", () => {
  for (const engine of engines)
    for (const theme of THEMES)
      for (const window of WINDOWS)
        for (const { edition, path, title } of EDITIONS) {
          const at = `${edition}-${engine}-${theme}-${window.width}`;

          test(`asks only for the AI provider and the secret, and saves a model key, in ${edition}, ${engine}, ${theme}, ${window.width}px`, async () => {
            const browser = await launch(engine);
            const page = await open(browser, theme, window, path);
            await page
              .getByRole("heading", { name: title, level: 1 })
              .waitFor();
            const provider = page.getByRole("combobox", { name: "Provider" });
            await provider.waitFor();
            await styled(page);
            await shoot(page, `form-${at}.png`);

            // The provider list, open: the AI providers, and nothing else.
            await provider.click();
            await page.getByRole("option").first().waitFor();
            await styled(page);
            await shoot(page, `providers-${at}.png`);
            await expectSettled(() =>
              page.getByRole("option").allTextContents(),
            ).toEqual(["OpenAI", "Anthropic"]);
            await page.keyboard.press("Escape");

            // No type to choose, so no connector key, and no name to make up.
            await expectSettled(() => page.getByRole("combobox").count()).toBe(
              1,
            );
            await expectSettled(() =>
              page.getByRole("combobox", { name: "Type" }).count(),
            ).toBe(0);
            await expectSettled(() =>
              page.getByRole("textbox", { name: "Key ID" }).count(),
            ).toBe(0);

            await page.getByLabel("Secret").fill("sk-only-a-model-key");
            await page.getByRole("button", { name: "Save credential" }).click();
            await page.getByText("The Vault").waitFor();
            expect(
              await page.evaluate(
                () =>
                  (
                    globalThis as unknown as {
                      addKeyWrites: unknown[];
                    }
                  ).addKeyWrites,
              ),
            ).toEqual([
              {
                kind: "model",
                provider: "openai",
                secret: "sk-only-a-model-key",
                metadata: {},
              },
            ]);
            await page.close();
          }, 90_000);
        }
});
