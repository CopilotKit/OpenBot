import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";

/**
 * A question whose decisions the model wrote as a JSON string, drawn in a real browser.
 *
 * FROM OPENBOT CLOUD, 13 DECEMBER 2026 (1.2.21, web, Chrome): "TypeError: e.parts.map is not a
 * function". A Bot called `ask_person` with `parts` as a string, the question card's `parts.map`
 * threw, and the card's boundary drew the call's plain line and told OpenBot. The card is drawn
 * now from its arguments in the shape it declared (`fitted-arguments.ts`), so the question and its
 * decision are drawn, nothing throws and nothing is reported.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/tool-args-wrong-kind-browser.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit, which is what
 * Safari and OpenBot Desktop draw with on the Mac. With OPENBOT_APP_SHOTS=<dir> each page is saved
 * there.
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
const APP_ERRORS = /^\/api\/v2\/organizations\/[^/]+\/app-errors$/;
const PART = "Apple colour: Which colour of apple do you prefer? (Red, Green)";

async function bundle(): Promise<string> {
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, "tool-args-wrong-kind.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    plugins: [
      // `@/lib/marks` is Vite's `import.meta.glob`, so no brand marks, as in the other browser tests.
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

/** Styled for everything now on the page, as the app's build styles it. */
async function style(page: Page) {
  const classes = await page.evaluate(() => [
    ...new Set(
      [...document.querySelectorAll("[class]")].flatMap((element) => [
        ...element.classList,
      ]),
    ),
  ]);
  await page.addStyleTag({ content: await stylesheet(classes) });
  await page.evaluate(() => document.fonts.ready);
}

type Opened = { page: Page; reports: unknown[]; thrown: string[] };

async function open(engine: string, query: string): Promise<Opened> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: { width: 1000, height: 900 },
    reducedMotion: "reduce",
  });
  const reports: unknown[] = [];
  const thrown: string[] = [];
  page.on("pageerror", (error) => thrown.push(String(error)));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === "/transcript.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    // An error report the page sends to OpenBot, taken as the server takes it.
    if (request.method() === "POST" && APP_ERRORS.test(path)) {
      reports.push(request.postDataJSON());
      return route.fulfill({ status: 204 });
    }
    if (path.startsWith("/api/"))
      return route.fulfill({ status: 404, json: { detail: "Not found." } });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="light" style="color-scheme: light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body class="bg-background text-foreground"><div id="root"></div><script type="module" src="/transcript.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/?${query}`);
  await page
    .getByText("Ask me which apple I like.")
    .waitFor({ timeout: 15_000 });
  await style(page);
  return { page, reports, thrown };
}

/** Every fold on the page opened, so the turn's steps are drawn. */
async function openFolds(page: Page) {
  for (let round = 0; round < 5; round++) {
    const closed = page.locator("details:not([open]) > summary");
    if ((await closed.count()) === 0) break;
    await closed.first().click();
  }
  await style(page);
}

async function shoot(page: Page, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await style(page);
  await still(page);
  await page.screenshot({ path: join(shots, `${name}.png`), fullPage: true });
}

describe.skipIf(!asked)("a question whose decisions came as a string", () => {
  for (const engine of engines) {
    for (const [moment, query] of [
      ["once answered", "live=0"],
      ["while the Bot works", "live=1"],
    ] as const) {
      test(`is drawn as the question, ${moment}, in ${engine}`, async () => {
        const { page, reports, thrown } = await open(engine, query);
        try {
          await openFolds(page);
          const decision = page.getByRole("listitem").filter({ hasText: PART });
          // Waited for, and then looked at, drawn or not: the page is worth seeing either way.
          await decision.waitFor({ timeout: 10_000 }).catch(() => {});
          await shoot(
            page,
            `tool-args-wrong-kind-${query.replace("=", "")}-${engine}`,
          );
          expect(await decision.count()).toBe(1);
          expect(thrown).toEqual([]);
          expect(reports).toEqual([]);
        } finally {
          await page.close();
        }
      }, 60_000);
    }
  }
});
