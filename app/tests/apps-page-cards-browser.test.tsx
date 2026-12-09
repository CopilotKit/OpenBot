import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { launchBrowserEngines } from "./browser-engines";
import { test } from "./renderer-crash";

/**
 * Apps as the design draws it: one page, no tabs. What works for the person comes first, then what
 * one press connects, then the apps that need setup, folded behind their own button; the directory
 * is the last card, and its page leads back here. A card says where it stands, or what pressing it
 * does, on its right. Sign-ins and keys opens each part of the Vault. A search looks through all of
 * it. On a phone a card's state stays on the card, beside its name.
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

describe.skipIf(!asked)("Apps cards", () => {
  test("one page: in use, then one press to connect, then setup folded, the directory last, with counts and Add custom MCP", async () => {
    for (const [engine, browser] of engines) {
      const page = await open(browser, "/connections");
      try {
        await card(page, "notion").waitFor();
        const fold = page.getByRole("button", {
          name: /apps? that needs? setup/,
        });
        const order = await page
          .locator("[data-testid^=account-]")
          .evaluateAll((cards) => cards.map((each) => each.dataset.testid));
        const said = {
          engine,
          tabs: await page.getByRole("tab").count(),
          order,
          count: await page
            .getByText(/^\d+ in use · \d+ in all$/)
            .textContent(),
          fold: await fold.getAttribute("aria-expanded"),
          firecrawl: await card(page, "firecrawl").count(),
          add: await page
            .getByRole("button", { name: "Add custom MCP" })
            .getAttribute("href"),
        };
        expect(said).toEqual({
          engine,
          tabs: 0,
          order: [
            "account-notion",
            "account-parallel-search",
            "account-exa",
            "account-browse",
          ],
          count: "2 in use · 4 in all",
          fold: "false",
          firecrawl: 0,
          add: "/connections/new",
        });
        // Shown, the one that needs setup joins the list, before the directory.
        await fold.click();
        await card(page, "firecrawl").waitFor();
        expect({
          engine,
          fold: await fold.getAttribute("aria-expanded"),
        }).toEqual({
          engine,
          fold: "true",
        });
      } finally {
        await page.close();
      }
    }
  }, 120_000);

  test("a search looks through every app, the folded ones too", async () => {
    for (const [engine, browser] of engines) {
      const page = await open(browser, "/connections");
      try {
        await card(page, "notion").waitFor();
        await page
          .getByRole("textbox", { name: "Search apps" })
          .fill("scraping");
        await card(page, "firecrawl").waitFor();
        expect({
          engine,
          notion: await card(page, "notion").count(),
          count: await page
            .getByText(/^\d+ in use · \d+ in all$/)
            .textContent(),
        }).toEqual({ engine, notion: 0, count: "0 in use · 1 in all" });
      } finally {
        await page.close();
      }
    }
  }, 120_000);

  test("one press on an app to connect adds it, and its card then says it is on", async () => {
    for (const [engine, browser] of engines) {
      const page = await open(browser, "/connections");
      try {
        await card(page, "exa").click();
        await card(page, "exa").getByText("On").waitFor();
        expect({ engine, writes: await writes(page) }).toEqual({
          engine,
          writes: [`POST ${APPS}`],
        });
      } finally {
        await page.close();
      }
    }
  }, 120_000);

  test("Browse apps opens the directory, whose back button leads to Apps", async () => {
    for (const [engine, browser] of engines) {
      const page = await open(browser, "/connections");
      try {
        await page.getByTestId("account-browse").click();
        await page
          .getByRole("heading", { name: "Browse apps", level: 1 })
          .waitFor();
        expect({ engine, path: new URL(page.url()).pathname }).toEqual({
          engine,
          path: "/connections/browse/composio",
        });
        await page.getByRole("button", { name: "Apps", exact: true }).click();
        await card(page, "notion").waitFor();
        expect({ engine, path: new URL(page.url()).pathname }).toEqual({
          engine,
          path: "/connections",
        });
      } finally {
        await page.close();
      }
    }
  }, 120_000);

  test("Sign-ins and keys opens each part of the Vault", async () => {
    for (const [engine, browser] of engines) {
      const page = await open(browser, "/connections");
      try {
        await page.getByRole("link", { name: /^Keys/ }).click();
        await page.getByRole("heading", { name: "Vault" }).waitFor();
        const at = new URL(page.url());
        expect({ engine, path: at.pathname, hash: at.hash }).toEqual({
          engine,
          path: "/settings/vault",
          hash: "#keys",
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
        const notion = card(page, "notion");
        await notion.waitFor();
        const box = await notion.boundingBox();
        const state = await notion.getByText("Connected").boundingBox();
        const name = await notion
          .getByText("Notion", { exact: true })
          .boundingBox();
        const fits =
          box !== null &&
          state !== null &&
          name !== null &&
          state.x + state.width <= box.x + box.width &&
          state.x > name.x &&
          state.y < name.y + name.height + 24;
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth > window.innerWidth,
        );
        expect({ engine, fits, overflow }).toEqual({
          engine,
          fits: true,
          overflow: false,
        });
      } finally {
        await page.close();
      }
    }
  }, 120_000);
});
