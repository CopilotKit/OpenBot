import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { BunPlugin } from "bun";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { CORRECTION, FIND_CHANNELS, STILL_GOING } from "./tool-card-fails.data";

/**
 * A tool call whose card throws as it draws, in a real browser.
 *
 * REPORTED FROM OPENBOT DESKTOP ON 8 DECEMBER 2026 (#openbot-dogfooding, "P1: Random Composio
 * error"). A Bot paging through Slack's channels, and one page's step drawn as a red box reading
 * "Couldn't show mcp__composio-slack__SLACK_FIND_CHANNELS. The rest of the conversation is fine.":
 * the id the model was offered, not the step's name, and for good, though the step had its answer.
 * That conversation's arguments and answers draw without a fault in Chromium and WebKit, and the
 * box keeps the exception only in the window's console, so what threw there is not known. What this
 * holds is what a card that throws does now, whatever throws:
 *
 * - Its row is never the conversation's error screen. Only a lone call's own card had a boundary,
 *   and a lone step on an app is a step row now, so a throw in a row took the conversation down.
 * - It is drawn as the call's plain line, named and opening to its answer, as Claude, ChatGPT and
 *   Cursor show a tool result their interface can't draw.
 * - When the plain line throws too, the failure line names the call as the app does: "Slack · Find
 *   channels". Never the id.
 * - A card that threw while its call ran is drawn again from its answer.
 * - The error is told to OpenBot, not only written to the console.
 *
 * The throw is put in by this file's build (`brokenParts`): the step row (`ToolActivity`) or the
 * plain line (`ServerToolLine`) throws for the one step the page names, the rest of the code as it
 * ships. With nothing broken, the same conversation draws as Slack's step, which is the report's
 * conversation drawn as it should be.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/tool-card-fails-browser.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit, which is what
 * OpenBot Desktop draws with on the Mac. With OPENBOT_APP_SHOTS=<dir> each page is saved there.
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
const NAMED = "Couldn't show Slack · Find channels.";
const APP_ERRORS = /^\/api\/v2\/organizations\/[^/]+\/app-errors$/;

/**
 * The step row and the plain line, each throwing for the step `globalThis.__openbotBroken` names:
 * the row by the step's id, the line by its arguments. Everything else in both files is as it ships.
 */
const brokenParts: BunPlugin = {
  name: "broken-parts",
  setup(build) {
    const patch = (
      file: RegExp,
      real: string,
      renamed: string,
      wrapper: string,
    ) =>
      build.onLoad({ filter: file }, async ({ path }) => {
        const source = await Bun.file(path).text();
        if (!source.includes(real))
          throw new Error(`${path} no longer has ${real}`);
        return {
          contents: `${source.replace(real, renamed)}\n${wrapper}`,
          loader: "tsx",
        };
      });
    patch(
      /components\/channels\/tool-activity\.tsx$/,
      "export function ToolActivity(",
      "function ShippedToolActivity(",
      `export function ToolActivity(props: Parameters<typeof ShippedToolActivity>[0]) {
  const rows = (globalThis as { __openbotBroken?: { rows: Set<string> } }).__openbotBroken?.rows;
  if (props.group.steps.some((step) => rows?.has(step.toolCall.id)))
    throw new Error("The step row threw as it drew.");
  return ShippedToolActivity(props);
}`,
    );
    patch(
      /components\/channels\/chat-transcript\.tsx$/,
      "export function ServerToolLine(",
      "function ShippedServerToolLine(",
      `export function ServerToolLine(props: Parameters<typeof ShippedServerToolLine>[0]) {
  const lines = (globalThis as { __openbotBroken?: { lines: Set<string> } }).__openbotBroken?.lines;
  if (props.args !== undefined && lines?.has(props.args))
    throw new Error("The plain line threw as it drew.");
  return ShippedServerToolLine(props);
}`,
    );
  },
};

async function bundle(): Promise<string> {
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, "tool-card-fails.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    plugins: [
      brokenParts,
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

type Opened = {
  page: Page;
  /** The first error report the page sends to OpenBot. */
  reported: Promise<unknown>;
  thrown: string[];
};

async function open(engine: string, query: string): Promise<Opened> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: { width: 1000, height: 1100 },
    reducedMotion: "reduce",
  });
  const { promise: reported, resolve: report } =
    Promise.withResolvers<unknown>();
  const thrown: string[] = [];
  page.on("pageerror", (error) => thrown.push(String(error)));
  const figtree = join(packageDir("@fontsource-variable/figtree"), "files");
  await page.route(`${ORIGIN}/**`, async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === "/transcript.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(figtree, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    // The error report the page sends to OpenBot, taken as the server takes it.
    if (request.method() === "POST" && APP_ERRORS.test(path)) {
      report(request.postDataJSON());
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
  await page.getByText("Can you access Slack?").waitFor({ timeout: 15_000 });
  await style(page);
  return { page, reported, thrown };
}

/** The turn's line opened, so its rows are drawn. */
async function openTurn(page: Page) {
  await page.locator("details:not([open]) > summary").first().click();
  await page.locator("details[open]").first().waitFor({ timeout: 10_000 });
  await style(page);
}

async function shoot(page: Page, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await style(page);
  await still(page);
  await page.screenshot({ path: join(shots, `${name}.png`), fullPage: true });
}

async function words(page: Page): Promise<string> {
  return (await page.locator("body").innerText()).replace(/\s+/g, " ");
}

describe.skipIf(!asked)("a tool call whose card throws", () => {
  for (const engine of engines) {
    test(`the reported conversation draws Slack's step, with nothing failing, in ${engine}`, async () => {
      const { page, thrown } = await open(engine, "break=none");
      try {
        await openTurn(page);
        await shoot(page, `tool-card-none-${engine}`);
        const text = await words(page);
        expect(text).toContain(CORRECTION);
        expect(text).toContain("Find channels");
        expect(text).not.toContain("Couldn't show");
        expect(text).not.toContain(FIND_CHANNELS);
        expect(thrown).toEqual([]);
      } finally {
        await page.close();
      }
    }, 60_000);

    test(`a step row that throws is the step's plain line, and the conversation stays, in ${engine}`, async () => {
      const { page, reported, thrown } = await open(engine, "break=row");
      try {
        await openTurn(page);
        await shoot(page, `tool-card-row-${engine}`);
        const text = await words(page);
        expect(text).toContain(STILL_GOING);
        expect(text).toContain(CORRECTION);
        expect(text).toContain("Find channels");
        expect(text).not.toContain("Couldn't show");
        expect(text).not.toContain(FIND_CHANNELS);
        expect(thrown).toEqual([]);
        // Told to OpenBot, with what threw.
        expect(await reported).toMatchObject({
          source: "error_boundary",
          message: "The step row threw as it drew.",
        });
      } finally {
        await page.close();
      }
    }, 60_000);

    test(`a step whose plain line throws too is named as the app names it, never by its id, in ${engine}`, async () => {
      const { page, thrown } = await open(engine, "break=both");
      try {
        await openTurn(page);
        await shoot(page, `tool-card-both-${engine}`);
        const text = await words(page);
        expect(text).toContain(STILL_GOING);
        expect(text).toContain(CORRECTION);
        expect(text).toContain(
          `${NAMED} The rest of the conversation is fine.`,
        );
        expect(text).not.toContain(FIND_CHANNELS);
        expect(thrown).toEqual([]);
      } finally {
        await page.close();
      }
    }, 60_000);

    test(`a card that threw while its call ran is drawn again from its answer, in ${engine}`, async () => {
      const { page, thrown } = await open(engine, "break=both&live=1");
      try {
        await openTurn(page);
        await page.getByText(NAMED).waitFor({ timeout: 10_000 });
        await shoot(page, `tool-card-running-${engine}`);
        await page.evaluate(() =>
          (window as unknown as { answer: () => void }).answer(),
        );
        await page.getByText(CORRECTION).first().waitFor({ timeout: 10_000 });
        await shoot(page, `tool-card-answered-${engine}`);
        const text = await words(page);
        expect(text).not.toContain("Couldn't show");
        expect(text).not.toContain(FIND_CHANNELS);
        expect(text).toContain("Find channels");
        expect(thrown).toEqual([]);
      } finally {
        await page.close();
      }
    }, 60_000);
  }
});
