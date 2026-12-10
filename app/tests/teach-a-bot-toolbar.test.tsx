import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { test } from "./renderer-crash";

/**
 * Teach a Bot's browser keeps its address readable on a phone: where the window is too narrow for the
 * address and Record side by side, Record goes to a line of its own under the address, which takes the
 * row. Seen on a phone (390px): Record stayed beside the address and the bar showed "Search or". Held at
 * every width from a phone's to a small tablet's, since where the old bar squeezed depended on the
 * frame around the page.
 *
 * Rendered in a real browser, because whether Record wraps is the browser's to lay out: the real route
 * (routes/_authed/_app/browser.tsx) with the person's browser shown in the page, one empty tab, and
 * Tailwind's build of the app's own stylesheet for the page's classes.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/teach-a-bot-toolbar.test.tsx
 *
 * Chromium by default; OPENBOT_APP_ENGINES=chromium,webkit adds WebKit, as CI runs it.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((engine) => engine.trim())
  .filter((engine) => engine === "chromium" || engine === "webkit") as (
  | "chromium"
  | "webkit"
)[];

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";

/** The vendored marks as data URIs, as Vite's `import.meta.glob` hands them to `@/lib/marks`. */
function marksModule(): string {
  const dir = join(APP, "..", "shared", "marks");
  const marks = Object.fromEntries(
    readdirSync(dir)
      .filter((file) => file.endsWith(".svg"))
      .map((file) => [
        file.replace(".svg", ""),
        `data:image/svg+xml;base64,${readFileSync(join(dir, file)).toString("base64")}`,
      ]),
  );
  return `const marks = ${JSON.stringify(marks)}; export const markFor = (id) => (id && marks[id]) || null;`;
}

async function bundle(): Promise<string> {
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, "teach-a-bot-toolbar.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    // The chat loads a map library only when a Bot draws a map. Nothing here does.
    external: ["maplibre-gl"],
    plugins: [
      {
        name: "marks",
        setup(build) {
          build.onResolve({ filter: /^@\/lib\/marks$/ }, () => ({
            path: "marks",
            namespace: "marks",
          }));
          build.onLoad({ filter: /.*/, namespace: "marks" }, () => ({
            contents: marksModule(),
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

/** Styles every class the page carries now: what opens brings classes of its own. */
async function style(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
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
});

/** Opens the fixture at an address, once the page has drawn `ready`, with the page's classes styled. */
async function open(
  engine: string,
  at: string,
  viewport: { width: number; height: number },
  ready: string,
): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`${engine} did not launch`);
  const page = await browser.newPage({ viewport });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route(`${ORIGIN}/**`, (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/app.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    // The fixture answers the API itself; anything else asked for is not here.
    if (url.pathname.includes("."))
      return route.fulfill({ status: 404, json: { error: "not found" } });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/${at}`);
  await page
    .getByText(ready)
    .first()
    .waitFor({ timeout: 15_000 })
    .catch((error) => {
      throw new Error(`${error.message}\n${errors.join("\n")}`);
    });
  await style(page);
  return page;
}

describe.skipIf(!asked)("Teach a Bot's browser bar", () => {
  for (const engine of engines)
    test(`keeps the address readable at every width, in ${engine}`, async () => {
      const page = await open(
        engine,
        "browser",
        { width: 1280, height: 900 },
        "Teach a Bot",
      );
      try {
        const address = page.getByRole("textbox", { name: "Address" });
        const record = page.getByRole("button", { name: "Record" });
        await address.waitFor();
        await style(page);
        // The column is fitted to the pane by a ResizeObserver: measured once the page has laid out again.
        const resize = async (width: number, height: number) => {
          await page.setViewportSize({ width, height });
          await page.evaluate(
            () =>
              new Promise((done) =>
                requestAnimationFrame(() => requestAnimationFrame(done)),
              ),
          );
        };
        const seen: string[] = [];
        // A phone's widths up to a small tablet's, where the old bar squeezed the address beside Record.
        for (let width = 340; width <= 520; width += 10) {
          await resize(width, 844);
          const field = await address.boundingBox();
          const button = await record.boundingBox();
          if (!field || !button) throw new Error("no address or Record");
          const besideIt = button.y < field.y + field.height;
          // Beside Record only with room to read an address; otherwise Record is on a line of its own.
          if (besideIt && field.width < 160)
            seen.push(`${width}px: ${Math.round(field.width)}px beside Record`);
        }
        expect(seen).toEqual([]);
        // On a window, Record stays on the address's line, where a browser keeps its actions.
        await resize(1280, 900);
        const field = await address.boundingBox();
        const button = await record.boundingBox();
        if (!field || !button) throw new Error("no address or Record");
        expect(Math.round(button.y + button.height / 2)).toBe(
          Math.round(field.y + field.height / 2),
        );
      } finally {
        await page.close();
      }
    }, 60_000);
});
