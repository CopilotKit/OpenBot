import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { launchBrowserEngines } from "./browser-engines";
import { test } from "./renderer-crash";

/**
 * Apps, drawn as the design draws its cards, working as it always has: every app is a card, two to
 * a row and 8px apart, with its mark on a tile, and where it stands (Connected, On) or what pressing
 * it does (Connect) on its right, beside its name, where the tile used to say it on a strip under
 * it. Pressing a card that connects still connects, in one press. On a phone the state stays on the
 * card, beside the name.
 *
 * Rendered in a real browser, the real pages (apps-page-cards.fixture.tsx): what is under test is
 * what a person sees and presses. Only OpenBot's API is the fixture's.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/apps-page-cards-browser.test.tsx
 *
 * Chromium by default; `OPENBOT_APP_ENGINES` selects Chromium, WebKit or both.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";
const APPS = "/api/v2/organizations/default/apps";

async function bundle(): Promise<string> {
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, "apps-page-cards.fixture.tsx")],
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
  const sources = ["ui", "layout", "connections", "plugins"]
    .flatMap((dir) =>
      readdirSync(join(APP, "src", "components", dir))
        .filter((file) => file.endsWith(".tsx"))
        .map((file) => join(APP, "src", "components", dir, file)),
    )
    .concat(
      join(APP, "src", "routes", "_authed", "_app", "connections.index.tsx"),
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
  await page.getByRole("heading", { level: 1 }).first().waitFor();
  return page;
}

/** One app's card, by the test id the page gives it. */
function card(page: Page, key: string) {
  return page.getByTestId(`account-${key}`);
}

/** The writes the page sent, as `METHOD /path`. */
function writes(page: Page): Promise<string[]> {
  return page.evaluate(
    () => (window as unknown as { writes: string[] }).writes,
  );
}

/**
 * Where a card's state or action sits against its name: to the right of it, overlapping its band
 * of the card, and inside the card.
 */
async function beside(page: Page, key: string, state: string, name: string) {
  const box = await card(page, key).boundingBox();
  const what = await card(page, key)
    .getByText(state, { exact: true })
    .boundingBox();
  const title = await card(page, key)
    .getByText(name, { exact: true })
    .boundingBox();
  return (
    box !== null &&
    what !== null &&
    title !== null &&
    what.x > title.x + title.width &&
    what.y < title.y + title.height + 24 &&
    what.x + what.width <= box.x + box.width &&
    what.y + what.height <= box.y + box.height
  );
}

describe.skipIf(!asked)("Apps cards", () => {
  test("every app is a card, two to a row 8px apart, its state beside its name", async () => {
    for (const [engine, browser] of engines) {
      const page = await open(browser, "/connections");
      try {
        await card(page, "notion").waitFor();
        const notion = await card(page, "notion").boundingBox();
        const parallel = await card(page, "parallel-search").boundingBox();
        expect({
          engine,
          sameRow:
            notion !== null &&
            parallel !== null &&
            Math.abs(notion.y - parallel.y) < 1,
          gap:
            notion !== null && parallel !== null
              ? Math.round(parallel.x - (notion.x + notion.width))
              : null,
          connected: await beside(page, "notion", "Connected", "Notion"),
          on: await beside(page, "parallel-search", "On", "Parallel Search"),
        }).toEqual({
          engine,
          sameRow: true,
          gap: 8,
          connected: true,
          on: true,
        });
      } finally {
        await page.close();
      }
    }
  }, 120_000);

  test("Connect is on the card's right, and pressing the card still connects it in one press", async () => {
    for (const [engine, browser] of engines) {
      const page = await open(browser, "/connections?view=catalogue");
      try {
        await card(page, "exa").waitFor();
        const right = await beside(page, "exa", "Connect", "Exa Search");
        await card(page, "exa").click();
        await page.waitForFunction(
          () => (window as unknown as { writes: string[] }).writes.length > 0,
        );
        expect({ engine, right, writes: await writes(page) }).toEqual({
          engine,
          right: true,
          writes: [`POST ${APPS}`],
        });
      } finally {
        await page.close();
      }
    }
  }, 120_000);

  test("on Browse apps an app is a card as on Apps: its actions under its name, Connect on its right", async () => {
    for (const [engine, browser] of engines) {
      const page = await open(browser, "/connections/browse/composio");
      try {
        const linear = page.getByTestId("directory-linear");
        await linear.waitFor();
        const box = await linear.boundingBox();
        const name = await linear
          .getByText("Linear", { exact: true })
          .boundingBox();
        const actions = await linear.getByText("20 actions").boundingBox();
        const connect = await linear
          .getByRole("button", { name: "Connect Linear" })
          .boundingBox();
        expect({
          engine,
          card: await linear.getAttribute("data-variant"),
          actionsUnderName:
            name !== null && actions !== null && actions.y > name.y + 1,
          connectBeside:
            box !== null &&
            name !== null &&
            connect !== null &&
            connect.x > name.x + name.width &&
            connect.x + connect.width <= box.x + box.width &&
            connect.y < box.y + box.height / 2 + connect.height,
        }).toEqual({
          engine,
          card: "card",
          actionsUnderName: true,
          connectBeside: true,
        });
      } finally {
        await page.close();
      }
    }
  }, 120_000);

  test("on a phone, a card's state stays on the card, beside its name", async () => {
    for (const [engine, browser] of engines) {
      const page = await open(browser, "/connections", 390);
      try {
        await card(page, "notion").waitFor();
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth > window.innerWidth,
        );
        expect({
          engine,
          beside: await beside(page, "notion", "Connected", "Notion"),
          overflow,
        }).toEqual({ engine, beside: true, overflow: false });
      } finally {
        await page.close();
      }
    }
  }, 120_000);
});
