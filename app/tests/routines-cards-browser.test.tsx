import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { launchBrowserEngines } from "./browser-engines";
import { test } from "./renderer-crash";

/**
 * Routines as the design draws it: every routine is a card of its own, in one list across the
 * person's Bots. A card names its Bot (opening that Bot's own Routines page) and its conversation,
 * says how its last run went and when it runs next, and does what its page does right there: Run
 * now, History (its page, at its runs), Delete (asked first), and its switch. A Bot's own Routines
 * page draws the same cards without the Bot. On a phone the card's actions stay on one line.
 *
 * Rendered in a real browser, the real pages (routines-cards.fixture.tsx): what is under test is
 * what a person sees and presses. Only OpenBot's API is the fixture's.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/routines-cards-browser.test.tsx
 *
 * Chromium by default; `OPENBOT_APP_ENGINES` selects Chromium, WebKit or both.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";
const ROUTINES = "/api/v2/organizations/default/routines";

async function bundle(): Promise<string> {
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, "routines-cards.fixture.tsx")],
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

/** One routine's card, by its name. */
function card(page: Page, name: string) {
  return page.getByRole("group", { name, exact: true });
}

/** The writes the page sent, as `METHOD /path`. */
function writes(page: Page): Promise<string[]> {
  return page.evaluate(
    () => (window as unknown as { writes: string[] }).writes,
  );
}

describe.skipIf(!asked)("Routines cards", () => {
  test("every routine is a card naming its Bot and its conversation, in one list, with New routine on the title row", async () => {
    for (const [engine, browser] of engines) {
      const page = await open(browser, "/routines");
      try {
        const leads = card(page, "Morning leads");
        await leads.waitFor();
        const said = {
          engine,
          cards: await page.locator("[data-routine-state]").count(),
          bot: await leads
            .getByRole("link", { name: "Personal Assistant" })
            .getAttribute("href"),
          conversation: await leads
            .getByRole("link", { name: "Leads", exact: true })
            .getAttribute("href"),
          next: await leads.getByText("Next run in 3 days").count(),
          on: await leads
            .getByRole("switch", { name: "Morning leads" })
            .getAttribute("aria-checked"),
          // A paused routine can't be run until it is turned on.
          pausedRuns: await card(page, "Weekly feedback")
            .getByRole("button", { name: "Run now: Weekly feedback" })
            .isDisabled(),
          // The page's add action, a link drawn as the page's button (`PageAddButton`).
          newRoutine: await page
            .getByRole("button", { name: "New routine" })
            .getAttribute("href"),
        };
        expect(said).toEqual({
          engine,
          cards: 2,
          bot: "/bots/pa/routines",
          conversation: "/channel/c-leads",
          next: 1,
          on: "true",
          pausedRuns: true,
          newRoutine: "/routines/new",
        });
      } finally {
        await page.close();
      }
    }
  }, 120_000);

  test("Run now on a card starts it, and the card says it is running", async () => {
    for (const [engine, browser] of engines) {
      const page = await open(browser, "/routines");
      try {
        const leads = card(page, "Morning leads");
        await leads
          .getByRole("button", { name: "Run now: Morning leads" })
          .click();
        await leads.getByRole("status").waitFor();
        await leads.getByText("Running now").waitFor();
        expect({ engine, writes: await writes(page) }).toEqual({
          engine,
          writes: [`POST ${ROUTINES}/leads/run`],
        });
      } finally {
        await page.close();
      }
    }
  }, 120_000);

  test("History opens the routine's page at its runs", async () => {
    for (const [engine, browser] of engines) {
      const page = await open(browser, "/routines");
      try {
        await card(page, "Morning leads")
          .getByRole("link", { name: "History: Morning leads" })
          .click();
        await page.getByRole("heading", { name: "Runs" }).waitFor();
        const at = new URL(page.url());
        expect({ engine, path: at.pathname, hash: at.hash }).toEqual({
          engine,
          path: "/routines/schedules/leads",
          hash: "#runs",
        });
      } finally {
        await page.close();
      }
    }
  }, 120_000);

  test("Delete asks first, then deletes it, and its card goes", async () => {
    for (const [engine, browser] of engines) {
      const page = await open(browser, "/routines");
      try {
        await card(page, "Morning leads")
          .getByRole("button", { name: "Delete: Morning leads" })
          .click();
        const question = page.getByRole("dialog", {
          name: "Delete “Morning leads”?",
        });
        await question.waitFor();
        // Asking sends nothing.
        expect({ engine, asked: await writes(page) }).toEqual({
          engine,
          asked: [],
        });
        await question.getByRole("button", { name: "Delete" }).click();
        await card(page, "Morning leads").waitFor({ state: "detached" });
        expect({ engine, writes: await writes(page) }).toEqual({
          engine,
          writes: [`DELETE ${ROUTINES}/leads`],
        });
        expect(await page.locator("[data-routine-state]").count()).toBe(1);
      } finally {
        await page.close();
      }
    }
  }, 120_000);

  test("on a phone, a card's Run now, History and Delete stay on one line inside it", async () => {
    for (const [engine, browser] of engines) {
      const page = await open(browser, "/routines", 390);
      try {
        const leads = card(page, "Morning leads");
        await leads.waitFor();
        const box = await leads.boundingBox();
        const actions = await Promise.all(
          ["Run now", "History", "Delete"].map((name) =>
            leads
              .getByRole(name === "History" ? "link" : "button", {
                name: `${name}: Morning leads`,
              })
              .boundingBox(),
          ),
        );
        const tops = new Set(
          actions.map((action) => Math.round(action?.y ?? -1)),
        );
        const inside = actions.every(
          (action) =>
            box !== null &&
            action !== null &&
            action.x >= box.x &&
            action.x + action.width <= box.x + box.width,
        );
        expect({ engine, lines: tops.size, inside }).toEqual({
          engine,
          lines: 1,
          inside: true,
        });
      } finally {
        await page.close();
      }
    }
  }, 120_000);

  /*
   * Reported by the design team on #3236: on a phone the box's example sentence wrapped onto a
   * second line, and the box, one line tall, cut that line off ("9AM" under its edge). The example
   * is drawn over the box rather than in it, so the box never grows for it.
   */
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

  test("a Bot's own Routines page draws its cards without the Bot, and its pages return there", async () => {
    for (const [engine, browser] of engines) {
      const page = await open(browser, "/bots/pa/routines");
      try {
        const leads = card(page, "Morning leads");
        await leads.waitFor();
        const said = {
          engine,
          cards: await page.locator("[data-routine-state]").count(),
          bot: await leads
            .getByRole("link", { name: "Personal Assistant" })
            .count(),
          opens: await leads
            .getByRole("link", { name: "Morning leads", exact: true })
            .getAttribute("href"),
        };
        expect(said).toEqual({
          engine,
          cards: 1,
          bot: 0,
          opens: "/routines/schedules/leads?agentId=pa",
        });
      } finally {
        await page.close();
      }
    }
  }, 120_000);
});
