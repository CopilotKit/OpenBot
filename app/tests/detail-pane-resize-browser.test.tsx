import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { still } from "./page-still";
import { test } from "./renderer-crash";

/**
 * The panel beside a conversation can be made wider by dragging its edge, the Computer's and an artifact's alike.
 *
 * Reported from OpenBot Desktop for the Mac, 8 Dec 2026: "I also can't expand the right sidebar", and then "can't
 * expand right sidebar for canvas either". The panel opened at a fixed width (the Computer's 360px, an artifact's
 * 560px) and nothing could change it, so the Bot's screen beside a conversation stayed small and an artifact stayed
 * cramped. Now its left edge drags, as the sidebar's does on the other side, and as a window splitter it takes the
 * arrow keys too. The width is kept for the kind of panel it is, across a reload.
 *
 * The real `DetailPanel` with the app's stylesheet, bundled from detail-pane-resize.fixture.tsx, dragged with a real
 * mouse, in Chromium and in WebKit (Safari's, and OpenBot Desktop's Mac window's).
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/detail-pane-resize-browser.test.tsx
 *
 * Chromium by default; OPENBOT_APP_ENGINES=webkit runs it in WebKit, as CI does. With OPENBOT_APP_SHOTS=<dir> it saves
 * each panel before and after as detail-pane-resize-<panel>-<when>-<engine>.png.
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
const ORIGIN = "https://openbot.test";
const WINDOW = { width: 1600, height: 900 };

async function bundle(): Promise<string> {
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, "detail-pane-resize.fixture.tsx")],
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

/** Load the panel page, styled as the app is. */
async function load(page: Page, panel: "computer" | "artifact") {
  await page.goto(`${ORIGIN}/?panel=${panel}`);
  await page.locator('[data-slot="detail-pane"]').waitFor();
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
  await still(page);
}

/** The panel's width and the conversation's, as drawn. */
function widths(page: Page) {
  return page.evaluate(() => {
    const pane = document.querySelector('[data-slot="detail-pane"]');
    const main = document.querySelector('[data-testid="conversation"]');
    return {
      pane: Math.round(pane?.getBoundingClientRect().width ?? 0),
      main: Math.round(main?.getBoundingClientRect().width ?? 0),
      left: Math.round(pane?.getBoundingClientRect().left ?? 0),
    };
  });
}

describe.skipIf(!asked)("The panel beside a conversation", () => {
  for (const engine of engines) {
    for (const [panel, opens] of [
      ["computer", 360],
      ["artifact", 560],
    ] as const) {
      test(`the ${panel === "computer" ? "Computer" : "artifact"} panel is made wider by dragging its edge, and stays that wide, in ${engine}`, async () => {
        const browser = browsers.get(engine);
        if (!browser) throw new Error(`no ${engine}`);
        const context = await browser.newContext({ viewport: WINDOW });
        const page = await context.newPage();
        page.on("pageerror", (error) => console.error(error));
        await page.route(`${ORIGIN}/**`, (route) => {
          const path = new URL(route.request().url()).pathname;
          if (path === "/view.js")
            return route.fulfill({
              contentType: "text/javascript",
              body: script,
            });
          return route.fulfill({
            contentType: "text/html",
            body: `<!doctype html><html lang="en" class="light"><head><meta charset="utf-8"></head><body style="margin:0"><div id="root"></div><script type="module" src="/view.js"></script></body></html>`,
          });
        });
        try {
          await load(page, panel);
          const before = await widths(page);
          expect(before.pane).toBe(opens);
          if (shots) {
            mkdirSync(shots, { recursive: true });
            await page.screenshot({
              path: join(
                shots,
                `detail-pane-resize-${panel}-before-${engine}.png`,
              ),
            });
          }

          // Dragged 240px to the left, over the panel's own content (an artifact's frame, for an artifact).
          const edge = page.getByRole("separator", {
            name: "Resize the panel",
          });
          const box = await edge.boundingBox();
          if (!box) throw new Error("no edge to drag");
          const from = {
            x: box.x + box.width / 2,
            y: box.y + box.height / 2,
          };
          await page.mouse.move(from.x, from.y);
          await page.mouse.down();
          await page.mouse.move(from.x - 120, from.y, { steps: 6 });
          await page.mouse.move(from.x + 40, from.y, { steps: 4 });
          await page.mouse.move(from.x - 240, from.y, { steps: 8 });
          await page.mouse.up();
          await still(page);
          const after = await widths(page);
          expect(after.pane).toBe(opens + 240);
          // The conversation gave up the room the panel took, and the two still fill the window.
          expect(after.main).toBe(before.main - 240);
          expect(await edge.getAttribute("aria-valuenow")).toBe(
            String(opens + 240),
          );
          if (shots)
            await page.screenshot({
              path: join(
                shots,
                `detail-pane-resize-${panel}-after-${engine}.png`,
              ),
            });

          // Never so wide that the conversation is squeezed past its own floor.
          await page.mouse.move(after.left + 4, from.y);
          await page.mouse.down();
          await page.mouse.move(10, from.y, { steps: 8 });
          await page.mouse.up();
          await still(page);
          const widest = await widths(page);
          expect(widest.main).toBeGreaterThanOrEqual(400);
          expect(widest.pane + widest.main).toBe(WINDOW.width);

          // The keyboard, as a window splitter: Home to its narrowest, and an arrow to the left widens it.
          await edge.focus();
          await page.keyboard.press("Home");
          await still(page);
          expect((await widths(page)).pane).toBe(320);
          await page.keyboard.press("ArrowLeft");
          await still(page);
          expect((await widths(page)).pane).toBe(336);

          // Kept across a reload, for this kind of panel.
          await page.reload();
          await load(page, panel);
          expect((await widths(page)).pane).toBe(336);
          // And only for this kind: the other opens at its own width.
          await page.goto(
            `${ORIGIN}/?panel=${panel === "computer" ? "artifact" : "computer"}`,
          );
          await load(page, panel === "computer" ? "artifact" : "computer");
          expect((await widths(page)).pane).toBe(
            panel === "computer" ? 560 : 360,
          );
        } finally {
          await context.close();
        }
      }, 60_000);
    }
  }
});
