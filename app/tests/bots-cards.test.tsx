import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { test } from "./renderer-crash";

/**
 * Bots draws each Bot as a card, two a row once the column has room for them and one a row on a
 * phone, a card alone in its section across the whole row, with what waits on the person on the
 * card. A Bot's page opens on a card with its orb and what it is for, whose words show whole on a
 * phone: beside a 64px orb the Personal Assistant's subtitle ran past its three lines.
 *
 * Rendered in a real browser, because the grid and the line clamp are the browser's to lay out: the
 * real routes (routes/_authed/_app/bots.index.tsx and bots.$agentId.index.tsx) with the Bots of the
 * design's Bots frame, and Tailwind's build of the app's own stylesheet for the page's classes.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/bots-cards.test.tsx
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
    entrypoints: [join(import.meta.dir, "bots-cards.fixture.tsx")],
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

type Box = { x: number; y: number; width: number; height: number };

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
  await page.goto(`${ORIGIN}/?at=${encodeURIComponent(at)}`);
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

async function box(page: Page, name: RegExp): Promise<Box> {
  const found = await page.getByRole("link", { name }).boundingBox();
  if (!found) throw new Error(`no card for ${name}`);
  return found;
}

describe.skipIf(!asked)("Bots and a Bot's page", () => {
  for (const engine of engines) {
    test(`Bots are cards, two a row, in ${engine}`, async () => {
      const page = await open(
        engine,
        "/bots",
        { width: 1280, height: 900 },
        "Feedback Digest",
      );
      try {
        // Shared with you, in whatever order the roster reads it (the Bot made last first).
        const shared = await Promise.all(
          [
            /Expense Review/,
            /Feedback Digest/,
            /Interview Notes/,
            /Meeting Follow-ups/,
          ].map((name) => box(page, name)),
        );
        const assistant = await box(page, /Personal Assistant/);
        const columns = [...new Set(shared.map((card) => Math.round(card.x)))];
        const rows = [...new Set(shared.map((card) => Math.round(card.y)))];
        const widths = [
          ...new Set(shared.map((card) => Math.round(card.width))),
        ];
        // Two a row and two rows, side by side without overlapping, all as wide as each other.
        expect(columns.length).toBe(2);
        expect(rows.length).toBe(2);
        expect(widths.length).toBe(1);
        const [left, right] = columns.sort((a, b) => a - b) as [number, number];
        const width = widths[0] as number;
        expect(right).toBeGreaterThanOrEqual(left + width);
        // Alone in Included with OpenBot, across the whole row.
        expect(Math.round(assistant.width)).toBe(right + width - left);
        // Each card opens its Bot's page, and says what waits on the person.
        const card = page.getByRole("link", { name: /Feedback Digest/ });
        expect(await card.getAttribute("href")).toBe("/bots/feedback");
        expect(await card.getByText("2", { exact: true }).isVisible()).toBe(
          true,
        );
      } finally {
        await page.close();
      }
    }, 60_000);

    test(`Bots are one card a row on a phone, in ${engine}`, async () => {
      const page = await open(
        engine,
        "/bots",
        { width: 390, height: 844 },
        "Feedback Digest",
      );
      try {
        const shared = await Promise.all(
          [
            /Expense Review/,
            /Feedback Digest/,
            /Interview Notes/,
            /Meeting Follow-ups/,
          ].map((name) => box(page, name)),
        );
        // One column, one card under another.
        expect(new Set(shared.map((card) => Math.round(card.x))).size).toBe(1);
        const tops = shared.map((card) => card.y).sort((a, b) => a - b);
        const height = Math.min(...shared.map((card) => card.height));
        for (const [index, top] of tops.slice(1).entries())
          expect(top).toBeGreaterThanOrEqual((tops[index] as number) + height);
      } finally {
        await page.close();
      }
    }, 60_000);

    for (const [where, viewport] of [
      ["a window", { width: 1280, height: 900 }],
      ["a phone", { width: 390, height: 844 }],
    ] as const)
      test(`a Bot's page opens on its card, words whole, on ${where}, in ${engine}`, async () => {
        const page = await open(
          engine,
          "/bots/pa",
          viewport,
          "Everyday life agent",
        );
        try {
          const summary = await page.evaluate(() => {
            const card = document.querySelector('[data-slot="card"]');
            const orb = card?.querySelector(".bot-orb");
            const words = [...(card?.querySelectorAll("p") ?? [])];
            const rect = (element: Element | null | undefined) => {
              const found = element?.getBoundingClientRect();
              return found
                ? {
                    x: found.x,
                    y: found.y,
                    right: found.right,
                    bottom: found.bottom,
                  }
                : null;
            };
            return {
              orb: rect(orb),
              subtitle: rect(words[0]),
              cut: words
                .filter((word) => word.scrollHeight > word.clientHeight + 1)
                .map((word) => word.textContent),
            };
          });
          if (!summary.orb || !summary.subtitle)
            throw new Error("no card with an orb and words");
          // Nothing it says is cut off.
          expect(summary.cut).toEqual([]);
          if (where === "a phone")
            // Above the words, which keep the card's width.
            expect(summary.orb.bottom).toBeLessThanOrEqual(summary.subtitle.y);
          // Beside them.
          else
            expect(summary.orb.right).toBeLessThanOrEqual(summary.subtitle.x);
        } finally {
          await page.close();
        }
      }, 60_000);
  }
});
