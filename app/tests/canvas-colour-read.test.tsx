import { afterAll, beforeAll, describe, expect } from "bun:test";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { BOOKING_CALENDAR_ORIGIN } from "@/lib/openbot-for-business";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { marksPlugin } from "./marks-plugin";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";

/**
 * A COLOUR THAT CAN'T BE READ BACK OFF A CANVAS IS A COLOUR NOT HAD, NEVER A BROKEN SCREEN.
 *
 * Seen on OpenBot Desktop 1.2.11 on a Mac: the whole error screen, from `InvalidStateError: The
 * object is in an invalid state.`, thrown by `getImageData(0, 0, 1, 1)`. WebKit throws that when it
 * can't read a canvas's pixels back (it couldn't make the buffer: low on memory, say). The booking
 * calendar and a Mermaid diagram each read OpenBot's colour tokens that way, to hand them on as
 * plain colours. The calendar read them as it was first drawn, so the throw took the page down; the
 * diagram read them in a promise nobody listened to, so it said "Drawing the diagram…" for good.
 *
 * In Chromium and WebKit, with `getImageData` throwing just that:
 *
 * - The booking calendar is there, in Calendly's own colours, and no error screen.
 * - The diagram is drawn, in Mermaid's default colours for OpenBot (the fallbacks in diagram.tsx).
 *
 * And with the canvas working, the calendar still gets the app's colours.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/canvas-colour-read.test.tsx
 *
 * Chromium by default. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit, the engine OpenBot Desktop
 * draws with on a Mac, as CI runs it. With OPENBOT_APP_SHOTS=<dir> each case is saved as
 * canvas-colour-read-<engine>-<screen>-<case>.png.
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
/** diagram.tsx's fallback for `--muted`, which Mermaid fills a flowchart's boxes with. */
const DEFAULT_BOX_FILL = "rgb(241, 245, 249)";

/** What WebKit does when it can't read the pixels back. */
const PIXEL_READ_FAILS = `CanvasRenderingContext2D.prototype.getImageData = function () {
  throw new DOMException("The object is in an invalid state.", "InvalidStateError");
};`;

async function bundle(): Promise<Map<string, { type: string; body: Blob }>> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "canvas-colour-read.fixture.tsx")],
    target: "browser",
    naming: { entry: "fixture.[ext]", asset: "[name].[ext]" },
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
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

/** Every word in the source of what the fixture draws: Tailwind keeps the ones that are classes. */
function candidates(): string[] {
  const words = new Set<string>();
  const read = (path: string) => {
    if (statSync(path).isDirectory())
      for (const name of readdirSync(path)) read(join(path, name));
    else if (/\.tsx?$/.test(path)) {
      const source = readFileSync(path, "utf8");
      for (const word of source.split(/[\s"'`{}()]+/))
        if (word) words.add(word);
      // And whole, as a class list splits, so a class with brackets in it is drawn too
      // (artifact-kinds-browser.test.tsx says what was missed without it).
      for (const word of source.split(/[\s"'`]+/)) if (word) words.add(word);
    }
  };
  for (const path of [
    "src/components/artifacts/kinds/diagram.tsx",
    "src/components/onboarding/booking-calendar.tsx",
    "tests/canvas-colour-read.fixture.tsx",
  ])
    read(join(APP, path));
  return [...words];
}

/** The app's stylesheet, built by Tailwind for these classes, as the app's build does. */
async function stylesheet(): Promise<string> {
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
  return compiler.build(candidates());
}

const browsers = new Map<string, Browser>();
let files: Map<string, { type: string; body: Blob }>;
let css = "";

beforeAll(async () => {
  if (!asked) return;
  files = await bundle();
  css = await stylesheet();
  const playwright = await import("playwright-core");
  for (const engine of engines)
    browsers.set(
      engine,
      engine === "webkit"
        ? await playwright.webkit.launch()
        : // The CI job installs full Chromium without the headless shell.
          await playwright.chromium.launch({ channel: "chromium" }),
    );
}, 180_000);

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
}, BROWSER_TEARDOWN_MS);

type Opened = { page: Page; errors: string[] };

/**
 * The fixture's screen, with the pixel read failing or not. Calendly is a page of our own at
 * Calendly's origin that says it loaded, as Calendly's does, and shows the colours it was given.
 * It says what the real embed was seen to say (4 December 2026, Chromium and WebKit): a height of
 * 26px and then 2px while it starts, then `event_type_viewed` with its full height about two
 * seconds after the frame is made, and a height again only on a resize. Here the full height
 * comes after a second. The first version said it all at once, while the frame's document was
 * still being read, and under CI's load WebKit read it before the calendar was listening.
 */
async function open(
  browser: Browser,
  show: "calendar" | "diagram",
  pixelReadFails: boolean,
): Promise<Opened> {
  const page = await browser.newPage({
    viewport: { width: 720, height: 900 },
  });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  if (pixelReadFails) await page.addInitScript(PIXEL_READ_FAILS);
  await page.route(`${BOOKING_CALENDAR_ORIGIN}/**`, (route) => {
    const url = new URL(route.request().url());
    const colours = ["background_color", "text_color", "primary_color"]
      .map((name) => `${name}=${url.searchParams.get(name) ?? "(Calendly's)"}`)
      .join("<br>");
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><body style="margin:0;padding:24px;font:16px sans-serif;background:#${url.searchParams.get("background_color") ?? "fff"};color:#${url.searchParams.get("text_color") ?? "000"}"><h1>Calendly</h1><p>${colours}</p><script>const say=(event,payload)=>parent.postMessage({event,payload},"*");say("calendly.page_height",{height:"26px"});setTimeout(()=>say("calendly.page_height",{height:"2px"}),500);setTimeout(()=>{say("calendly.event_type_viewed",{});say("calendly.page_height",{height:"480px"})},1000);addEventListener("resize",()=>say("calendly.page_height",{height:"480px"}))</script></body>`,
    });
  });
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/")
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><link rel="stylesheet" href="/fixture.css"></head><body><div id="root"></div><script type="module" src="/fixture.js"></script></body></html>`,
      });
    const file = files.get(path);
    if (file)
      return file.body
        .arrayBuffer()
        .then((body) =>
          route.fulfill({ contentType: file.type, body: Buffer.from(body) }),
        );
    return route.fulfill({ status: 404, body: "" });
  });
  await page.goto(`${ORIGIN}/?show=${show}`);
  return { page, errors };
}

async function shoot(page: Page, name: string) {
  if (!shots) return;
  // The calendar fades in once it says it loaded.
  await still(page);
  mkdirSync(shots, { recursive: true });
  await page.screenshot({
    path: join(shots, `canvas-colour-read-${name}.png`),
    fullPage: true,
  });
}

/** The calendar on screen, or the error screen in its place, whichever comes first. */
async function calendarOrError(page: Page) {
  await page
    .locator("[data-booking-calendar][data-ready], [data-error-screen]")
    .first()
    .waitFor({ timeout: 20_000 });
  // clock: a look for something that may not come, so it stops looking after this long.
  return {
    errorScreen: await page.locator("[data-error-screen]").count(),
    src: await page
      .locator('[data-booking-calendar] iframe[title="Booking calendar"]')
      .getAttribute("src", { timeout: 1_000 })
      .catch(() => null),
  };
}

describe.skipIf(!asked)("a colour that can't be read back off a canvas", () => {
  for (const engine of engines) {
    test(`${engine}: the booking calendar is there in Calendly's own colours, with no error screen`, async () => {
      const browser = browsers.get(engine);
      if (!browser) throw new Error(`no ${engine}`);
      const { page, errors } = await open(browser, "calendar", true);
      try {
        const seen = await calendarOrError(page);
        await shoot(page, `${engine}-calendar-read-fails`);
        expect(seen.errorScreen).toBe(0);
        expect(seen.src).not.toBeNull();
        const src = new URL(seen.src ?? "");
        expect(src.origin).toBe(BOOKING_CALENDAR_ORIGIN);
        expect(src.searchParams.has("background_color")).toBe(false);
        expect(src.searchParams.has("text_color")).toBe(false);
        expect(src.searchParams.has("primary_color")).toBe(false);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }, 60_000);

    test(`${engine}: with the canvas working, the booking calendar gets the app's colours`, async () => {
      const browser = browsers.get(engine);
      if (!browser) throw new Error(`no ${engine}`);
      const { page, errors } = await open(browser, "calendar", false);
      try {
        const seen = await calendarOrError(page);
        await shoot(page, `${engine}-calendar-read-works`);
        expect(seen.errorScreen).toBe(0);
        const src = new URL(seen.src ?? "");
        for (const name of ["background_color", "text_color", "primary_color"])
          expect(src.searchParams.get(name)).toMatch(/^[0-9a-f]{6}$/);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }, 60_000);

    test(`${engine}: a Mermaid diagram is still drawn, in the default colours`, async () => {
      const browser = browsers.get(engine);
      if (!browser) throw new Error(`no ${engine}`);
      const { page, errors } = await open(browser, "diagram", true);
      try {
        const diagram = page.locator('[data-slot="artifact-diagram"]');
        // Drawn, or given up on, within the time a diagram takes; never left drawing.
        await page
          .locator(
            '[data-slot="artifact-diagram"]:is([data-state="drawn"], [data-state="failed"])',
          )
          .waitFor({ timeout: 20_000 })
          .catch(() => {});
        await shoot(page, `${engine}-diagram-read-fails`);
        await expectSettled(() => diagram.getAttribute("data-state")).toBe(
          "drawn",
        );
        const words = await diagram
          .locator("svg")
          .evaluate((svg) => (svg.textContent ?? "").replace(/\s+/g, " "));
        expect(words).toContain("Order received");
        expect(words).toContain("Credit check");
        const fill = await diagram
          .locator("svg .node rect, svg .node polygon")
          .first()
          .evaluate((node) => getComputedStyle(node).fill);
        expect(fill).toBe(DEFAULT_BOX_FILL);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }, 60_000);
  }
});
