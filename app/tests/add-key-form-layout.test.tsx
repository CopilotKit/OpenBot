import { afterAll, describe, expect } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";
import { styler } from "./page-style";
import { test } from "./renderer-crash";

const styled = styler({ settle: "still" });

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

let script: string;
if (asked) script = await bundle();
const browsers: Browser[] = [];

afterAll(async () => {
  await Promise.all(browsers.map((browser) => browser.close()));
}, 30_000);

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
