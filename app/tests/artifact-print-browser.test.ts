import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import type { Browser, Page } from "playwright-core";
import { expectSettled } from "../../tests/support/settled-read";
import {
  PRINT_SELECTORS,
  type PrintJob,
  SLIDE_HEIGHT,
  SLIDE_WIDTH,
} from "../src/artifact-print/contract";
import { DASHBOARD, DECK, JOBS } from "./artifact-print.fixture";
import { marksPlugin } from "./marks-plugin";
import { NOT_INSTALLED } from "./not-installed";
import { test } from "./renderer-crash";

/**
 * The built print page, loaded exactly as the export worker loads it: from `app/dist` under a fake
 * origin, every other request refused, the job set before the page's scripts run. It must draw each
 * kind, say when it is ready, and never ask for anything outside its own files.
 *
 *   bun run --cwd app build
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/artifact-print-browser.test.ts
 *
 * With OPENBOT_APP_SHOTS=<dir> it also saves what the worker would export: every slide as a PNG,
 * the deck, the document and the dashboard as PDFs, and the dashboard, both diagrams and the HTML
 * block as PNGs.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;

const DIST = join(import.meta.dir, "..", "dist");
const ORIGIN = "http://print.openbot.invalid";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".json": "application/json",
};

let browser: Browser;

beforeAll(async () => {
  if (!asked) return;
  if (!existsSync(join(DIST, "artifact-print.html"))) {
    throw new Error(
      "app/dist/artifact-print.html is missing. Run `bun run --cwd app build` first.",
    );
  }
  const { chromium } = await import("playwright-core");
  browser = await chromium.launch({ channel: "chromium", headless: true });
  if (shots) mkdirSync(shots, { recursive: true });
});

afterAll(async () => {
  await browser?.close();
}, 30_000);

type Loaded = { page: Page; refused: string[]; served: string[] };

/** Open the print page with `job`, the way the worker does, and wait for it to finish. */
async function open(
  job: PrintJob | undefined,
  viewport: { width: number; height: number },
): Promise<Loaded> {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 2 });
  const page = await context.newPage();
  const refused: string[] = [];
  const served: string[] = [];
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== ORIGIN) {
      refused.push(url.href);
      await route.abort("blockedbyclient");
      return;
    }
    const path = normalize(decodeURIComponent(url.pathname)).replace(
      /^\/+/,
      "",
    );
    const file = join(DIST, path);
    if (!file.startsWith(DIST) || !existsSync(file)) {
      refused.push(url.href);
      await route.fulfill({ status: 404, body: "" });
      return;
    }
    served.push(path);
    await route.fulfill({
      status: 200,
      contentType: TYPES[extname(file)] ?? "application/octet-stream",
      body: readFileSync(file),
    });
  });
  if (job) {
    await page.addInitScript((value) => {
      (
        window as unknown as Record<string, unknown>
      ).__OPENBOT_ARTIFACT_PRINT__ = value;
    }, job);
  }
  await page.goto(`${ORIGIN}/artifact-print.html`);
  await page.waitForSelector("html[data-print-ready]", { timeout: 60_000 });
  return { page, refused, served };
}

/**
 * The print fixture's deck drawn by the app on screen (artifact-print-compare.fixture.tsx), with the
 * app's own stylesheet and fonts from the same build.
 */
async function openInApp(): Promise<Page> {
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, "artifact-print-compare.fixture.tsx")],
    target: "browser",
    external: NOT_INSTALLED,
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    plugins: [marksPlugin],
  });
  if (!built.success) throw new AggregateError(built.logs, "bundle failed");
  const script = await (
    built.outputs.find((output) => output.kind === "entry-point") ??
    built.outputs[0]
  )?.text();
  const index = readFileSync(join(DIST, "index.html"), "utf8");
  // Every stylesheet the app's page links, as the app loads them: the first is not always the app's
  // own (the build links a diagram library's before it), and with that alone the slide was unstyled.
  const stylesheets = [...index.matchAll(/href="(\/assets\/[^"]+\.css)"/g)]
    .map((match) => `<link rel="stylesheet" href="${match[1]}">`)
    .join("");
  if (!script || !stylesheets) throw new Error("no app bundle or stylesheet");
  const context = await browser.newContext({
    viewport: { width: SLIDE_WIDTH, height: SLIDE_HEIGHT },
    deviceScaleFactor: 2,
  });
  const page = await context.newPage();
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== ORIGIN) return route.abort("blockedbyclient");
    if (url.pathname === "/")
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="en"><head><meta charset="utf-8">${stylesheets}</head><body style="margin:0"><div id="root"></div><script type="module" src="/compare.js"></script></body></html>`,
      });
    if (url.pathname === "/compare.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const file = join(DIST, normalize(url.pathname).replace(/^\/+/, ""));
    if (!file.startsWith(DIST) || !existsSync(file))
      return route.fulfill({ status: 404, body: "" });
    return route.fulfill({
      contentType: TYPES[extname(file)] ?? "application/octet-stream",
      body: readFileSync(file),
    });
  });
  await page.goto(`${ORIGIN}/`);
  await page
    .locator('[data-compare-slide] [data-slot="slide"]')
    .first()
    .waitFor();
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise((done) => setTimeout(done, 300));
  });
  return page;
}

/** The share of pixels that differ visibly (any channel by more than 48 of 255) between two PNGs. */
async function differing(a: Buffer, b: Buffer): Promise<number> {
  const page = await browser.newPage();
  try {
    return await page.evaluate(
      async ([first, second]) => {
        const load = async (data: string) => {
          const image = new Image();
          image.src = `data:image/png;base64,${data}`;
          await image.decode();
          return image;
        };
        const [one, two] = await Promise.all([load(first), load(second)]);
        if (one.width !== two.width || one.height !== two.height) return 1;
        const pixels = (image: HTMLImageElement) => {
          const canvas = document.createElement("canvas");
          canvas.width = image.width;
          canvas.height = image.height;
          const context = canvas.getContext("2d") as CanvasRenderingContext2D;
          context.drawImage(image, 0, 0);
          return context.getImageData(0, 0, image.width, image.height).data;
        };
        const p = pixels(one);
        const q = pixels(two);
        let different = 0;
        for (let at = 0; at < p.length; at += 4) {
          if (
            Math.abs((p[at] ?? 0) - (q[at] ?? 0)) > 48 ||
            Math.abs((p[at + 1] ?? 0) - (q[at + 1] ?? 0)) > 48 ||
            Math.abs((p[at + 2] ?? 0) - (q[at + 2] ?? 0)) > 48
          )
            different += 1;
        }
        return different / (p.length / 4);
      },
      [a.toString("base64"), b.toString("base64")],
    );
  } finally {
    await page.close();
  }
}

async function ready(page: Page) {
  return page.evaluate(() => ({
    state: document.documentElement.dataset.printReady,
    error: document.documentElement.dataset.printError,
    dark: document.documentElement.classList.contains("dark"),
  }));
}

describe.skipIf(!asked)("the print page in a browser", () => {
  test("draws every slide of a deck at 1280 x 720, one to a page", async () => {
    const { page, refused } = await open(JOBS.slides, {
      width: SLIDE_WIDTH,
      height: SLIDE_HEIGHT,
    });
    expect(await ready(page)).toEqual({
      state: "true",
      error: undefined,
      dark: false,
    });
    expect(refused).toEqual([]);
    const slides = page.locator(PRINT_SELECTORS.slide);
    await expectSettled(() => slides.count()).toBe(DECK.slides.length);
    for (let index = 0; index < DECK.slides.length; index += 1) {
      const slide = page.locator(`[data-print-slide="${index}"]`);
      const box = await slide.boundingBox();
      expect(box?.width).toBe(SLIDE_WIDTH);
      expect(box?.height).toBe(SLIDE_HEIGHT);
      if (shots) {
        await slide.screenshot({
          path: join(shots, `slide-${String(index + 1).padStart(2, "0")}.png`),
        });
      }
    }
    // The stored picture is drawn; the one from the web is a placeholder, never fetched.
    await expectSettled(() =>
      page.locator('img[src^="data:image/svg+xml"]').count(),
    ).toBe(1);
    await expectSettled(() =>
      page.locator('[data-slot="artifact-image-placeholder"]').count(),
    ).toBeGreaterThan(0);
    // The HTML block's script never reached the page.
    await expectSettled(() =>
      page.locator("[data-print-root] script").count(),
    ).toBe(0);
    const pdf = await page.pdf({
      preferCSSPageSize: true,
      printBackground: true,
      ...(shots ? { path: join(shots, "deck.pdf") } : {}),
    });
    // One page per slide, each 1280 x 720 CSS px (960 x 540 points).
    expect(pageCount(pdf)).toBe(DECK.slides.length);
    for (const [width, height] of mediaBoxes(pdf)) {
      expect(Math.round(width)).toBe(960);
      expect(Math.round(height)).toBe(540);
    }
    await page.context().close();
  }, 120_000);

  /*
   * The print page drew every kind with renderers of its own, built beside the app's, so an export
   * looked like a cousin of the artifact: other layouts, other sizes, another title slide. It draws
   * with the app's own renderers now. Each printed slide carries the viewer's slide inside it, and
   * looks like it: the same slide drawn by the app on screen, scaled to 1280px, is the same picture.
   */
  test("a printed slide is the app's own slide: the same renderer, the same picture", async () => {
    const { page } = await open(JOBS.slides, {
      width: SLIDE_WIDTH,
      height: SLIDE_HEIGHT,
    });
    const app = await openInApp();
    try {
      expect((await ready(page)).state).toBe("true");
      // Slides with nothing that is meant to differ: no picture from the web (the app draws it,
      // paper can't fetch it) and no table (its headings sort on screen, not on paper).
      for (const index of [0, 1, 2, 5, 6, 9, 11]) {
        const printed = await page
          .locator(`[data-print-slide="${index}"]`)
          .screenshot();
        const onScreen = await app
          .locator(`[data-compare-slide="${index}"]`)
          .screenshot();
        if (shots) {
          await Bun.write(
            join(shots, `compare-${index + 1}-print.png`),
            printed,
          );
          await Bun.write(
            join(shots, `compare-${index + 1}-app.png`),
            onScreen,
          );
        }
        const share = await differing(printed, onScreen);
        if (shots)
          console.log(
            `slide ${index + 1}: ${(share * 100).toFixed(2)}% of pixels differ`,
          );
        expect({ slide: index + 1, alike: share < 0.005, share }).toMatchObject(
          {
            slide: index + 1,
            alike: true,
          },
        );
      }
      // And it is the viewer's slide inside each printed page, not one of the page's own.
      await expectSettled(() =>
        page.locator('[data-print-slide] > * [data-slot="slide"]').count(),
      ).toBe(DECK.slides.length);
    } finally {
      await page.context().close();
      await app.context().close();
    }
  }, 180_000);

  test("a themed deck prints on its own surface, its text readable", async () => {
    for (const [name, theme, surface] of [
      [
        "cream",
        {
          fontFamily: "Georgia, serif",
          colors: {
            primary: "#173d2a",
            background: "#f7f6ef",
            accent: "#597b61",
          },
        },
        "rgb(247, 246, 239)",
      ],
      [
        "navy",
        { colors: { background: "#0b1b33", primary: "#38bdf8" } },
        "rgb(11, 27, 51)",
      ],
    ] as const) {
      const { page } = await open(
        { ...JOBS.slides, content: { ...DECK, theme } },
        { width: SLIDE_WIDTH, height: SLIDE_HEIGHT },
      );
      try {
        expect((await ready(page)).state).toBe("true");
        const drawn = await page
          .locator('[data-print-slide="2"] [data-slot="slide"]')
          .evaluate((slide) => {
            // Any CSS colour (the scheme's are oklch) as sRGB, by the browser itself.
            const canvas = document.createElement("canvas");
            canvas.width = 1;
            canvas.height = 1;
            const context = canvas.getContext("2d", {
              willReadFrequently: true,
            }) as CanvasRenderingContext2D;
            const luminance = (colour: string) => {
              context.fillStyle = colour;
              context.fillRect(0, 0, 1, 1);
              const [r, g, b] = context.getImageData(0, 0, 1, 1).data;
              return [r, g, b]
                .map((part) => (part ?? 0) / 255)
                .map((c) =>
                  c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4,
                )
                .reduce(
                  (sum, c, index) => sum + c * [0.2126, 0.7152, 0.0722][index]!,
                  0,
                );
            };
            const background = getComputedStyle(slide).backgroundColor;
            const title = slide.querySelector("h2") as HTMLElement;
            const [a, b] = [
              luminance(getComputedStyle(title).color),
              luminance(background),
            ].sort((x, y) => y - x) as [number, number];
            return { background, ratio: (a + 0.05) / (b + 0.05) };
          });
        expect(drawn.background).toBe(surface);
        expect(drawn.ratio).toBeGreaterThanOrEqual(4.5);
        if (shots)
          await page
            .locator('[data-print-slide="2"]')
            .screenshot({ path: join(shots, `slide-themed-${name}.png`) });
      } finally {
        await page.context().close();
      }
    }
  }, 120_000);

  test("draws a slide with too much on it smaller, never cut off", async () => {
    const items = Array.from(
      { length: 16 },
      (_, index) =>
        `Point ${index + 1}: what changed this quarter and why it matters`,
    );
    const { page } = await open(
      {
        ...JOBS.slides,
        content: {
          slides: [
            {
              layout: "title-body",
              blocks: [
                { type: "title", text: "Everything we learned" },
                { type: "bullets", items },
              ],
            },
          ],
        },
      },
      { width: SLIDE_WIDTH, height: SLIDE_HEIGHT },
    );
    expect((await ready(page)).state).toBe("true");
    const fit = await page.evaluate(() => {
      const slide = document.querySelector('[data-print-slide="0"]');
      const fitted = slide?.querySelector<HTMLElement>("[data-fit]");
      const last = slide?.querySelector("li:last-child");
      // The fitted box clips what overflows it; the last point must end inside it and the slide.
      const box = fitted?.getBoundingClientRect();
      const page = slide?.getBoundingClientRect();
      const end = last?.getBoundingClientRect();
      return {
        scale: Number(fitted?.dataset.fit),
        inside: Boolean(
          box &&
            page &&
            end &&
            end.bottom <= box.bottom &&
            box.bottom <= page.bottom + 1,
        ),
      };
    });
    expect(fit.scale).toBeLessThan(1);
    expect(fit.inside).toBe(true);
    if (shots) {
      await page
        .locator('[data-print-slide="0"]')
        .screenshot({ path: join(shots, "slide-overfull.png") });
    }
    await page.context().close();
  }, 120_000);

  test("prints a document on A4", async () => {
    const { page, refused } = await open(JOBS.document, {
      width: 900,
      height: 1200,
    });
    expect((await ready(page)).state).toBe("true");
    expect(refused).toEqual([]);
    await expectSettled(() =>
      page.locator("[data-print-diagram] svg").count(),
    ).toBe(1);
    await expectSettled(() =>
      page.locator('[data-slot="artifact-chart"]').count(),
    ).toBe(1);
    // The app's own document: its gallery cards for the figures, notes and the quotation.
    await expectSettled(() =>
      page
        .locator('[data-kind="document"] [data-slot="gallery-frame"]')
        .count(),
    ).toBeGreaterThanOrEqual(6);
    if (shots) {
      await page.screenshot({
        path: join(shots, "document-screen.png"),
        fullPage: true,
      });
    }
    const pdf = await page.pdf({
      preferCSSPageSize: true,
      printBackground: true,
      ...(shots ? { path: join(shots, "document.pdf") } : {}),
    });
    expect(pageCount(pdf)).toBeGreaterThan(1);
    // A4, 595 x 842 points, on every page.
    const boxes = mediaBoxes(pdf);
    expect(boxes.length).toBe(pageCount(pdf));
    for (const [width, height] of boxes) {
      expect(Math.round(width)).toBe(595);
      expect(Math.round(height)).toBe(842);
    }
    await page.context().close();
  }, 120_000);

  test("lays a dashboard out at 1280px with its filters said in a line", async () => {
    const { page, refused } = await open(JOBS.dashboard, {
      width: 1280,
      height: 900,
    });
    expect((await ready(page)).state).toBe("true");
    expect(refused).toEqual([]);
    const root = page.locator(PRINT_SELECTORS.root);
    const box = await root.boundingBox();
    expect(box?.width).toBe(1280);
    await expectSettled(() =>
      page.locator("[data-print-filters]").textContent(),
    ).toBe("Region: EMEA · Owner: All");
    await expectSettled(() => page.locator("[data-widget]").count()).toBe(12);
    if (shots) {
      await root.screenshot({ path: join(shots, "dashboard.png") });
      await page.pdf({
        path: join(shots, "dashboard.pdf"),
        width: "1280px",
        height: `${Math.ceil(box?.height ?? 900)}px`,
        printBackground: true,
      });
    }
    await page.context().close();
  }, 120_000);

  test("a dashboard prints on the card, as the viewer shows it, and a themed one on its own background", async () => {
    for (const [name, theme] of [
      ["plain", undefined],
      ["cream", { colors: { background: "#f7f6ef" } }],
    ] as const) {
      const { page } = await open(
        { ...JOBS.dashboard, content: { ...DASHBOARD, theme } },
        { width: 1280, height: 900 },
      );
      try {
        expect((await ready(page)).state).toBe("true");
        const drawn = await page
          .locator(
            '[data-slot="artifact-theme"]:has(> [data-print-page="dashboard"])',
          )
          .evaluate((scope) => {
            // The colour a token resolves to here, read the way the scope's own is.
            const token = (name: string) => {
              const probe = document.createElement("div");
              probe.style.background = `var(${name})`;
              scope.append(probe);
              const colour = getComputedStyle(probe).backgroundColor;
              probe.remove();
              return colour;
            };
            return {
              background: getComputedStyle(scope).backgroundColor,
              card: token("--card"),
              page: token("--background"),
            };
          });
        if (name === "plain") {
          expect(drawn.background).toBe(drawn.card);
          expect(drawn.background).not.toBe(drawn.page);
        } else expect(drawn.background).toBe("rgb(247, 246, 239)");
        if (shots)
          await page
            .locator(PRINT_SELECTORS.root)
            .screenshot({ path: join(shots, `dashboard-surface-${name}.png`) });
      } finally {
        await page.context().close();
      }
    }
  }, 120_000);

  test("draws a Mermaid diagram as a self-contained SVG", async () => {
    const { page, refused } = await open(JOBS.mermaid, {
      width: 1200,
      height: 900,
    });
    expect(await ready(page)).toEqual({
      state: "true",
      error: undefined,
      dark: false,
    });
    expect(refused).toEqual([]);
    const svg = await page
      .locator(`${PRINT_SELECTORS.diagram} > svg`)
      .evaluate((element) => element.outerHTML);
    expect(svg).toMatch(/^<svg[^>]* width="\d+"/);
    expect(svg).toMatch(/^<svg[^>]* height="\d+"/);
    expect(svg).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(svg).not.toContain("foreignObject");
    // Mermaid caps the drawing at the page's width in its own style; the file is its own size.
    expect(svg).not.toMatch(/^<svg[^>]*style="[^"]*max-width/);
    // Labels are SVG text, a word to a tspan.
    expect(svg.includes("reviews</tspan>")).toBe(true);
    expect(svg).not.toMatch(/(?:href|src)="(?!#|data:)/);
    if (shots) {
      await page
        .locator(PRINT_SELECTORS.diagram)
        .screenshot({ path: join(shots, "diagram-mermaid.png") });
    }
    await page.context().close();
  }, 120_000);

  test("draws an SVG diagram with its scripts, handlers and outside loads taken out", async () => {
    const { page, refused } = await open(JOBS.svg, { width: 900, height: 600 });
    expect((await ready(page)).state).toBe("true");
    expect(refused).toEqual([]);
    const svg = await page
      .locator(`${PRINT_SELECTORS.diagram} > svg`)
      .evaluate((element) => element.outerHTML);
    expect(svg).toContain('width="480"');
    expect(svg).toContain('height="200"');
    expect(svg).not.toContain("<script");
    expect(svg).not.toContain("onload");
    expect(svg).not.toContain("evil.example.com");
    expect(svg).not.toContain("javascript:");
    expect(svg).toContain("url(#arrow)");
    if (shots) {
      await page
        .locator(PRINT_SELECTORS.diagram)
        .screenshot({ path: join(shots, "diagram-svg.png") });
    }
    await page.context().close();
  }, 120_000);

  test("draws a slide's HTML block at exactly its size, inert", async () => {
    const { page, refused } = await open(JOBS.htmlBlock, {
      width: 900,
      height: 400,
    });
    expect((await ready(page)).state).toBe("true");
    expect(refused).toEqual([]);
    const block = page.locator(PRINT_SELECTORS.block);
    const box = await block.boundingBox();
    expect(box?.width).toBe(720);
    expect(box?.height).toBe(200);
    // Drawn in a shadow root, so its styles reach nothing else on the page.
    const html = await block.evaluate(
      (element) => element.shadowRoot?.innerHTML ?? "",
    );
    expect(html).not.toMatch(/<(script|form|input|button)/);
    expect(html).not.toContain("onclick");
    // A form's and a button's words go with them.
    expect(html).not.toMatch(/Send|Click/);
    expect(html).not.toContain("evil.example.com");
    expect(html).toContain("Hours saved");
    if (shots) {
      await block.screenshot({
        path: join(shots, "html-block.png"),
        omitBackground: true,
      });
    }
    await page.context().close();
  }, 120_000);

  test("says in a sentence when a diagram can't be drawn", async () => {
    const { page, refused } = await open(
      {
        ...JOBS.mermaid,
        content: { format: "mermaid", source: "flowchart LR\n  A -->" },
      },
      { width: 900, height: 600 },
    );
    const outcome = await ready(page);
    expect(outcome.state).toBe("error");
    expect(outcome.error).toMatch(/^Couldn't draw this Mermaid diagram.*\.$/);
    expect(refused).toEqual([]);
    await page.context().close();
  }, 120_000);

  /*
   * THE PRINT PAGE NEVER RUNS THE APP PAGE. Vite 8's Rolldown put a module the print page loads
   * later (Mermaid's, a document's) in the app page's entry chunk, and loading a chunk runs all of it:
   * the app mounted over the drawing, a document came out on Letter and a figure never drew
   * (app/vite.config.ts, startChunk). Every target, and each kind, loads neither the app page's entry
   * script nor its stylesheet, and draws what it was given.
   */
  test("whatever it draws, it never loads the app page's entry", async () => {
    const entry =
      /<script type="module"[^>]*\ssrc="\/(assets\/([\w-]+)-[\w-]+\.js)"/.exec(
        readFileSync(join(DIST, "index.html"), "utf8"),
      );
    expect(entry).not.toBeNull();
    const [, script, name] = entry as RegExpExecArray;
    const appOnly = (file: string) =>
      file === script ||
      (file.startsWith(`assets/${name}-`) && file.endsWith(".css"));
    const figures: PrintJob[] = [
      {
        target: "figure",
        fence: "mermaid",
        body: "flowchart LR\n  A[Start] --> B[Done]",
        width: 600,
      },
      {
        target: "figure",
        fence: "chart",
        body: JSON.stringify({
          chart: "bar",
          title: "Bookings",
          labels: ["Q1", "Q2"],
          series: [{ name: "Bookings", values: [3, 5] }],
        }),
        width: 600,
      },
    ];
    for (const job of [...Object.values(JOBS), ...figures]) {
      const { page, refused, served } = await open(job, {
        width: 900,
        height: 900,
      });
      const kind = "kind" in job ? job.kind : job.target;
      expect({ kind, state: (await ready(page)).state }).toEqual({
        kind,
        state: "true",
      });
      expect({ kind, refused }).toEqual({ kind, refused: [] });
      expect({ kind, app: served.filter(appOnly) }).toEqual({ kind, app: [] });
      await expectSettled(async () => ({
        kind,
        drawn: await page.locator("[data-print-root]").count(),
      })).toEqual({ kind, drawn: 1 });
      if (job.target === "figure") {
        // The fence drawn as the document draws it: the diagram's SVG, or the chart.
        const drawn =
          job.fence === "mermaid"
            ? "[data-print-figure] [data-print-diagram] svg"
            : '[data-print-figure] [data-slot="artifact-chart"]';
        await expectSettled(async () => ({
          fence: job.fence,
          drawn: await page.locator(drawn).count(),
        })).toEqual({ fence: job.fence, drawn: 1 });
      }
      await page.context().close();
    }
  }, 180_000);

  test("opened without a job, it says there is nothing to print", async () => {
    const { page, refused } = await open(undefined, {
      width: 900,
      height: 600,
    });
    expect(await ready(page)).toEqual({
      state: "error",
      error: "No artifact was given to print.",
      dark: false,
    });
    expect(refused).toEqual([]);
    await page.context().close();
  }, 60_000);
});

/** Each page's size in points, from the PDF's `/MediaBox [0 0 w h]` entries. */
function mediaBoxes(pdf: Buffer): [number, number][] {
  return [
    ...pdf.toString("latin1").matchAll(/\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/g),
  ].map((match) => [Number(match[1]), Number(match[2])]);
}

/** Pages in a PDF Chromium wrote: one `/Type /Page` object each. */
function pageCount(pdf: Buffer): number {
  return pdf.toString("latin1").match(/\/Type\s*\/Page(?!s)/g)?.length ?? 0;
}
