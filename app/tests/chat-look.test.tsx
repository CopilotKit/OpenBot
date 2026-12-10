import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { test } from "./renderer-crash";

/**
 * A conversation is drawn as the design's chat draws it (Figma, UI Kit "Chat" and the master chat),
 * from the scheme's tokens and the primitives' own sizes:
 *
 * - the header's actions are 24px buttons, 20px apart;
 * - the conversation's words are 14px on a 20px line, a reply's prose included;
 * - the person's message is a `secondary` bubble with the card's corner, squared at its top right;
 * - two messages are 44px apart: the column's 16px and the 24px of the Copy row kept under a
 *   message, 4px under it;
 * - a reply's lists letter their second level ("a.") and dash it ("–");
 * - the Bot's intro is a 64px orb beside its name, with no halo behind it;
 * - a deleted conversation's box, which can't send, is filled `muted` with no border;
 * - its Bot opens beside it as the design's side panel: a 432px `card`, with Pin and Delete side by
 *   side, of one width, at its foot.
 *
 * Rendered in a real browser, because what a style comes to is the browser's to decide: the real
 * route (routes/_authed/_app/channel/$channelId.tsx) in the app's frame, with a stored thread, and
 * the stylesheet Tailwind's build of the app's own stylesheet for the page's classes.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/chat-look.test.tsx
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
    entrypoints: [join(import.meta.dir, "chat-look.fixture.tsx")],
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

/**
 * Styles every class the page carries now, and two probes of the scheme's fills that the readings
 * compare colors against.
 */
async function style(page: Page) {
  const classes = await page.evaluate(() => {
    for (const fill of ["bg-secondary", "bg-muted", "bg-card"]) {
      const probe = document.createElement("div");
      probe.className = fill;
      probe.dataset.probe = fill;
      document.body.append(probe);
    }
    return [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]);
  });
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
  // CopilotKit's stylesheet, as main.tsx loads it: the Copy row under a message is the SDK's toolbar.
  await page.addStyleTag({
    content: readFileSync(
      Bun.resolveSync("@copilotkit/react-core/v2/styles.css", APP),
      "utf8",
    ),
  });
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

/** A page at `path`, served the bundled fixture; every API answer is the fixture's own. */
async function open(engine: string, path: string): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`${engine} did not launch`);
  const page = await browser.newPage({
    viewport: { width: 1280, height: 800 },
    // The stylesheet comes after the first paint, and the box's border eases to its color: with
    // less motion asked for, it is there when it is read.
    reducedMotion: "reduce",
  });
  await page.route(`${ORIGIN}/**`, (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/app.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    if (url.pathname.startsWith("/api/") || url.pathname.includes("."))
      return route.fulfill({ status: 404, json: { error: "not found" } });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}${path}`);
  return page;
}

describe.skipIf(!asked)("A conversation", () => {
  for (const engine of engines)
    test(`is drawn as the design's chat, in ${engine}`, async () => {
      const page = await open(engine, "/channel/chat");
      try {
        // The reply's second-level list is the last thing the stored thread draws.
        await page
          .locator("[data-reply-prose] ol ol")
          .waitFor({ timeout: 20_000 });
        await style(page);
        const computer = await page
          .getByRole("button", { name: "Open Computer" })
          .boundingBox();
        const bot = await page
          .getByRole("button", { name: "This conversation's Bot" })
          .boundingBox();
        if (!computer || !bot) throw new Error("no header actions");
        const read = await page.evaluate(() => {
          const one = (selector: string) => {
            const found = document.querySelector(selector);
            if (!found) throw new Error(`no ${selector}`);
            return found;
          };
          // What a probe of the scheme's fill is painted, to compare a surface with.
          const fill = (name: string) =>
            getComputedStyle(one(`[data-probe="${name}"]`)).backgroundColor;
          const bubble = getComputedStyle(
            one(
              '[data-slot="bubble"][data-align="end"] [data-slot="bubble-content"]',
            ),
          );
          const prose = getComputedStyle(one("[data-reply-prose] p"));
          const orb = one("[data-transcript-column] .bot-orb");
          const rows = [
            ...document.querySelectorAll('[data-slot="message-scroller-item"]'),
          ];
          const asked = rows[0]?.querySelector('[data-slot="bubble-content"]');
          const answered = rows[1];
          if (!asked || !answered) throw new Error("no two messages");
          return {
            bubble: {
              size: bubble.fontSize,
              line: bubble.lineHeight,
              secondary: bubble.backgroundColor === fill("bg-secondary"),
              topLeft: bubble.borderTopLeftRadius,
              topRight: bubble.borderTopRightRadius,
            },
            prose: { size: prose.fontSize, line: prose.lineHeight },
            lettered: getComputedStyle(one("[data-reply-prose] ol ol"))
              .listStyleType,
            dashed: getComputedStyle(
              one("[data-reply-prose] ol ul"),
            ).listStyleType.replace(/\s/g, ""),
            orb: Math.round(orb.getBoundingClientRect().width),
            apart: Math.round(
              answered.getBoundingClientRect().top -
                asked.getBoundingClientRect().bottom,
            ),
            halo: document.querySelector(".orb-pattern") !== null,
          };
        });
        expect({
          actions: {
            computer: [computer.width, computer.height].map(Math.round),
            bot: [bot.width, bot.height].map(Math.round),
            apart: Math.round(bot.x - (computer.x + computer.width)),
          },
          ...read,
        }).toEqual({
          actions: { computer: [24, 24], bot: [24, 24], apart: 20 },
          bubble: {
            size: "14px",
            line: "20px",
            secondary: true,
            topLeft: "12px",
            topRight: "0px",
          },
          prose: { size: "14px", line: "20px" },
          lettered: "lower-alpha",
          dashed: '"–"',
          orb: 64,
          apart: 44,
          halo: false,
        });
      } finally {
        await page.close();
      }
    }, 60_000);
  for (const engine of engines)
    test(`that is deleted has a muted box with no border, in ${engine}`, async () => {
      const page = await open(engine, "/channel/gone");
      try {
        await page.locator("[data-reply-prose]").waitFor({ timeout: 20_000 });
        await style(page);
        const box = await page.evaluate(() => {
          const form = document.querySelector('form[data-slot="composer"]');
          const probe = document.querySelector('[data-probe="bg-muted"]');
          if (!form || !probe) throw new Error("no message box");
          const look = getComputedStyle(form);
          return {
            muted:
              look.backgroundColor === getComputedStyle(probe).backgroundColor,
            border: look.borderTopColor,
          };
        });
        expect(box).toEqual({
          muted: true,
          border: "rgba(0, 0, 0, 0)",
        });
      } finally {
        await page.close();
      }
    }, 60_000);
  for (const engine of engines)
    test(`shows its Bot beside it as the design's side panel, in ${engine}`, async () => {
      const page = await open(engine, "/channel/chat?settings=true");
      try {
        const pin = page.getByRole("button", { name: "Pin conversation" });
        await pin.waitFor({ timeout: 20_000 });
        await style(page);
        const pinBox = await pin.boundingBox();
        const deleteBox = await page
          .getByRole("button", { name: "Delete conversation…" })
          .boundingBox();
        if (!pinBox || !deleteBox) throw new Error("no conversation actions");
        const pane = await page.evaluate(() => {
          const found = document.querySelector('[data-slot="detail-pane"]');
          const probe = document.querySelector('[data-probe="bg-card"]');
          if (!found || !probe) throw new Error("no side panel");
          return {
            width: Math.round(found.getBoundingClientRect().width),
            card:
              getComputedStyle(found).backgroundColor ===
              getComputedStyle(probe).backgroundColor,
          };
        });
        expect({
          ...pane,
          sideBySide: Math.round(pinBox.y) === Math.round(deleteBox.y),
          // To the pixel: a pane of a width the person can drag can be a fraction wide.
          oneWidth: Math.abs(pinBox.width - deleteBox.width) <= 1,
        }).toEqual({
          width: 432,
          card: true,
          sideBySide: true,
          oneWidth: true,
        });
      } finally {
        await page.close();
      }
    }, 60_000);
});
