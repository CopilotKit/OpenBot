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
import { marksPlugin } from "./marks-plugin";
import { test } from "./renderer-crash";

/**
 * Every typed artifact kind, drawn by its renderer in a real browser, in light and in dark, in a
 * phone-wide panel and on a wide screen: what a person sees and does with each one.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/artifact-kinds-browser.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> every page is saved as kinds-<kind>-<theme>-<width>.png, beside the
 * app's own gallery cards (kinds-reference-…), to look at side by side.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";
const THEMES = ["light", "dark"] as const;
const WIDTHS = [390, 1200] as const;
type Theme = (typeof THEMES)[number];

async function bundle(): Promise<Map<string, { type: string; body: Blob }>> {
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, "artifact-kinds-browser.fixture.tsx")],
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
  const read = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) read(path);
      else if (/\.tsx?$/.test(name))
        for (const word of readFileSync(path, "utf8").split(/[\s"'`{}()]+/))
          if (word) words.add(word);
    }
  };
  for (const dir of [
    "src/components/artifacts",
    "src/components/gallery",
    "src/components/ui",
    "src/lib",
  ])
    read(join(APP, dir));
  return [...words];
}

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

let files: Map<string, { type: string; body: Blob }>;
let browser: Browser;
let css = "";

beforeAll(async () => {
  if (!asked) return;
  files = await bundle();
  css = await stylesheet();
  const playwright = await import("playwright-core");
  browser = await playwright.chromium.launch({ channel: "chromium" });
}, 180_000);

afterAll(async () => {
  await browser?.close();
});

type Opened = { page: Page; errors: string[] };

async function open(
  kind: string,
  theme: Theme,
  width: number,
  ready: string,
): Promise<Opened> {
  const page = await browser.newPage({
    viewport: { width, height: 900 },
    deviceScaleFactor: 2,
  });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  page.on("console", (message) => {
    // A failed load is reported with its address below; the console's line has none.
    if (
      message.type() === "error" &&
      !message.text().startsWith("Failed to load resource")
    )
      errors.push(message.text());
  });
  page.on("response", (response) => {
    const path = new URL(response.url()).pathname;
    // The fixture's own stylesheet is there only when an import brought CSS with it.
    if (
      response.status() >= 400 &&
      path !== "/fixture.css" &&
      path !== "/favicon.ico"
    )
      errors.push(`${response.status()} ${response.url()}`);
  });
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/")
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><link rel="stylesheet" href="/fixture.css"></head><body><div id="root"></div><script type="module" src="/fixture.js"></script></body></html>`,
      });
    // Figtree, as the app's stylesheet asks for it.
    if (path.startsWith("/files/")) {
      const font = join(
        dirname(packageStylesheet("@fontsource-variable/figtree")),
        path,
      );
      if (existsSync(font))
        return route.fulfill({
          contentType: "font/woff2",
          body: readFileSync(font),
        });
    }
    const file = files.get(path);
    if (file)
      return file.body
        .arrayBuffer()
        .then((body) =>
          route.fulfill({ contentType: file.type, body: Buffer.from(body) }),
        );
    return route.fulfill({ status: 404, body: "" });
  });
  // Nothing an artifact draws may reach outside the page.
  await page.route(
    (url) => !url.href.startsWith(ORIGIN) && !url.href.startsWith("data:"),
    (route) => {
      errors.push(`reached outside: ${route.request().url()}`);
      return route.abort();
    },
  );
  await page.goto(`${ORIGIN}/?kind=${kind}&theme=${theme}`);
  await page.locator(ready).first().waitFor({ timeout: 30_000 });
  await settle(page);
  return { page, errors };
}

function settle(page: Page) {
  return page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise((done) => requestAnimationFrame(() => done(null)));
    await new Promise((done) => setTimeout(done, 150));
  });
}

async function shoot(page: Page, name: string) {
  const image = await page.screenshot({ fullPage: true });
  if (shots) {
    mkdirSync(shots, { recursive: true });
    await Bun.write(join(shots, `${name}.png`), image);
  }
  return image;
}

/** Whether the page scrolls sideways: a renderer wider than its panel. */
function overflowsSideways(page: Page) {
  return page.evaluate(
    () =>
      document.documentElement.scrollWidth >
      document.documentElement.clientWidth + 1,
  );
}

const READY: Record<string, string> = {
  slides: '[data-kind="slides"][data-mode="view"] [data-slot="slide"]',
  document:
    '[data-kind="document"] [data-slot="artifact-diagram"][data-state="drawn"]',
  dashboard: '[data-kind="dashboard"] [data-widget="metric"]',
  sheet: '[data-kind="sheet"] [data-slot="sheet-grid"]',
  diagram:
    '[data-kind="diagram"] [data-slot="artifact-diagram"][data-state="drawn"]',
  svg: '[data-kind="diagram"] [data-slot="artifact-diagram"] svg',
  thumbnails: '[data-mode="thumbnail"][data-kind="diagram"] svg',
  themed: '[data-kind="dashboard"] [data-widget="bar"]',
  reference: '[data-slot="gallery-frame"]',
};

describe.skipIf(!asked)(
  "each kind draws, in light and dark, narrow and wide",
  () => {
    for (const kind of Object.keys(READY))
      for (const theme of THEMES)
        for (const width of WIDTHS)
          test(`${kind}, ${theme}, ${width}px: drawn, no sideways scroll, no errors`, async () => {
            const { page, errors } = await open(
              kind,
              theme,
              width,
              READY[kind] as string,
            );
            try {
              await shoot(page, `kinds-${kind}-${theme}-${width}`);
              expect(await overflowsSideways(page)).toBe(false);
              expect(errors).toEqual([]);
            } finally {
              await page.close();
            }
          }, 60_000);
  },
);

describe.skipIf(!asked)("slides", () => {
  test("arrow keys, the rail and Present move through the deck; notes follow", async () => {
    const { page, errors } = await open(
      "slides",
      "light",
      1200,
      READY.slides as string,
    );
    try {
      const deck = page.locator('[data-kind="slides"][data-mode="view"]');
      await deck.getByText("1 / 12").waitFor();
      await deck.focus();
      await page.keyboard.press("ArrowRight");
      await page.keyboard.press("ArrowRight");
      await deck.getByText("3 / 12").waitFor();
      expect(
        await page
          .locator('[data-slot="slide"][data-layout="big-number"]')
          .count(),
      ).toBeGreaterThan(0);
      expect(
        await deck.locator('[data-slot="slide-notes"]').innerText(),
      ).toContain("ARR is up 14%");

      // A thumbnail opens its slide.
      await page.getByRole("button", { name: "Slide 7", exact: true }).click();
      await deck.getByText("7 / 12").waitFor();
      expect(
        await deck.locator('section[aria-roledescription="slide"]').innerText(),
      ).toContain("Largest open deals");

      // The stage keeps 16:9.
      const stage = await deck
        .locator('section[aria-roledescription="slide"]')
        .boundingBox();
      expect(
        stage && Math.abs(stage.width / stage.height - 16 / 9),
      ).toBeLessThan(0.02);

      // Present fills the screen, takes the keys, and Escape ends it.
      await deck.getByRole("button", { name: "Present" }).click();
      const presenting = page.locator('[data-slot="slides-presenting"]');
      await presenting.waitFor();
      await settle(page);
      const box = await presenting.boundingBox();
      expect(box?.width).toBe(1200);
      expect(box?.height).toBe(900);
      await page.keyboard.press("ArrowRight");
      await presenting.getByText("8 / 12").waitFor();
      // End, then back one: the slide with the presenter's warning in its notes.
      await page.keyboard.press("End");
      await page.keyboard.press("ArrowLeft");
      await presenting.getByText("11 / 12").waitFor();
      await page.keyboard.press("n");
      expect(await presenting.innerText()).toContain(
        "Be direct about these two",
      );
      await shoot(page, "kinds-slides-presenting-light-1200");
      await page.keyboard.press("Escape");
      await presenting.waitFor({ state: "detached" });
      await deck.getByText("11 / 12").waitFor();
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("narrow: the rail runs under the slide and the slide fits the panel", async () => {
    const { page } = await open("slides", "dark", 390, READY.slides as string);
    try {
      const rail = await page
        .locator('[data-slot="slide-thumbnails"]')
        .boundingBox();
      const stage = await page
        .locator('section[aria-roledescription="slide"]')
        .boundingBox();
      expect(rail && stage && rail.y).toBeGreaterThan(
        (stage?.y ?? 0) + (stage?.height ?? 0),
      );
      expect(stage?.width).toBeLessThanOrEqual(390 - 32 + 1);
    } finally {
      await page.close();
    }
  }, 60_000);

  for (const theme of THEMES)
    test(`${theme}: every slide's content stays inside the slide`, async () => {
      const { page } = await open(
        "slides",
        theme,
        1200,
        READY.slides as string,
      );
      try {
        const deck = page.locator('[data-kind="slides"][data-mode="view"]');
        const stage = deck.locator('section[aria-roledescription="slide"]');
        for (let index = 1; index <= 12; index += 1) {
          await page
            .getByRole("button", { name: `Slide ${index}`, exact: true })
            .click();
          await deck.getByText(`${index} / 12`).waitFor();
          await settle(page);
          // Nothing laid out past the slide's own edge, where it would be cut off.
          // Nor any block running into another (a chart's sources line ran into the text under it).
          const { spilled, overlapping } = await stage
            .locator('[data-slot="slide"]')
            .evaluate((slide) => {
              const edge = slide.getBoundingClientRect();
              const blocks = [
                ...slide.querySelectorAll(
                  "[data-block], [data-slot=artifact-metric]",
                ),
              ]
                .filter(
                  (block) => !block.parentElement?.closest("[data-block]"),
                )
                .map((block) => block.getBoundingClientRect());
              let overlapping = 0;
              blocks.forEach((a, i) => {
                for (const b of blocks.slice(i + 1)) {
                  const across =
                    Math.min(a.right, b.right) - Math.max(a.left, b.left);
                  const down =
                    Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
                  if (across > 2 && down > 2) overlapping += 1;
                }
              });
              const spilled = blocks.filter(
                (box) =>
                  box.bottom > edge.bottom + 1 || box.right > edge.right + 1,
              ).length;
              return { spilled, overlapping };
            });
          expect({ slide: index, spilled, overlapping }).toEqual({
            slide: index,
            spilled: 0,
            overlapping: 0,
          });
          if (shots) {
            mkdirSync(shots, { recursive: true });
            await Bun.write(
              join(
                shots,
                `kinds-slide-${String(index).padStart(2, "0")}-${theme}.png`,
              ),
              await stage.screenshot(),
            );
          }
        }
      } finally {
        await page.close();
      }
    }, 120_000);
});

describe.skipIf(!asked)("dashboard", () => {
  test("a filter narrows every widget and Clear filters brings them back", async () => {
    const { page, errors } = await open(
      "dashboard",
      "light",
      1200,
      READY.dashboard as string,
    );
    try {
      const total = page.locator('[data-widget-id="total_bookings"]');
      expect(await total.innerText()).toContain("$4,750,000");
      await page.getByRole("combobox", { name: "Region" }).click();
      await page.getByRole("option", { name: "EMEA" }).click();
      await page.keyboard.press("Escape");
      await expect(
        total.getByText("$1,715,000").waitFor(),
      ).resolves.toBeUndefined();
      const table = page.locator('[data-widget-id="reps_table"]');
      expect(await table.innerText()).not.toContain("Sam Rivera");
      await shoot(page, "kinds-dashboard-filtered-light-1200");
      await page.getByRole("button", { name: "Clear filters" }).click();
      await total.getByText("$4,750,000").waitFor();
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("narrow: figures two to a row, charts full width", async () => {
    const { page } = await open(
      "dashboard",
      "light",
      390,
      READY.dashboard as string,
    );
    try {
      const first = await page
        .locator('[data-widget-id="total_bookings"]')
        .boundingBox();
      const second = await page
        .locator('[data-widget-id="june_bookings"]')
        .boundingBox();
      const chart = await page
        .locator('[data-widget-id="trend"]')
        .boundingBox();
      expect(first?.y).toBe(second?.y);
      expect(chart && first && chart.width).toBeGreaterThan(
        (first?.width ?? 0) * 1.8,
      );
    } finally {
      await page.close();
    }
  }, 60_000);

  test("a person's theme recolours the charts and the brand, in light and dark", async () => {
    for (const [theme, colour] of [
      ["light", "rgb(11, 95, 255)"],
      ["dark", "rgb(110, 168, 255)"],
    ] as const) {
      const { page } = await open(
        "themed",
        theme,
        1200,
        READY.themed as string,
      );
      try {
        const fill = await page
          .locator('[data-widget-id="by_region"] [data-mark="bar"]')
          .first()
          .evaluate((bar) => getComputedStyle(bar).fill);
        expect(fill).toBe(colour);
        const font = await page
          .locator('[data-slot="artifact-theme"][data-themed]')
          .first()
          .evaluate((scope) => getComputedStyle(scope).fontFamily);
        expect(font).toContain("Georgia");
        await shoot(page, `kinds-themed-${theme}-1200`);
      } finally {
        await page.close();
      }
    }
  }, 60_000);
});

describe.skipIf(!asked)("sheet", () => {
  test("tabs, sorting, the formula bar and a header that stays put", async () => {
    const { page, errors } = await open(
      "sheet",
      "light",
      1200,
      READY.sheet as string,
    );
    try {
      const grid = page.locator('[data-slot="sheet-grid"]');
      // Sort by amount, largest first.
      await grid.getByRole("button", { name: "Amount" }).click();
      await grid.getByRole("button", { name: "Amount" }).click();
      const firstAccount = grid
        .locator("tbody tr")
        .first()
        .locator("td")
        .first();
      expect(await firstAccount.innerText()).toBe("Contoso Retail");
      // A formula shows in the bar.
      await grid.locator("tbody tr").first().locator("td").nth(5).click();
      expect(
        await page.locator('[data-slot="formula-bar"]').innerText(),
      ).toContain("=D2*E2");
      // Another tab.
      await page.getByRole("tab", { name: "Forecast" }).click();
      await grid.getByText("December").waitFor();
      // The tab shown is the tab marked chosen (it stayed on Pipeline while Forecast showed).
      expect(
        await page
          .getByRole("tab", { name: "Forecast" })
          .getAttribute("aria-selected"),
      ).toBe("true");
      expect(await grid.innerText()).toContain("$3,450,000");
      await shoot(page, "kinds-sheet-forecast-light-1200");
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("narrow: the frozen first column stays while the grid scrolls sideways", async () => {
    const { page } = await open("sheet", "dark", 390, READY.sheet as string);
    try {
      const grid = page.locator('[data-slot="sheet-grid"]');
      const account = grid.locator("tbody tr").first().locator("td").first();
      const before = await account.boundingBox();
      await grid.evaluate((element) => {
        element.scrollLeft = 400;
      });
      await settle(page);
      const after = await account.boundingBox();
      expect(after?.x).toBe(before?.x);
      await shoot(page, "kinds-sheet-scrolled-dark-390");
    } finally {
      await page.close();
    }
  }, 60_000);
});

describe.skipIf(!asked)("diagrams and documents", () => {
  test("Mermaid draws in OpenBot's colours and draws again in dark", async () => {
    const colours: string[] = [];
    for (const theme of THEMES) {
      const { page } = await open(
        "diagram",
        theme,
        1200,
        READY.diagram as string,
      );
      try {
        const diagram = page.locator('[data-slot="artifact-diagram"] svg');
        const words = await diagram.evaluate((svg) =>
          (svg.textContent ?? "").replace(/\s+/g, " "),
        );
        expect(words).toContain("Order received");
        expect(words).toContain("Credit check");
        colours.push(
          await page
            .locator(
              '[data-slot="artifact-diagram"] svg .node rect, [data-slot="artifact-diagram"] svg .node polygon',
            )
            .first()
            .evaluate((node) => getComputedStyle(node).fill),
        );
      } finally {
        await page.close();
      }
    }
    expect(colours[0]).not.toBe(colours[1]);
  }, 90_000);

  test("a document draws its chart, figures and diagram, and keeps a code block as code", async () => {
    const { page, errors } = await open(
      "document",
      "light",
      1200,
      READY.document as string,
    );
    try {
      const article = page.locator('[data-kind="document"]');
      expect(
        await article
          .locator('[data-slot="artifact-chart"][data-chart="bar"]')
          .count(),
      ).toBe(1);
      expect(await article.innerText()).toContain("Bookings by region");
      expect(await article.innerText()).toContain("$3,450,000");
      expect(await article.innerText()).toContain("deals.reduce");
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("script in an html block or an SVG never runs, and nothing loads from outside", async () => {
    const { page, errors } = await open(
      "hostile",
      "light",
      1200,
      '[data-block="html"]',
    );
    try {
      await settle(page);
      expect(
        await page.evaluate(() => (window as { __ran?: number }).__ran),
      ).toBeUndefined();
      const html = await page
        .locator('[data-block="html"]')
        .first()
        .innerHTML();
      expect(html).toContain("Kept text");
      expect(html).not.toContain("onerror");
      expect(html).not.toContain("javascript:");
      expect(html).not.toContain("<script");
      expect(html).not.toContain("<form");
      expect(html).not.toContain("<iframe");
      expect(html).not.toContain("tracker.example");
      expect(html).toContain('rel="noreferrer noopener"');
      const svg = await page.locator('[data-kind="diagram"] svg').innerHTML();
      expect(svg).not.toContain("script");
      expect(svg).not.toContain("javascript:");
      expect(
        errors.filter((error) => error.startsWith("reached outside")),
      ).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);
});

/**
 * With OPENBOT_APP_SHOTS, each kind's page beside the app's own gallery cards in one picture
 * (side-by-side-<kind>-<theme>.png), to compare the two looks by eye.
 */
describe.skipIf(!asked || !shots)(
  "side by side with the app's own cards",
  () => {
    for (const theme of THEMES)
      for (const kind of ["dashboard", "document", "slides", "sheet"])
        test(`${kind}, ${theme}`, async () => {
          const dir = shots as string;
          const left = join(dir, `kinds-reference-${theme}-1200.png`);
          const right = join(dir, `kinds-${kind}-${theme}-1200.png`);
          if (!existsSync(left) || !existsSync(right)) return;
          const page = await browser.newPage({
            viewport: { width: 2400, height: 800 },
          });
          try {
            const image = (path: string) =>
              `data:image/png;base64,${readFileSync(path).toString("base64")}`;
            await page.setContent(
              `<body style="margin:0;display:flex;gap:16px;align-items:flex-start;background:#888"><img style="width:1192px" src="${image(left)}"><img style="width:1192px" src="${image(right)}"></body>`,
            );
            await page.waitForFunction(() =>
              [...document.images].every((img) => img.complete),
            );
            await Bun.write(
              join(dir, `side-by-side-${kind}-${theme}.png`),
              await page.screenshot({ fullPage: true }),
            );
          } finally {
            await page.close();
          }
        }, 60_000);
  },
);
