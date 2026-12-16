import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { launchBrowserEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { browserBuild } from "./browser-bundle";

/**
 * A NEW CONVERSATION WITH A BOT OPENS ON THAT BOT'S MODEL, IN A REAL BROWSER.
 *
 * Found in dogfooding (1.2.14, Chrome): a Bot set to one model, opened from the Bots panel's New
 * conversation, showed the catalogue's default ("GPT-5.5 · Low" here) in the model picker, while
 * the first message ran on the Bot's. The picker now shows the Bot's default, GPT-6.1 Terra at High,
 * on the Bots panel's box (`/?bot=`) and on the Bot's Message link (`/channel/new?agent=`), and
 * fits the message box in a phone's width and a desktop's, light and dark.
 *
 * The whole app on its real route tree, against a stand-in server
 * (new-conversation-bot-default.fixture.tsx). What runs is covered by
 * new-conversation-bot-default.test.tsx.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit \
 *     bun test app/tests/new-conversation-bot-default-browser.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> each is saved as bot-default-<engine>-<theme>-<width>-<entry>.png.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";
const THEMES = ["light", "dark"] as const;
const WINDOWS = [
  { width: 390, height: 844 },
  { width: 1440, height: 900 },
];
const ENTRIES = [
  { name: "bots-panel", path: "/?bot=sales" },
  { name: "message-link", path: "/channel/new?agent=sales" },
] as const;

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [
      join(import.meta.dir, "new-conversation-bot-default.fixture.tsx"),
    ],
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
const browsers: [string, Browser][] = [];

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  const playwright = await import("playwright-core");
  await launchBrowserEngines(
    { chromium: playwright.chromium, webkit: playwright.webkit },
    process.env.OPENBOT_APP_ENGINES,
    browsers,
  );
}, 120_000);

afterAll(async () => {
  for (const [, browser] of browsers) await browser.close();
}, BROWSER_TEARDOWN_MS);

async function open(
  browser: Browser,
  path: string,
  theme: (typeof THEMES)[number],
  size: (typeof WINDOWS)[number],
): Promise<Page> {
  const page = await browser.newPage({ viewport: size, colorScheme: theme });
  page.on("pageerror", (error) => console.error(error));
  await page.route(`${ORIGIN}/**`, (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/app.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    if (url.pathname.includes("."))
      return route.fulfill({ status: 404, body: "" });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}${path}`, { waitUntil: "domcontentloaded" });
  return page;
}

describe.skipIf(!asked)(
  "a new conversation with a Bot opens on its model",
  () => {
    test("the picker shows the Bot's default, inside the message box", async () => {
      for (const [engine, browser] of browsers)
        for (const theme of THEMES)
          for (const size of WINDOWS)
            for (const entry of ENTRIES) {
              const page = await open(browser, entry.path, theme, size);
              try {
                const picker = page.getByRole("combobox", {
                  name: "Model: GPT-6.1 Terra, thinking: High",
                });
                await picker
                  .waitFor({ timeout: 15_000 })
                  .catch(async (error) => {
                    if (shots) {
                      mkdirSync(shots, { recursive: true });
                      await page.screenshot({
                        path: join(
                          shots,
                          `bot-default-${engine}-${theme}-${size.width}-${entry.name}-failed.png`,
                        ),
                      });
                    }
                    console.error(
                      await page.evaluate(
                        () =>
                          (window as unknown as { unanswered: string[] })
                            .unanswered,
                      ),
                    );
                    throw error;
                  });
                const classes = await page.evaluate(() =>
                  [...document.querySelectorAll("[class]")].flatMap(
                    (element) => [...element.classList],
                  ),
                );
                await page.addStyleTag({
                  content: await stylesheet([...new Set(classes)]),
                });
                await still(page);
                // Inside the window, not run off its edge.
                const box = await picker.boundingBox();
                expect(box).not.toBeNull();
                if (box) {
                  expect(box.x).toBeGreaterThanOrEqual(0);
                  expect(box.x + box.width).toBeLessThanOrEqual(size.width);
                }
                if (shots) {
                  mkdirSync(shots, { recursive: true });
                  await page.screenshot({
                    path: join(
                      shots,
                      `bot-default-${engine}-${theme}-${size.width}-${entry.name}.png`,
                    ),
                  });
                }
              } finally {
                await page.close();
              }
            }
    }, 240_000);
  },
);
