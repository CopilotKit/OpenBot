import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { test } from "./renderer-crash";

/**
 * OpenBot's round mark is the designers' new orb (Figma, OpenBot (MASTER): "Orb", color=turquoise,
 * 8185:30779): pink at the top left, lavender and periwinkle through the middle, cyan at the foot.
 *
 * It was two older marks: a picture of a pink and blue orb where a button's or a title's icon goes,
 * and a moving mesh, mostly cyan at rest, in the sidebar's strip, on Teach a Bot's empty tab and on
 * the sign-in and error pages. The still mark is now drawn in code as the designers draw the orb
 * (`OPENBOT_MARK`), and the moving one keeps its motion in the orb's colors (`AGENT_ORB_COLORS`).
 *
 * Each is read off on a 3×3 grid, inside its circle, and held to the design read off the same
 * way (`DESIGN`, from the designers' render at 96px): the still mark cell by cell, the moving one,
 * whose mesh never sits where the design's folds do, by its mean color. Distances are in OKLab,
 * ×100.
 * The For a team notice's button carries the mark at its other icons' size, in a real Chromium and
 * WebKit.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test tests/openbot-mark.test.tsx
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

type Rgb = [number, number, number];

/** The designers' orb on a 3×3 grid, the top row left to right first: each cell's mean color. */
const DESIGN: Rgb[] = [
  [236, 138, 245],
  [213, 148, 250],
  [197, 194, 255],
  [198, 148, 248],
  [151, 156, 251],
  [104, 199, 255],
  [189, 172, 253],
  [141, 167, 254],
  [74, 193, 255],
];

function oklab([r, g, b]: Rgb): Rgb {
  const linear = (value: number) => {
    const v = value / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  const [R, G, B] = [linear(r), linear(g), linear(b)];
  const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
  const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
  const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

/** How far apart two colors are, in OKLab ×100. */
function distance(a: Rgb, b: Rgb): number {
  const [p, q] = [oklab(a), oklab(b)];
  return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) * 100;
}

function mean(cells: Rgb[]): Rgb {
  return [0, 1, 2].map(
    (channel) =>
      cells.reduce((sum, cell) => sum + cell[channel], 0) / cells.length,
  ) as Rgb;
}

async function bundle(): Promise<string> {
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, "openbot-mark.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    plugins: [
      {
        // Pictures inlined, as Vite inlines one of 4 KB and under: the orb's silk among them.
        name: "inline-pictures",
        setup(build) {
          build.onLoad({ filter: /\.(png|webp)$/ }, ({ path }) => {
            const type = path.endsWith(".png") ? "png" : "webp";
            const uri = `data:image/${type};base64,${readFileSync(path).toString("base64")}`;
            return {
              contents: `export default ${JSON.stringify(uri)};`,
              loader: "js",
            };
          });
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
  const entry = pkg.exports?.[`.${id.slice(name.length)}`];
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
 * The 3×3 grid of what the page draws in `testId`'s box: a picture of the box, read back in the
 * page, each cell's mean color over the pixels inside the circle the box holds.
 */
async function grid(page: Page, testId: string, side: number): Promise<Rgb[]> {
  const box = page.getByTestId(testId).locator("svg, .agent-orb").first();
  const shot = await box.screenshot({ animations: "disabled" });
  return page.evaluate(
    async ([uri, size]) => {
      const picture = new Image();
      picture.src = uri;
      await picture.decode();
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = size;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("no 2d context");
      context.drawImage(picture, 0, 0, size, size);
      const data = context.getImageData(0, 0, size, size).data;
      const cells = Array.from({ length: 9 }, () => [0, 0, 0, 0]);
      for (let y = 0; y < size; y++)
        for (let x = 0; x < size; x++) {
          const [dx, dy] = [x + 0.5 - size / 2, y + 0.5 - size / 2];
          if (dx * dx + dy * dy > (size / 2 - 3) ** 2) continue;
          const at = (y * size + x) * 4;
          const cell =
            cells[Math.floor((y * 3) / size) * 3 + Math.floor((x * 3) / size)];
          cell[0] += data[at];
          cell[1] += data[at + 1];
          cell[2] += data[at + 2];
          cell[3] += 1;
        }
      return cells.map(([r, g, b, n]) => [r / n, g / n, b / n]);
    },
    [`data:image/png;base64,${shot.toString("base64")}`, side] as const,
  ) as Promise<Rgb[]>;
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

/** The fixture's page, styled, with less motion asked for, so the moving orb holds still. */
async function open(engine: string): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`${engine} did not launch`);
  const page = await browser.newPage({
    viewport: { width: 900, height: 900 },
    reducedMotion: "reduce",
  });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route(`${ORIGIN}/**`, (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/app.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    if (url.pathname.includes("."))
      return route.fulfill({ status: 404, body: "" });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/`);
  await page
    .getByTestId("moving")
    .waitFor({ timeout: 15_000 })
    .catch((error) => {
      throw new Error(`${error.message}\n${errors.join("\n")}`);
    });
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
  // Two frames, so the styles are drawn before anything is read off.
  await page.evaluate(
    () =>
      new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(done)),
      ),
  );
  return page;
}

describe.skipIf(!asked)("OpenBot's mark", () => {
  for (const engine of engines) {
    test(`is drawn as the designers' orb, still and moving, in ${engine}`, async () => {
      const page = await open(engine);
      try {
        const still = await grid(page, "mark", 96);
        const apart = still.map((cell, index) =>
          distance(cell, DESIGN[index] as Rgb),
        );
        const moving = await grid(page, "moving", 96);
        const off = distance(mean(moving), mean(DESIGN));
        // The still mark is the design's drawing: every cell within 5 of the design's (2.5 at most
        // now; the old picture's were 6 to 20 apart). The moving one is its own drawing in the
        // design's colors: its mean color within 10 of the design's (5 to 7 now; the old mesh,
        // mostly cyan at rest, was 11 to 13 apart).
        expect({ still: Math.max(...apart) < 5, moving: off < 10 }).toEqual({
          still: true,
          moving: true,
        });
      } finally {
        await page.close();
      }
    });

    test(`stands where the For a team button's icon goes, at its size, in ${engine}`, async () => {
      const page = await open(engine);
      try {
        const button = page.getByRole("button", {
          name: /OpenBot for Business/,
        });
        const mark = button.locator('svg[data-mark="openbot"]');
        const [box, label] = await Promise.all([
          mark.boundingBox(),
          button.locator("span").first().boundingBox(),
        ]);
        if (!box || !label) throw new Error("the mark is not drawn");
        // A square the size the button gives its icons, no taller than the words beside it.
        expect(box.width).toBe(box.height);
        expect(box.height).toBeGreaterThanOrEqual(12);
        expect(box.height).toBeLessThanOrEqual(label.height);
        // The orb fills it: color a fifth of the way in from each edge's middle, nothing in the
        // corners, which lie outside the circle.
        const shot = await mark.screenshot();
        const fills = await page.evaluate(
          async (uri) => {
            const picture = new Image();
            picture.src = uri;
            await picture.decode();
            const { width, height } = picture;
            const canvas = document.createElement("canvas");
            canvas.width = width;
            canvas.height = height;
            const context = canvas.getContext("2d");
            if (!context) throw new Error("no 2d context");
            context.drawImage(picture, 0, 0);
            const colored = (x: number, y: number) => {
              const [r, g, b] = context.getImageData(
                Math.round(x),
                Math.round(y),
                1,
                1,
              ).data;
              return Math.max(r, g, b) - Math.min(r, g, b) > 40;
            };
            const [w, h] = [width - 1, height - 1];
            return {
              edges: [
                colored(w * 0.2, h / 2),
                colored(w * 0.8, h / 2),
                colored(w / 2, h * 0.2),
                colored(w / 2, h * 0.8),
              ],
              corners: [
                colored(0, 0),
                colored(w, 0),
                colored(0, h),
                colored(w, h),
              ],
            };
          },
          `data:image/png;base64,${shot.toString("base64")}`,
        );
        expect(fills).toEqual({
          edges: [true, true, true, true],
          corners: [false, false, false, false],
        });
      } finally {
        await page.close();
      }
    });
  }
});
