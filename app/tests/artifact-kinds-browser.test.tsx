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
import {
  atTestEnd,
  endWaitsAfterAll,
  waitUntil,
} from "../../tests/support/wait-until";
import { ownBrowsersAsked } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { marksPlugin } from "./marks-plugin";
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";
import { steadyBox } from "../../tests/support/steady-box";
import { browserBuild } from "./browser-bundle";

/**
 * Every typed artifact kind, drawn by its renderer in a real browser, in light and in dark, in a
 * phone-wide panel and on a wide screen: what a person sees and does with each one.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/artifact-kinds-browser.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> every page is saved as kinds-<kind>-<theme>-<width>.png, beside the
 * app's own gallery cards (kinds-reference-…), to look at side by side.
 */
// Opens its own browsers, so it runs where Chromium is selected (browser-engines.ts).
const asked = ownBrowsersAsked();
const shots = process.env.OPENBOT_APP_SHOTS;

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";
const THEMES = ["light", "dark"] as const;
const WIDTHS = [390, 1200] as const;
type Theme = (typeof THEMES)[number];

async function bundle(): Promise<Map<string, { type: string; body: Blob }>> {
  const built = await browserBuild({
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
      else if (/\.tsx?$/.test(name)) {
        const source = readFileSync(path, "utf8");
        for (const word of source.split(/[\s"'`{}()]+/))
          if (word) words.add(word);
        /*
         * And split only where a class list splits, so a class with brackets in it stays whole, as
         * the app's own build reads it: `[&_:is(th,td):last-child]:pr-3` was cut at its brackets
         * above, never drawn here, and a test of the room it gives passed without it.
         */
        for (const word of source.split(/[\s"'`]+/)) if (word) words.add(word);
      }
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
/**
 * Safari's engine, opened by the one test that needs it (a deck's Present taking the whole screen),
 * so the file runs once, in CI's Chromium leg (browser-engines.ts), and still checks Safari there.
 */
let webkit: Browser | undefined;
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
  await webkit?.close();
}, BROWSER_TEARDOWN_MS);

type Opened = { page: Page; errors: string[] };

async function open(
  kind: string,
  theme: Theme,
  width: number,
  ready: string,
  engine: "chromium" | "webkit" = "chromium",
): Promise<Opened> {
  if (engine === "webkit" && !webkit) {
    const playwright = await import("playwright-core");
    webkit = await playwright.webkit.launch();
  }
  const page = await (engine === "webkit" && webkit ? webkit : browser).newPage(
    {
      viewport: { width, height: 900 },
      deviceScaleFactor: 2,
    },
  );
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
    // Inter, as the app's stylesheet asks for it.
    if (path.startsWith("/files/")) {
      const font = join(
        dirname(packageStylesheet("@fontsource-variable/inter")),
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

/**
 * Waits for `read` to say `want`, and says what it said last if the test's limit ends the wait.
 * `want` may be empty or null, so the wait is for the match, not for what `read` says.
 */
async function until(
  read: () => Promise<unknown>,
  want: unknown,
  what: string,
) {
  let seen: unknown;
  await waitUntil(
    async () => {
      seen = await read();
      return seen === want;
    },
    () => `${what} (it said ${JSON.stringify(seen)} last)`,
  );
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
  cream: '[data-kind="dashboard"] [data-widget="metric"]',
  reference: '[data-slot="gallery-frame"]',
};

/**
 * Every piece of text inside the artifact's themed content, with its WCAG 2.1 contrast against the
 * ground it is drawn on (its backgrounds laid over one another down to the page's), and whether it
 * is large text (24px, or 18.66px bold), which needs 3:1 where body text needs 4.5:1.
 */
function textContrasts(page: Page) {
  return page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const context = canvas.getContext("2d", {
      willReadFrequently: true,
    }) as CanvasRenderingContext2D;
    const rgba = (colour: string): [number, number, number, number] => {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = "rgba(0,0,0,0)";
      context.fillStyle = colour;
      context.fillRect(0, 0, 1, 1);
      const [r = 0, g = 0, b = 0, a = 0] = context.getImageData(
        0,
        0,
        1,
        1,
      ).data;
      return [r, g, b, a / 255];
    };
    const over = (
      top: [number, number, number, number],
      under: [number, number, number],
    ): [number, number, number] => [
      top[0] * top[3] + under[0] * (1 - top[3]),
      top[1] * top[3] + under[1] * (1 - top[3]),
      top[2] * top[3] + under[2] * (1 - top[3]),
    ];
    const luminance = ([r, g, b]: [number, number, number]) => {
      const [R, G, B] = [r, g, b].map((part) => {
        const c = part / 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      }) as [number, number, number];
      return 0.2126 * R + 0.7152 * G + 0.0722 * B;
    };
    const ground = (element: Element): [number, number, number] => {
      const layers: [number, number, number, number][] = [];
      for (let at: Element | null = element; at; at = at.parentElement) {
        const colour = rgba(getComputedStyle(at).backgroundColor);
        if (colour[3] > 0) layers.push(colour);
      }
      let seen: [number, number, number] = [255, 255, 255];
      for (const layer of layers.reverse()) seen = over(layer, seen);
      return seen;
    };
    const found: {
      text: string;
      ratio: number;
      large: boolean;
    }[] = [];
    for (const scope of document.querySelectorAll(
      '[data-slot="artifact-theme"][data-themed]',
    )) {
      for (const element of scope.querySelectorAll("*")) {
        const own = [...element.childNodes]
          .filter((node) => node.nodeType === Node.TEXT_NODE)
          .map((node) => node.textContent ?? "")
          .join("")
          .trim();
        if (!own) continue;
        const style = getComputedStyle(element);
        const box = element.getBoundingClientRect();
        if (
          box.width === 0 ||
          box.height === 0 ||
          style.visibility === "hidden" ||
          element.closest("svg, .sr-only, [aria-hidden=true]")
        )
          continue;
        const back = ground(element);
        const fore = over(rgba(style.color), back);
        const [light, dark] = [luminance(fore), luminance(back)].sort(
          (a, b) => b - a,
        ) as [number, number];
        const size = Number.parseFloat(style.fontSize);
        const bold = Number.parseInt(style.fontWeight, 10) >= 700;
        found.push({
          text: own.slice(0, 40),
          ratio: (light + 0.05) / (dark + 0.05),
          large: size >= 24 || (bold && size >= 18.66),
        });
      }
    }
    return found;
  });
}

describe.concurrent.skipIf(!asked)("a person's theme stays readable", () => {
  endWaitsAfterAll();
  for (const theme of THEMES)
    test(`a cream deck and dashboard read in ${theme}: every text at WCAG AA on what it sits on`, async () => {
      const { page, errors } = await open(
        "cream",
        theme,
        1200,
        READY.cream as string,
      );
      try {
        const texts = await textContrasts(page);
        expect(texts.length).toBeGreaterThan(40);
        const unreadable = texts.filter(
          (text) => text.ratio < (text.large ? 3 : 4.5),
        );
        expect(unreadable).toEqual([]);
        // The cream is the person's, in dark mode as in light.
        const slide = await page
          .locator(
            '[data-kind="slides"] section[aria-roledescription="slide"] [data-slot="slide"]',
          )
          .evaluate((element) => getComputedStyle(element).backgroundColor);
        expect(slide).toBe("rgb(247, 246, 239)");
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }, 60_000);

  test("the deck's theme stays on its slides: the stepper, Notes, Present and the presenter's bar keep the app's look", async () => {
    const { page } = await open("cream", "dark", 1200, READY.cream as string);
    try {
      const deck = page.locator('[data-kind="slides"][data-mode="view"]');
      const appFont = await page.evaluate(
        () => getComputedStyle(document.body).fontFamily,
      );
      const appBackground = await page.evaluate(() =>
        getComputedStyle(document.documentElement)
          .getPropertyValue("--background")
          .trim(),
      );
      /** Where a control takes its look from: the app's, or a theme's scope around it. */
      const look = (selector: ReturnType<typeof deck.getByRole>) =>
        selector.evaluate((control) => ({
          themed: !!control.closest(
            '[data-slot="artifact-theme"][data-themed]',
          ),
          font: getComputedStyle(control).fontFamily,
          background: getComputedStyle(control)
            .getPropertyValue("--background")
            .trim(),
        }));
      const appLook = {
        themed: false,
        font: appFont,
        background: appBackground,
      };
      for (const control of [
        deck.getByRole("button", { name: "Previous slide" }),
        deck.getByRole("button", { name: "Next slide" }),
        deck.getByRole("button", { name: "Notes" }),
        deck.getByRole("button", { name: "Present" }),
        deck.getByRole("button", { name: "Slide 2", exact: true }),
      ])
        expect(await look(control)).toEqual(appLook);
      expect(
        await deck
          .locator('[data-slot="slide-notes"]')
          .evaluate(
            (notes) =>
              !!notes.closest('[data-slot="artifact-theme"][data-themed]'),
          ),
      ).toBe(false);
      // The slide itself is the deck's: its serif and its cream.
      expect(
        await deck
          .locator(
            'section[aria-roledescription="slide"] [data-slot="artifact-theme"]',
          )
          .evaluate((scope) => getComputedStyle(scope).fontFamily),
      ).toContain("Georgia");

      await deck.getByRole("button", { name: "Present" }).click();
      const presenting = page.locator('[data-slot="slides-presenting"]');
      await presenting.waitFor();
      await settle(page);
      await shoot(page, "kinds-cream-presenting-dark-1200");
      for (const control of [
        presenting.getByRole("button", { name: "Notes" }),
        presenting.getByRole("button", { name: "Exit" }),
        presenting.getByRole("button", { name: "Previous slide" }),
      ])
        expect(await look(control)).toEqual(appLook);
      await page.keyboard.press("Escape");
    } finally {
      await page.close();
    }
  }, 60_000);
});

describe.concurrent.skipIf(!asked)(
  "each kind draws, in light and dark, narrow and wide",
  () => {
    endWaitsAfterAll();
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

describe.concurrent.skipIf(!asked)("slides", () => {
  endWaitsAfterAll();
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
      await expectSettled(() =>
        page.locator('[data-slot="slide"][data-layout="big-number"]').count(),
      ).toBeGreaterThan(0);
      await expectSettled(() =>
        deck.locator('[data-slot="slide-notes"]').innerText(),
      ).toContain("ARR is up 14%");

      // A thumbnail opens its slide.
      await page.getByRole("button", { name: "Slide 7", exact: true }).click();
      await deck.getByText("7 / 12").waitFor();
      await expectSettled(() =>
        deck.locator('section[aria-roledescription="slide"]').innerText(),
      ).toContain("Largest open deals");

      // The stage keeps 16:9.
      const stage = await steadyBox(
        deck.locator('section[aria-roledescription="slide"]'),
      );
      expect(
        stage && Math.abs(stage.width / stage.height - 16 / 9),
      ).toBeLessThan(0.02);

      // Present fills the screen, takes the keys, and Escape ends it.
      await deck.getByRole("button", { name: "Present" }).click();
      const presenting = page.locator('[data-slot="slides-presenting"]');
      await presenting.waitFor();
      await settle(page);
      const box = await steadyBox(presenting);
      expect(box?.width).toBe(1200);
      expect(box?.height).toBe(900);
      await page.keyboard.press("ArrowRight");
      await presenting.getByText("8 / 12").waitFor();
      // End, then back one: the slide with the presenter's warning in its notes.
      await page.keyboard.press("End");
      await page.keyboard.press("ArrowLeft");
      await presenting.getByText("11 / 12").waitFor();
      await page.keyboard.press("n");
      await expectSettled(() => presenting.innerText()).toContain(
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

  /*
   * Reported on OpenBot Cloud on 2026-12-10: Present "doesn't go truly full screen". The test above
   * measured the overlay against the window, which it fills whether or not the browser went full
   * screen, and the deck swallowed a refusal. This asks the browser what fills the screen.
   */
  for (const engine of ["chromium", "webkit"] as const)
    test(`${engine}: Present takes the whole screen, fits the slide, steps aside when idle, and gives the screen back`, async () => {
      const { page, errors } = await open(
        "slides",
        "light",
        1200,
        READY.slides as string,
        engine,
      );
      const filling = () =>
        page.evaluate(
          () =>
            (document.fullscreenElement as HTMLElement | null)?.dataset.slot ??
            null,
        );
      // Closed in a hook, not a `finally`: a wait that never ends never reaches a `finally`.
      atTestEnd(() => page.close());
      const deck = page.locator('[data-kind="slides"][data-mode="view"]');
      await deck.getByRole("button", { name: "Present" }).click();
      const presenting = page.getByRole("dialog", { name: "Presenting" });
      await presenting.waitFor();
      await until(
        filling,
        "slides-presenting",
        "the presented deck to fill the screen",
      );
      // The slide keeps 16:9 inside the screen, bars where the shapes differ.
      const slide = await steadyBox(
        presenting.locator(
          '[data-slot="slides-presenting-slide"] [data-slot="slide"]',
        ),
      );
      expect(
        slide && Math.abs(slide.width / slide.height - 16 / 9),
      ).toBeLessThan(0.02);
      await settle(page);
      await shoot(page, `kinds-slides-present-fullscreen-${engine}`);
      // A click on the slide goes on to the next one.
      await presenting.locator('[data-slot="slides-presenting-slide"]').click();
      await presenting.getByText("2 / 12").waitFor();
      // The pointer rests: the cursor and the presenter's bar step aside; a move brings them back.
      const idle = () => presenting.getAttribute("data-idle");
      await until(idle, "", "the presenter's bar to step aside while idle");
      await page.mouse.move(400, 300);
      await page.mouse.move(420, 320);
      await until(idle, null, "a move to bring the presenter's bar back");
      // Leaving full screen the browser's way (Escape, the browser's own control) ends presenting.
      await page.evaluate(() =>
        Document.prototype.exitFullscreen.call(document),
      );
      await presenting.waitFor({ state: "detached" });
      expect(await filling()).toBe(null);
      await deck.getByText("2 / 12").waitFor();
      expect(errors).toEqual([]);
    }, 60_000);

  test("narrow: the rail runs under the slide and the slide fits the panel", async () => {
    const { page } = await open("slides", "dark", 390, READY.slides as string);
    try {
      const rail = await steadyBox(
        page.locator('[data-slot="slide-thumbnails"]'),
      );
      const stage = await steadyBox(
        page.locator('section[aria-roledescription="slide"]'),
      );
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

describe.concurrent.skipIf(!asked)("dashboard", () => {
  endWaitsAfterAll();
  test("a filter narrows every widget and Clear filters brings them back", async () => {
    const { page, errors } = await open(
      "dashboard",
      "light",
      1200,
      READY.dashboard as string,
    );
    try {
      const total = page.locator('[data-widget-id="total_bookings"]');
      await expectSettled(() => total.innerText()).toContain("$4,750,000");
      await page.getByRole("combobox", { name: "Region" }).click();
      await page.getByRole("option", { name: "EMEA" }).click();
      await page.keyboard.press("Escape");
      expect(await total.getByText("$1,715,000").waitFor()).toBeUndefined();
      const table = page.locator('[data-widget-id="reps_table"]');
      await expectSettled(() => table.innerText()).not.toContain("Sam Rivera");
      await shoot(page, "kinds-dashboard-filtered-light-1200");
      await page.getByRole("button", { name: "Clear filters" }).click();
      await total.getByText("$4,750,000").waitFor();
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  /*
   * A dashboard's table scrolls within its own height, and its scrollbar sits on its right edge. On a
   * Mac, and wherever scrollbars overlay the page, the scrollbar is drawn over the content while the
   * rows scroll, so a last column flush to that edge had its figures covered (reported 2026-12-16).
   * Its last column keeps room from the edge, in light and dark, wide and narrow, in Chromium and in
   * Safari's engine (whose scrollbars overlay on a Mac).
   */
  for (const engine of ["chromium", "webkit"] as const)
    for (const theme of THEMES)
      for (const width of WIDTHS)
        test(`a table that scrolls keeps its last column clear of the scrollbar (${engine}, ${theme}, ${width})`, async () => {
          const { page } = await open(
            "dashboard",
            theme,
            width,
            READY.dashboard as string,
            engine,
          );
          try {
            const table = page.locator(
              '[data-widget-id="reps_table"] [data-slot="artifact-table"]',
            );
            await expectSettled(() =>
              table.evaluate((element) => element.style.maxHeight),
            ).not.toBe("");
            const room = (cell: string) =>
              table
                .locator(cell)
                .first()
                .evaluate((element) =>
                  Number.parseFloat(getComputedStyle(element).paddingRight),
                );
            await expectSettled(() => room("thead th:last-child")).toBe(12);
            await expectSettled(() => room("tbody td:last-child")).toBe(12);
            await shoot(
              page,
              `kinds-dashboard-table-${engine}-${theme}-${width}`,
            );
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
      const first = await steadyBox(
        page.locator('[data-widget-id="total_bookings"]'),
      );
      const second = await steadyBox(
        page.locator('[data-widget-id="june_bookings"]'),
      );
      const chart = await steadyBox(page.locator('[data-widget-id="trend"]'));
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

describe.concurrent.skipIf(!asked)("sheet", () => {
  endWaitsAfterAll();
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
      await expectSettled(() => firstAccount.innerText()).toBe(
        "Contoso Retail",
      );
      // A formula shows in the bar.
      await grid.locator("tbody tr").first().locator("td").nth(5).click();
      await expectSettled(() =>
        page.locator('[data-slot="formula-bar"]').innerText(),
      ).toContain("=D2*E2");
      // Another tab.
      await page.getByRole("tab", { name: "Forecast" }).click();
      await grid.getByText("December").waitFor();
      // The tab shown is the tab marked chosen (it stayed on Pipeline while Forecast showed).
      await expectSettled(() =>
        page
          .getByRole("tab", { name: "Forecast" })
          .getAttribute("aria-selected"),
      ).toBe("true");
      await expectSettled(() => grid.innerText()).toContain("$3,450,000");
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
      const before = await steadyBox(account);
      await grid.evaluate((element) => {
        element.scrollLeft = 400;
      });
      await settle(page);
      const after = await steadyBox(account);
      expect(after?.x).toBe(before?.x);
      await shoot(page, "kinds-sheet-scrolled-dark-390");
    } finally {
      await page.close();
    }
  }, 60_000);
});

describe.concurrent.skipIf(!asked)("diagrams and documents", () => {
  endWaitsAfterAll();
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
      await expectSettled(() =>
        article
          .locator('[data-slot="artifact-chart"][data-chart="bar"]')
          .count(),
      ).toBe(1);
      await expectSettled(() => article.innerText()).toContain(
        "Bookings by region",
      );
      await expectSettled(() => article.innerText()).toContain("$3,450,000");
      await expectSettled(() => article.innerText()).toContain("deals.reduce");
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
describe.concurrent.skipIf(!asked || !shots)(
  "side by side with the app's own cards",
  () => {
    endWaitsAfterAll();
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
