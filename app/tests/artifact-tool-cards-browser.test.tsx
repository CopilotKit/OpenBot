import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { artifactRecord, ME, versionContent } from "./artifact-tool-cards.data";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { apiTask } from "./task-report-chip.data";
import { browserBuild } from "./browser-bundle";

/**
 * Every card a Bot's artifact calls draw, in a real browser, from the real transcript, the app's
 * renderers and the app's stylesheet: a made, changed, restored and read artifact, a search, a
 * history, a share, an export, every refusal, a call its turn left behind and one still on its way,
 * beside a task card and a file card of the app's own. Light and dark, in a phone's column and on a
 * wide screen, every card inside the column and none drawn as the answer's JSON.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/artifact-tool-cards-browser.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each page is saved in slices as
 * artifact-tool-cards-<engine>-<theme>-<width>-<n>.png.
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
const WIDTHS = [400, 1440] as const;
const THEMES = ["light", "dark"] as const;
type Theme = (typeof THEMES)[number];
const TASK_READ = /^\/api\/v2\/organizations\/[^/]+\/tasks\/task-done$/;
const ARTIFACT_READ =
  /^\/api\/v2\/organizations\/[^/]+\/artifacts\/([^/]+)(?:\/versions\/(\d+))?$/;

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "artifact-tool-cards.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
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

/** The page's height, tall enough that the whole conversation is laid out at once. */
const HEIGHT = 12000;

async function open(engine: string, theme: Theme, width: number) {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: { width, height: HEIGHT },
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/transcript.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (TASK_READ.test(path) && route.request().method() === "GET")
      return route.fulfill({ json: { task: apiTask("done") } });
    const read = ARTIFACT_READ.exec(path);
    if (read?.[1] && read[2])
      return route.fulfill({
        json: {
          version: {
            version: Number(read[2]),
            author: { kind: "person", personId: "person-dana", name: ME.name },
            note: null,
            createdAt: "2026-11-30T09:58:00.000Z",
            restoredFrom: null,
          },
          content: versionContent(read[1]),
        },
      });
    if (read?.[1])
      return route.fulfill({ json: { artifact: artifactRecord(read[1]) } });
    // The exported file is still there, as the file card asks.
    if (path.includes("/attachments/"))
      return route.fulfill({ status: 200, body: "" });
    if (path.startsWith("/api/"))
      return route.fulfill({ status: 404, json: { detail: "Not found." } });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body class="bg-background text-foreground"><div id="root"></div><script type="module" src="/transcript.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/`);
  await page
    .getByText("Making an artifact", { exact: true })
    .waitFor({ timeout: 15_000 });
  await page
    .locator("[data-slot=task-card][data-state=done]")
    .waitFor({ timeout: 15_000 });
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
  await page.evaluate(() => document.fonts.ready);
  await still(page);
  return page;
}

/** Every artifact card on the page, by its slot, and whether each sits inside the window. */
async function look(page: Page) {
  return page.evaluate(() => {
    const slots = [
      "artifact-card",
      "artifact-rename",
      "artifact-build-warnings",
      "artifact-list",
      "artifact-versions",
      "artifact-share",
      "artifact-export",
      "artifact-pin",
      "artifact-deleted",
      "artifact-duplicate",
      "artifact-access-asked",
      "artifact-requests",
      "artifact-request-declined",
      "comment-preview",
      "artifact-notice",
    ];
    const counts = Object.fromEntries(
      slots.map((slot) => [
        slot,
        document.querySelectorAll(`[data-slot=${slot}]`).length,
      ]),
    );
    const outside = [
      ...document.querySelectorAll(
        slots.map((slot) => `[data-slot=${slot}]`).join(","),
      ),
    ].filter((element) => {
      const box = element.getBoundingClientRect();
      return box.left < -0.5 || box.right > innerWidth + 0.5;
    }).length;
    // Something wider than its card pushes the card's edge, or is cut off at it: named, so a
    // failure says what spilled.
    const spilled = [
      ...document.querySelectorAll(
        slots.map((slot) => `[data-slot=${slot}] *`).join(","),
      ),
    ].flatMap((element) => {
      const card = element.closest(
        slots.map((slot) => `[data-slot=${slot}]`).join(","),
      );
      if (!card) return [];
      const box = element.getBoundingClientRect();
      const frame = card.getBoundingClientRect();
      return box.width > 0 && box.right > frame.right + 0.5
        ? [
            `${card.getAttribute("data-slot")}: ${element.localName}.${[
              ...element.classList,
            ]
              .slice(0, 4)
              .join(".")} (${Math.round(box.right - frame.right)}px)`,
          ]
        : [];
    });
    return {
      counts,
      outside,
      spilled,
      json: document.body.innerText.includes('"ok"'),
      scrollsSideways: document.documentElement.scrollWidth > innerWidth + 0.5,
    };
  });
}

describe.skipIf(!asked)("a Bot's artifact cards in its conversation", () => {
  for (const engine of engines)
    for (const theme of THEMES)
      for (const width of WIDTHS)
        test(`draw in ${engine}, ${theme}, at ${width}px`, async () => {
          const page = await open(engine, theme, width);
          try {
            if (shots) {
              mkdirSync(shots, { recursive: true });
              const tall = await page.evaluate(
                () =>
                  document.querySelector("[data-slot=message-scroller-content]")
                    ?.scrollHeight ?? 0,
              );
              const slice = width < 600 ? 1200 : 1000;
              for (let top = 0, n = 1; top < tall; top += slice, n += 1)
                await page.screenshot({
                  path: join(
                    shots,
                    `artifact-tool-cards-${engine}-${theme}-${width}-${n}.png`,
                  ),
                  clip: {
                    x: 0,
                    y: top,
                    width,
                    height: Math.min(slice, HEIGHT - top),
                  },
                });
            }
            expect(await look(page)).toEqual({
              counts: {
                // Made, edited, a deck updated, restored, a page built with warnings, read.
                "artifact-card": 6,
                "artifact-rename": 1,
                "artifact-build-warnings": 1,
                "artifact-list": 2,
                "artifact-versions": 1,
                "artifact-share": 2,
                "artifact-export": 1,
                // Pinned, and unpinned.
                "artifact-pin": 2,
                "artifact-deleted": 1,
                "artifact-duplicate": 1,
                "artifact-access-asked": 1,
                "artifact-requests": 1,
                "artifact-request-declined": 1,
                // A comment started, one deleted, a thread reopened.
                "comment-preview": 3,
                // The stale write, the two edits, the patch, the two shares not made, the rename
                // that wasn't allowed, the pin that wasn't, the two deletes of an artifact and the
                // delete and the comment of a comment that weren't made.
                "artifact-notice": 12,
              },
              outside: 0,
              spilled: [],
              json: false,
              scrollsSideways: false,
            });
          } finally {
            await page.close();
          }
        }, 120_000);
});
