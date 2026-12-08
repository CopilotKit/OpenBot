import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { test } from "./renderer-crash";

/**
 * Every Bot's orb in Choose a Bot fills its place: in the list To: opens and in the Bot already in To:.
 *
 * Seen in Choose a Bot's list: each Bot's orb was drawn 16px in the top corner of its 24px place. A
 * menu's row sizes every svg in it that names no size of its own (shadcn's
 * `[&_svg:not([class*='size-'])]:size-4` on the row), the orb's drawing is an svg sized by its
 * attributes alone, and a class beats an attribute. The orb now names its size.
 *
 * Rendered in a real browser, because which rule wins is the browser's to decide: the real route
 * (routes/_authed/_app/channel/new.tsx) with three Bots, the list opened as a person opens it, and the
 * stylesheet Tailwind's build of the app's own stylesheet for the page's classes.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/choose-a-bot-orbs.test.tsx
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
    entrypoints: [join(import.meta.dir, "choose-a-bot-orbs.fixture.tsx")],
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

describe.skipIf(!asked)("Choose a Bot's orbs", () => {
  for (const engine of engines)
    test(`fill their places in the list and in To:, in ${engine}`, async () => {
      const browser = browsers.get(engine);
      if (!browser) throw new Error(`${engine} did not launch`);
      const page = await browser.newPage({
        viewport: { width: 1280, height: 800 },
      });
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      try {
        await page.route(`${ORIGIN}/**`, (route) => {
          const url = new URL(route.request().url());
          if (url.pathname === "/app.js")
            return route.fulfill({
              contentType: "text/javascript",
              body: script,
            });
          // Nothing here is the server's to answer: the roster is already in the page's cache.
          if (url.pathname.startsWith("/api/") || url.pathname.includes("."))
            return route.fulfill({ status: 404, json: { error: "not found" } });
          return route.fulfill({
            contentType: "text/html",
            body: `<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>`,
          });
        });
        // One Bot already in To:, as a Bot's page opens Choose a Bot.
        await page.goto(`${ORIGIN}/channel/new?agent=expense-review`);
        const to = page.getByRole("combobox");
        await to.waitFor({ timeout: 15_000 }).catch((error) => {
          throw new Error(`${error.message}\n${errors.join("\n")}`);
        });
        await style(page);
        await to.click();
        await page.getByRole("option", { name: /Interview Notes/ }).waitFor();
        await style(page);

        const orbs = await page.evaluate(() =>
          [
            ...document.querySelectorAll(
              '[data-slot="combobox-content"] .bot-orb, [data-slot="combobox-chip"] .bot-orb',
            ),
          ].map((orb) => {
            const place = orb.getBoundingClientRect();
            const art = orb.querySelector("svg")?.getBoundingClientRect();
            return {
              where: orb.closest("[data-slot]")?.getAttribute("data-slot"),
              place: [place.x, place.y, place.width, place.height].map(
                Math.round,
              ),
              art: art
                ? [art.x, art.y, art.width, art.height].map(Math.round)
                : null,
            };
          }),
        );
        // Three in the list, one in To:.
        expect(orbs.length).toBe(4);
        for (const orb of orbs)
          expect({ where: orb.where, art: orb.art }).toEqual({
            where: orb.where,
            art: orb.place,
          });
      } finally {
        await page.close();
      }
    }, 60_000);
  for (const engine of engines)
    test(`To: sits 24px in, with room around a Bot in it, in ${engine}`, async () => {
      const browser = browsers.get(engine);
      if (!browser) throw new Error(`${engine} did not launch`);
      const page = await browser.newPage({
        viewport: { width: 1280, height: 800 },
      });
      try {
        await page.route(`${ORIGIN}/**`, (route) => {
          const url = new URL(route.request().url());
          if (url.pathname === "/app.js")
            return route.fulfill({
              contentType: "text/javascript",
              body: script,
            });
          if (url.pathname.startsWith("/api/") || url.pathname.includes("."))
            return route.fulfill({ status: 404, json: { error: "not found" } });
          return route.fulfill({
            contentType: "text/html",
            body: `<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>`,
          });
        });
        await page.goto(`${ORIGIN}/channel/new?agent=expense-review`);
        await page.getByRole("combobox").waitFor({ timeout: 15_000 });
        await style(page);
        const at = await page.evaluate(() => {
          const box = (selector: string) => {
            const found = document.querySelector(selector);
            if (!found) throw new Error(`no ${selector}`);
            return found.getBoundingClientRect();
          };
          const header = box('[data-slot="conversation-header"]');
          const to = [
            ...document.querySelectorAll(
              '[data-slot="conversation-header"] span',
            ),
          ].find((span) => span.textContent === "To:");
          if (!to) throw new Error("no To:");
          const label = to.getBoundingClientRect();
          const chip = box('[data-slot="combobox-chip"]');
          const remove = box('[data-slot="combobox-chip-remove"]');
          const input = box('[data-slot="combobox-chip-input"]');
          return {
            toIn: Math.round(label.left - header.left),
            toChip: Math.round(chip.left - label.right),
            pastRemove: Math.round(chip.right - remove.right),
            chipWords: Math.round(input.left - chip.right),
          };
        });
        // As the design draws To: with a Bot in it: 24px in, 12px to the Bot, the remove button 8px
        // from the chip's edge with its own 2px, and 12px from the Bot to the words that follow.
        expect(at).toEqual({
          toIn: 24,
          toChip: 12,
          pastRemove: 8,
          chipWords: 12,
        });
      } finally {
        await page.close();
      }
    }, 60_000);
});
