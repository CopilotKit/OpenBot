import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Locator, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";
import { steadyBox } from "../../tests/support/steady-box";
import { browserBuild } from "./browser-bundle";

/**
 * The panel beside a conversation (the Computer, an artifact, the canvas) is resized by dragging the line between
 * them, and both sides reflow as it moves.
 *
 * Reported from OpenBot Desktop for the Mac, 8 Dec 2026: "I also can't expand the right sidebar", and then "can't
 * expand right sidebar for canvas either". The line between them is a window splitter now (shadcn's Resizable, on
 * react-resizable-panels): dragged, with the keyboard, double-clicked back to where it opens, each side kept above
 * its floor, and the width kept for the kind of panel it is, across a reload. On a phone the panel is still a sheet
 * over the conversation, with no line to drag.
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
const PHONE = { width: 390, height: 844 };
/** The floors: the conversation stays readable, and so does the panel. */
const MAIN_FLOOR = 400;
const PANE_FLOOR = 320;

async function bundle(): Promise<string> {
  const built = await browserBuild({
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
}, BROWSER_TEARDOWN_MS);

/** A page of the fixture in a window this size, served from the fixture's bundle. */
async function newPage(engine: string, viewport = WINDOW): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  page.on("pageerror", (error) => console.error(error));
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/view.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="light"><head><meta charset="utf-8"></head><body style="margin:0"><div id="root"></div><script type="module" src="/view.js"></script></body></html>`,
    });
  });
  return page;
}

/** Load the panel page, styled as the app is. */
async function load(page: Page, panel: "computer" | "artifact", more = "") {
  await page.goto(`${ORIGIN}/?panel=${panel}${more}`);
  await page.locator('[data-testid="conversation"]').waitFor();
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
    // The panel the pane is drawn in, as it shows: shut, it clips the pane to nothing.
    const pane = document
      .querySelector('[data-slot="detail-pane"]')
      ?.closest("[data-panel]");
    const main = document.querySelector('[data-testid="conversation"]');
    return {
      pane: Math.round(pane?.getBoundingClientRect().width ?? 0),
      main: Math.round(main?.getBoundingClientRect().width ?? 0),
    };
  });
}

/** The middle of the line between them, where a person grabs it. */
async function middle(line: Locator) {
  const box = await steadyBox(line);
  if (!box) throw new Error("no line to drag");
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** Drag the line by `by` pixels (to the left is negative, and widens the panel), and let go. */
async function drag(page: Page, line: Locator, by: number) {
  const from = await middle(line);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + by, from.y, { steps: 8 });
  await page.mouse.up();
  await still(page);
}

describe.skipIf(!asked)("The panel beside a conversation", () => {
  for (const engine of engines) {
    for (const [panel, opens] of [
      ["computer", 360],
      ["artifact", 560],
    ] as const) {
      const named = panel === "computer" ? "Computer" : "artifact";
      test(`the ${named} panel and the conversation reflow as the line between them is dragged, each keeps its floor, and the width stays, in ${engine}`, async () => {
        const page = await newPage(engine);
        try {
          await load(page, panel);
          const before = await widths(page);
          expect(before.pane).toBe(opens);
          // The line is the pane's left edge, as it always was: the two fill the window between them.
          expect(before.main + before.pane).toBe(WINDOW.width);
          if (shots) {
            mkdirSync(shots, { recursive: true });
            await page.screenshot({
              path: join(
                shots,
                `detail-pane-resize-${panel}-before-${engine}.png`,
              ),
            });
          }

          // A window splitter, as a person using a screen reader or the keyboard finds it.
          const line = page.getByRole("separator", {
            name: "Resize the panel",
          });
          await expectSettled(() => line.getAttribute("aria-orientation")).toBe(
            "vertical",
          );
          await expectSettled(() =>
            line.getAttribute("aria-valuenow"),
          ).not.toBeNull();
          await expectSettled(() =>
            line.getAttribute("aria-controls"),
          ).not.toBeNull();

          // Dragged 240px to the left, over the panel's own content (an artifact's frame, for an artifact). Halfway,
          // with the button still down, both sides have already moved: they reflow as it is dragged, not after.
          const from = await middle(line);
          await page.mouse.move(from.x, from.y);
          await page.mouse.down();
          await page.mouse.move(from.x - 120, from.y, { steps: 6 });
          const halfway = await widths(page);
          expect(halfway.pane).toBe(opens + 120);
          expect(halfway.main).toBe(before.main - 120);
          await page.mouse.move(from.x + 40, from.y, { steps: 4 });
          await page.mouse.move(from.x - 240, from.y, { steps: 8 });
          await page.mouse.up();
          await still(page);
          const after = await widths(page);
          expect(after.pane).toBe(opens + 240);
          // The conversation gave up the room the panel took.
          expect(after.main).toBe(before.main - 240);
          if (shots)
            await page.screenshot({
              path: join(
                shots,
                `detail-pane-resize-${panel}-after-${engine}.png`,
              ),
            });

          // Never so wide that the conversation is squeezed past its floor, nor so narrow the panel is.
          await drag(page, line, -WINDOW.width);
          expect((await widths(page)).main).toBe(MAIN_FLOOR);
          await drag(page, line, WINDOW.width);
          expect((await widths(page)).pane).toBe(PANE_FLOOR);

          // A double-click puts it back where it opens.
          const at = await middle(line);
          await page.mouse.dblclick(at.x, at.y);
          await still(page);
          expect((await widths(page)).pane).toBe(opens);

          // The keyboard, as a window splitter: an arrow to the left widens the panel, to the right narrows it, and
          // Home and End take it to the floors.
          await line.focus();
          await page.keyboard.press("ArrowLeft");
          await still(page);
          const wider = (await widths(page)).pane;
          expect(wider).toBeGreaterThan(opens);
          await page.keyboard.press("ArrowRight");
          await page.keyboard.press("ArrowRight");
          await still(page);
          expect((await widths(page)).pane).toBeLessThan(opens);
          await page.keyboard.press("End");
          await still(page);
          expect((await widths(page)).pane).toBe(PANE_FLOOR);
          await page.keyboard.press("Home");
          await still(page);
          expect((await widths(page)).main).toBe(MAIN_FLOOR);

          // Kept across a reload, for this kind of panel.
          await drag(page, line, -100);
          const kept = (await widths(page)).pane;
          await page.reload();
          await load(page, panel);
          expect((await widths(page)).pane).toBe(kept);
          // And only for this kind: the other opens at its own width.
          await load(page, panel === "computer" ? "artifact" : "computer");
          expect((await widths(page)).pane).toBe(
            panel === "computer" ? 560 : 360,
          );
        } finally {
          await page.context().close();
        }
      }, 60_000);
    }

    test(`shut, the panel leaves the conversation the whole window, and it eases open to its width and shut again, in ${engine}`, async () => {
      for (const window of [WINDOW, { width: 700, height: 900 }]) {
        const page = await newPage(engine, window);
        try {
          await load(page, "computer", "&closed");
          expect(await widths(page)).toEqual({ main: window.width, pane: 0 });
          await expectSettled(() =>
            page.getByRole("separator", { name: "Resize the panel" }).count(),
          ).toBe(0);
        } finally {
          await page.context().close();
        }
      }
      const page = await newPage(engine);
      try {
        await load(page, "computer", "&closed");
        // Shut, nothing in the pane takes the keyboard: Tab from the conversation leaves the page.
        const opener = page.getByRole("button", {
          name: "Details",
          exact: true,
        });
        await opener.focus();
        await page.keyboard.press("Tab");
        expect(
          await page.evaluate(() =>
            Boolean(
              document.activeElement?.closest('[data-slot="detail-pane"]'),
            ),
          ),
        ).toBe(false);
        await opener.click();
        await page.getByText("The Bot's screen").waitFor();
        await still(page);
        expect((await widths(page)).pane).toBe(360);
        expect((await widths(page)).main).toBe(WINDOW.width - 360);
        await page.getByRole("button", { name: "Close details" }).click();
        await still(page);
        expect(await widths(page)).toEqual({ main: WINDOW.width, pane: 0 });
      } finally {
        await page.context().close();
      }
    }, 60_000);

    test(`a pane that turns into another kind takes that kind's width, and turning back gives the first its own again, in ${engine}`, async () => {
      const page = await newPage(engine);
      try {
        await load(page, "artifact");
        const line = page.getByRole("separator", { name: "Resize the panel" });
        await drag(page, line, -200);
        expect((await widths(page)).pane).toBe(760);
        await page.getByRole("button", { name: "Show the Computer" }).click();
        await still(page);
        expect(await widths(page)).toEqual({
          pane: 360,
          main: WINDOW.width - 360,
        });
        await page.getByRole("button", { name: "Show the artifact" }).click();
        await still(page);
        expect((await widths(page)).pane).toBe(760);
      } finally {
        await page.context().close();
      }
    }, 60_000);

    test(`on a phone the panel is a sheet over the conversation, with no line to drag, in ${engine}`, async () => {
      const page = await newPage(engine, PHONE);
      try {
        await load(page, "artifact");
        await page.getByRole("dialog", { name: "Quarterly report" }).waitFor();
        await expectSettled(() =>
          page.getByRole("separator", { name: "Resize the panel" }).count(),
        ).toBe(0);
        // The conversation keeps the whole window under the sheet.
        expect((await widths(page)).main).toBe(PHONE.width);
      } finally {
        await page.context().close();
      }
    }, 60_000);
  }
});
