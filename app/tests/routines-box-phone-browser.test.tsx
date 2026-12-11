import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { launchBrowserEngines } from "./browser-engines";
import { test } from "./renderer-crash";

/**
 * On a phone, the Routines box says its example sentence on one line, inside the box.
 *
 * Reported by the design team on #3236: the box draws its example over the editor, not in it, so
 * the one-line box never grew for it, and on a phone the sentence wrapped and its second line
 * ("9AM") was cut off under the box's edge.
 *
 * Rendered in a real browser, the real page (routines-box-phone.fixture.tsx), with the app's
 * stylesheet: what is under test is what a person sees.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/routines-box-phone-browser.test.tsx
 *
 * Chromium by default; `OPENBOT_APP_ENGINES` selects Chromium, WebKit or both.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";

async function bundle(): Promise<string> {
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, "routines-box-phone.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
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
let css: string;
const engines: [string, Browser][] = [];

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  // Every class the pages here can draw, read from their source.
  const sources = [
    "ui",
    "layout",
    "routines",
    "agents",
    "bot-profile",
    "suggestions",
    "responsibilities",
    // The box: Home's message box, its frame in a `.ts` of its own.
    "channels/composer",
  ]
    .flatMap((dir) =>
      readdirSync(join(APP, "src", "components", dir))
        .filter((file) => /\.tsx?$/.test(file))
        .map((file) => join(APP, "src", "components", dir, file)),
    )
    .flatMap((file) => readFileSync(file, "utf8").split(/[\s"'`]+/));
  css = await stylesheet([...new Set(sources)].sort());
  await launchBrowserEngines(
    await import("playwright-core"),
    process.env.OPENBOT_APP_ENGINES,
    engines,
  );
}, 120_000);

afterAll(async () => {
  for (const [, browser] of engines) await browser.close();
});

/** The app opened on `path`, as wide as OpenBot Desktop's window, or a phone's. */
async function open(
  browser: Browser,
  path: string,
  width = 1000,
): Promise<Page> {
  const page = await browser.newPage({
    viewport: { width, height: 800 },
    deviceScaleFactor: 2,
  });
  page.on("pageerror", (error) => console.error(error));
  const figtree = join(packageDir("@fontsource-variable/figtree"), "files");
  await page.route(`${ORIGIN}/**`, (route) => {
    const at = new URL(route.request().url()).pathname;
    if (at === "/shell.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(figtree, at.split("/").pop() ?? "");
    if (at.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    // Every other address is the app, which reads the address itself.
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${css}</style></head><body class="bg-background text-foreground"><div id="root"></div><script type="module" src="/shell.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}${path}`);
  await page.getByRole("heading", { name: "Routines", level: 1 }).waitFor();
  return page;
}

describe.skipIf(!asked)("Routines box on a phone", () => {
  test("on a phone, the box's example sentence stays on one line inside the box", async () => {
    for (const [engine, browser] of engines) {
      const page = await open(browser, "/routines", 390);
      try {
        const box = page.locator("[data-slot=composer]");
        const example = box.getByText(/^@Assistant check my email/);
        await example.waitFor();
        const frame = await box.boundingBox();
        const words = await example.boundingBox();
        const lineHeight = await example.evaluate((element) =>
          Number.parseFloat(getComputedStyle(element).lineHeight),
        );
        expect({
          engine,
          oneLine: words !== null && words.height <= lineHeight + 1,
          inside:
            frame !== null &&
            words !== null &&
            words.y + words.height <= frame.y + frame.height,
        }).toEqual({ engine, oneLine: true, inside: true });
      } finally {
        await page.close();
      }
    }
  }, 120_000);
});
