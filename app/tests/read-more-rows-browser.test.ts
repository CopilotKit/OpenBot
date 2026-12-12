import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";

/**
 * READING MORE OF A LONG ANSWER, IN A REAL BROWSER: EACH ROW LOOKS LIKE THE STEP IT CONTINUES.
 *
 * Found on the speed candidate in Chrome: rows reading on in a web page's answer drew a bare "E"
 * where the page read drew its page icon, only some said which part, and the turn's line counted
 * them as rereads. The turn is bundled from read-more-rows.fixture.tsx with the app's own
 * stylesheet. Opened, each read-more row draws the icon of the step that gave the answer and says
 * what it read, and the one result read back whole is still a reread.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/read-more-rows-browser.test.ts
 *
 * Chromium by default. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit, the engine Safari and OpenBot
 * Desktop draw with. With OPENBOT_APP_SHOTS=<dir> each is saved as read-more-rows-<engine>-<theme>.png.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
// OPENBOT_APP_PR_SHOTS is the app real-browser CI job's, kept as an artifact a pull request links.
const shots = process.env.OPENBOT_APP_SHOTS ?? process.env.OPENBOT_APP_PR_SHOTS;
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((engine) => engine.trim())
  .filter((engine) => engine === "chromium" || engine === "webkit") as (
  | "chromium"
  | "webkit"
)[];

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";
const SIZE = { width: 1024, height: 900 };

/** The fixture bundled for the browser. `@/lib/marks` is Vite's `import.meta.glob`, so no marks. */
async function bundle(): Promise<string> {
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, "read-more-rows.fixture.tsx")],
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

/** Where `@import "<package>[/<file>]"` lands, by the package's `style` export as Vite reads it. */
function packageStylesheet(id: string): string {
  const parts = id.split("/");
  const name = id.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
  const dir = [
    join(APP, "node_modules", name),
    join(APP, "..", "node_modules", name),
  ].find(existsSync);
  if (!dir) throw new Error(`no package for ${id}`);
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
let css = "";

/** The turn, styled, with its steps opened as a person opens them. */
async function open(browser: Browser, theme: "light" | "dark"): Promise<Page> {
  const page = await browser.newPage({
    viewport: SIZE,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/")
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${css}</style></head><body><div id="root"></div><script type="module" src="/transcript.js"></script></body></html>`,
      });
    if (path === "/transcript.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    return route.fulfill({ status: 404, body: "{}" });
  });
  await page.goto(`${ORIGIN}/?theme=${theme}`);
  await page.locator('[data-message-id="asked"]').first().waitFor();
  await still(page);
  // A finished turn folds to one line ("worked through 7 steps"), opened as a person opens it.
  await page
    .locator("summary", { hasText: /worked through/ })
    .first()
    .click();
  await page.locator("ol > li").nth(6).waitFor();
  await still(page);
  return page;
}

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  const playwright = await import("playwright-core");
  for (const engine of engines)
    browsers.set(
      engine,
      engine === "webkit"
        ? await playwright.webkit.launch()
        : await playwright.chromium.launch({ channel: "chromium" }),
    );
  const first = browsers.get(engines[0] ?? "chromium");
  if (!first) throw new Error("no browser");
  const page = await open(first, "light");
  try {
    css = await stylesheet(
      await page.evaluate(() => [
        ...new Set(
          [...document.querySelectorAll("[class]")].flatMap((element) => [
            ...element.classList,
          ]),
        ),
      ]),
    );
  } finally {
    await page.close();
  }
}, 120_000);

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
}, BROWSER_TEARDOWN_MS);

describe.skipIf(!asked)(
  "reading more of a long answer, in a real browser",
  () => {
    for (const engine of engines)
      for (const theme of ["light", "dark"] as const)
        test(`${engine}, ${theme}: each read-more row draws the icon of the step it continues and says what it read`, async () => {
          const browser = browsers.get(engine);
          if (!browser) throw new Error(`no ${engine}`);
          const page = await open(browser, theme);
          try {
            const rows = await page.locator("ol > li").evaluateAll((items) =>
              items.map((item) => {
                const summary = item.querySelector("summary") ?? item;
                const copy = summary.cloneNode(true) as Element;
                for (const hidden of copy.querySelectorAll("[aria-hidden]"))
                  hidden.remove();
                const icon =
                  [...summary.querySelectorAll("svg, img")]
                    .map((mark) =>
                      mark.tagName === "IMG"
                        ? `img:${mark.getAttribute("alt") ?? ""}`
                        : (mark.getAttribute("class") ?? ""),
                    )
                    .find((name) => !name.includes("chevron")) ?? "";
                return { text: copy.textContent?.trim() ?? "", icon };
              }),
            );
            const [pageRead, meetingRead, part, range, search, byCallId, back] =
              rows;
            expect(rows.map((row) => row.text)).toEqual([
              "Read web pagesexample.com",
              expect.stringContaining("Get transcript"),
              "Read more of a long answerRead web pages, part 2 of 3",
              "Read more of a long answerRead web pages, lines 120 to 260",
              'Read more of a long answerGet transcript, search "owner"',
              'Read more of a long answerRead web pages, search "guidance"',
              "Reread an earlier result",
            ]);
            // The page reads draw the page read's icon; the meeting's search, the meeting's mark.
            expect(pageRead?.icon).toContain("file-text");
            for (const row of [part, range, byCallId])
              expect(row?.icon).toBe(pageRead?.icon as string);
            expect(search?.icon).toBe(meetingRead?.icon as string);
            expect(back?.icon).not.toBe(pageRead?.icon as string);
            if (shots) {
              mkdirSync(shots, { recursive: true });
              await page.screenshot({
                path: join(shots, `read-more-rows-${engine}-${theme}.png`),
              });
            }
          } finally {
            await page.close();
          }
        }, 60_000);
  },
);
