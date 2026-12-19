import { afterAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { marksPlugin } from "./marks-plugin";
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";

/**
 * The markdown in a Table cell of an interface a Bot draws is drawn, links and all, never shown as
 * its source.
 *
 * Seen on 2026-12-04 (OpenBot Desktop 1.2.11, Designer on Claude Opus 5.5): asked for "the top 10
 * Hacker News stories" as "an interactive visual", the Bot drew a Table whose cells were
 * `[Claude still falls for old jailbreak exploits](<https://…>) · [discuss](<https://…>)`, and the
 * cells showed exactly that, brackets and addresses, with nothing to click. A cell is read as GFM
 * reads one in a markdown table: inline marks only, so "1. Rust" stays words, and a link is the
 * reply's link, in a new tab with no opener and no referrer, never a `javascript:` one.
 *
 * Rendered in a real browser, from the real transcript, catalog and CopilotKit renderer, with
 * CopilotKit's stylesheet and the app's in the order main.tsx imports them.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/a2ui-table-links.test.tsx
 *
 * Chromium by default. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> the conversation is saved as table-links-<engine>-<theme>.png.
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
const STORY = "https://spectrum.ieee.org/claude-jailbreak";

/** The fixture and what it imports, built for a browser. */
async function bundle(): Promise<Map<string, { type: string; body: Blob }>> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "a2ui-table-links.fixture.tsx")],
    target: "browser",
    naming: { entry: "fixture.[ext]", asset: "[name].[ext]" },
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    // The catalog's Map loads it on demand; OpenBot omits Map and does not ship it.
    external: ["maplibre-gl"],
    plugins: [marksPlugin],
  });
  if (!built.success) throw new AggregateError(built.logs, "bundle failed");
  const files = new Map<string, { type: string; body: Blob }>();
  for (const output of built.outputs)
    files.set(`/${basename(output.path)}`, {
      type: output.type,
      body: output,
    });
  return files;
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

let files: Map<string, { type: string; body: Blob }>;
const browsers = new Map<string, Browser>();

async function browserFor(name: "chromium" | "webkit"): Promise<Browser> {
  let browser = browsers.get(name);
  if (!browser) {
    const playwright = await import("playwright-core");
    browser =
      name === "chromium"
        ? // The CI job installs full Chromium without the headless shell.
          await playwright.chromium.launch({ channel: "chromium" })
        : await playwright.webkit.launch();
    browsers.set(name, browser);
  }
  return browser;
}

if (asked) files = await bundle();

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
}, BROWSER_TEARDOWN_MS);

/** The conversation at a chat's width, styled once its interface has drawn. */
async function open(
  engine: "chromium" | "webkit",
  theme: "light" | "dark" = "light",
): Promise<Page> {
  const browser = await browserFor(engine);
  const context = await browser.newContext({
    viewport: { width: 680, height: 900 },
    deviceScaleFactor: 2,
  });
  const page = await context.newPage();
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  // Nothing leaves the machine: a link the test follows lands on a page of its own.
  await context.route(
    (url) => !url.href.startsWith(ORIGIN),
    (route) =>
      route.fulfill({ contentType: "text/html", body: "<p>elsewhere</p>" }),
  );
  await context.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/")
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="en" class="${theme}"><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="/fixture.js"></script></body></html>`,
      });
    const file = files.get(path);
    if (file)
      return file.body
        .arrayBuffer()
        .then((body) =>
          route.fulfill({ contentType: file.type, body: Buffer.from(body) }),
        );
    // Inter, which the app's stylesheet asks for at ./files/.
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    return route.fulfill({ status: 404, body: "" });
  });
  await page.goto(`${ORIGIN}/`);
  // The last cell of the interface: there once the whole of it is drawn.
  await page
    .locator(".a2ui-surface td")
    .filter({ hasText: "Source:" })
    .waitFor();
  const classes = await page.evaluate(() => [
    ...new Set(
      [...document.querySelectorAll("[class]")].flatMap((element) => [
        ...element.classList,
      ]),
    ),
  ]);
  // CopilotKit's stylesheet first, then the app's, as main.tsx imports them.
  await page.addStyleTag({
    content: readFileSync(
      packageStylesheet("@copilotkit/react-core/v2/styles.css"),
      "utf8",
    ),
  });
  await page.addStyleTag({ content: await stylesheet(classes) });
  await page.evaluate(() => document.fonts.ready);
  return page;
}

/** Each body cell of the stories table, as the person reads it. */
function storyCells(page: Page) {
  return page.$$eval(".a2ui-surface table:first-of-type tbody tr", (rows) =>
    rows.map((row) =>
      [...row.querySelectorAll("td")].map((cell) => ({
        text: (cell.textContent ?? "").replace(/\s+/g, " ").trim(),
        html: cell.innerHTML,
      })),
    ),
  );
}

/** Every link in the interface: its words, where it goes and how it opens. */
function links(page: Page) {
  return page.$$eval(".a2ui-surface a", (anchors) =>
    anchors.map((anchor) => ({
      text: anchor.textContent ?? "",
      href: anchor.getAttribute("href") ?? "",
      target: anchor.getAttribute("target"),
      rel: (anchor.getAttribute("rel") ?? "").split(/\s+/).sort().join(" "),
    })),
  );
}

for (const engine of engines) {
  describe.skipIf(!asked)(`a Table's markdown cells, in ${engine}`, () => {
    test("a cell of markdown links is the links, not their source", async () => {
      const page = await open(engine);
      try {
        const [first, second, third] = await storyCells(page);
        // The Bot's cell, as words: the title and "discuss", with nothing of the markdown left.
        expect(first[1].text).toBe(
          "Claude still falls for old jailbreak exploits · discuss",
        );
        // A plain cell, a number and a header are drawn as the catalog draws them.
        expect(first[0].html).toBe("1");
        expect(first[3].html).toBe("Ask HN thread");
        expect(second[1].text).toBe("A guide to parsers (beta) · discuss");

        const drawn = await links(page);
        const opening = { target: "_blank", rel: "noopener noreferrer" };
        expect(drawn).toContainEqual({
          text: "Claude still falls for old jailbreak exploits",
          href: STORY,
          ...opening,
        });
        expect(drawn).toContainEqual({
          text: "discuss",
          href: "https://news.ycombinator.com/item?id=50764475",
          ...opening,
        });
        // An address with brackets in it, kept whole by its angle brackets.
        expect(drawn).toContainEqual({
          text: "A guide to parsers (beta)",
          href: "https://docs.example.com/guide_(beta)",
          ...opening,
        });
        // A bare address is a link, as in a markdown table in a reply.
        expect(drawn).toContainEqual({
          text: "https://example.com/bare",
          href: "https://example.com/bare",
          ...opening,
        });
        // A TableCell's text is drawn the same way.
        expect(drawn).toContainEqual({
          text: "Hacker News",
          href: "https://news.ycombinator.com/",
          ...opening,
        });
        // A script address a model wrote is never a link: its words stay, and nothing runs.
        expect(third[3].text).toBe("a trap and https://example.com/bare");
        for (const link of drawn)
          expect(link.href).not.toMatch(/^\s*(javascript|data|vbscript):/i);

        // Emphasis and code are drawn, not their markers.
        expect(second[3].text).toBe("Hot in rust circles");
        const marks = await page.$eval(
          ".a2ui-surface table:first-of-type tbody tr:nth-child(2) td:nth-child(4)",
          (cell) => ({
            // Streamdown draws bold as a span of its own, as in a reply.
            strong: cell.querySelector('[data-streamdown="strong"]')
              ?.textContent,
            code: cell.querySelector("code")?.textContent,
          }),
        );
        expect(marks).toEqual({ strong: "Hot", code: "rust" });

        // A cell is inline text, as GFM reads a table's: "1." starts no list.
        expect(third[1].text).toBe("1. Not a list, just words");
        await expectSettled(() =>
          page.locator(".a2ui-surface :is(ol, ul, li)").count(),
        ).toBe(0);

        // A press on a link opens its page in a new tab.
        const [tab] = await Promise.all([
          page.waitForEvent("popup"),
          page
            .getByRole("link", {
              name: "Claude still falls for old jailbreak exploits",
            })
            .click(),
        ]);
        await tab.waitForLoadState();
        expect(tab.url()).toBe(STORY);
      } finally {
        await page.context().close();
      }
    }, 60_000);

    test.skipIf(!shots)(
      "screenshots at a chat's width",
      async () => {
        if (!shots) return;
        mkdirSync(shots, { recursive: true });
        for (const theme of ["light", "dark"] as const) {
          const page = await open(engine, theme);
          try {
            // Once the turns have faded in.
            await page.evaluate(() =>
              Promise.all(
                document
                  .getAnimations()
                  .map((animation) =>
                    animation.effect?.getComputedTiming().endTime === Infinity
                      ? animation.cancel()
                      : animation.finish(),
                  ),
              ),
            );
            const bottom = await page.$eval(
              "[data-generative-ui-chat-surface]",
              (frame) => frame.getBoundingClientRect().bottom,
            );
            await page.screenshot({
              path: join(shots, `table-links-${engine}-${theme}.png`),
              clip: { x: 0, y: 0, width: 680, height: Math.ceil(bottom) + 32 },
            });
          } finally {
            await page.context().close();
          }
        }
      },
      120_000,
    );
  });
}
