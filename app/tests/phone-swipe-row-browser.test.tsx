import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type {
  Browser,
  BrowserContextOptions,
  BrowserType,
  Locator,
  Page,
} from "playwright-core";
import { compile } from "tailwindcss";
import { expectSettled } from "../../tests/support/settled-read";
import { steadyBox } from "../../tests/support/steady-box";
import { atTestEnd } from "../../tests/support/wait-until";
import { browserBuild } from "./browser-bundle";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";

/**
 * On a phone, a list row's swipe only shows an action or dismisses: nothing that does work runs from
 * a swipe, and the list keeps its vertical scrolling and the system its edge Back.
 *
 * The design's exercise ("distinguish a swipe from a decision"): a slow vertical drag and an
 * interrupted diagonal reveal nothing; a start at the screen's edge is left to the system; a short
 * swipe only reveals, and Pin needs a tap; a deliberate full swipe on an Inbox row dismisses, once,
 * and never runs the other side's action; Escape puts the row back with focus on it; the click a
 * browser makes under the lifting finger presses nothing.
 *
 * Drawn in a real browser at an iPhone's 390x844 with a touch screen, with the app's stylesheet and
 * the new design switched on. The finger: in Chromium, Chromium's own touch input
 * (`Input.dispatchTouchEvent` over CDP), so the browser decides what a vertical drag is and cancels
 * the row's pointer itself; in WebKit, whose Playwright touch screen only taps, touch pointer events
 * dispatched on the element under the finger, as WebKit would send them.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/phone-swipe-row-browser.test.tsx
 *
 * Chromium by default. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With OPENBOT_APP_SHOTS=<dir>
 * a revealed Pin row and a ready Dismiss row are saved, light and dark.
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
type Engine = (typeof engines)[number];

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";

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

const browsers = new Map<Engine, Browser>();
const phones: Partial<Record<Engine, BrowserContextOptions>> = {};
let script: string;

beforeAll(async () => {
  if (!asked) return;
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "phone-swipe-row-browser.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
  });
  if (!built.success) throw new AggregateError(built.logs, "bundle failed");
  const entry = built.outputs.find((output) => output.kind === "entry-point");
  if (!entry) throw new Error("bundle has no entry point");
  script = await entry.text();
  const playwright = await import("playwright-core");
  for (const engine of engines) {
    const type: BrowserType = playwright[engine];
    browsers.set(
      engine,
      await type.launch(engine === "chromium" ? { channel: "chromium" } : {}),
    );
    const { defaultBrowserType: _, ...phone } =
      playwright.devices[engine === "webkit" ? "iPhone 15" : "Pixel 7"];
    phones[engine] = { ...phone, viewport: { width: 390, height: 844 } };
  }
}, 120_000);

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
}, BROWSER_TEARDOWN_MS);

async function open(engine: Engine, dark = false): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    ...phones[engine],
    reducedMotion: "reduce",
    colorScheme: dark ? "dark" : "light",
  });
  atTestEnd(() => page.close());
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/rows.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" data-redesign${dark ? ' class="dark"' : ""}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/rows.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/`);
  await rows(page).first().waitFor();
  const classes = await page.evaluate(() => [
    ...new Set(
      [...document.querySelectorAll("[class]")].flatMap((element) => [
        ...element.classList,
      ]),
    ),
  ]);
  await page.addStyleTag({ content: await stylesheet(classes) });
  // The row clips and lets only vertical panning through once the phone's rules have landed.
  await expectSettled(() =>
    rows(page)
      .first()
      .evaluate((el) => getComputedStyle(el).touchAction),
  ).toBe("pan-y pinch-zoom");
  return page;
}

const rows = (page: Page) => page.locator("[data-swipe-row]");
const pinRow = (page: Page) => rows(page).nth(0);
const reviewRow = (page: Page) => rows(page).nth(1);
const dismissOnlyRow = (page: Page) => rows(page).nth(2);
const action = (row: Locator, side: "start" | "end") =>
  row.locator(`[data-swipe-action="${side}"]`);

/** What the fixture page keeps for the test (phone-swipe-row-browser.fixture.tsx). */
type Fixture = {
  swipeCalls: Record<
    "pin" | "review" | "dismiss" | "dismissOnly" | "open" | "preview",
    number
  >;
  swipeRerender: () => void;
};

/** What has run so far: each action, a press on a row's own link, the row's menu. */
const calls = (page: Page) =>
  page.evaluate(() => ({ ...(window as unknown as Fixture).swipeCalls }));

/** Where the row has moved to, by its `data-side`: null at rest. */
const side = (row: Locator) => row.getAttribute("data-side");
const inert = (button: Locator) =>
  button.evaluate((el) => el.hasAttribute("inert"));

type Point = { x: number; y: number };

/**
 * A finger on the page: down at `from`, through each of `path`, and up (or held). Chromium's own
 * touch input; in WebKit, touch pointer events on the element first touched (a touch keeps its
 * target, as WebKit's implicit capture does).
 */
async function finger(
  page: Page,
  engine: Engine,
  from: Point,
  path: Point[],
  {
    lift = true,
    between,
  }: { lift?: boolean; between?: () => Promise<void> } = {},
) {
  if (engine === "chromium") {
    const cdp = await page.context().newCDPSession(page);
    const touch = (type: "touchStart" | "touchMove" | "touchEnd", p: Point) =>
      cdp.send("Input.dispatchTouchEvent", {
        type,
        touchPoints: type === "touchEnd" ? [] : [{ x: p.x, y: p.y }],
      });
    await touch("touchStart", from);
    for (const [i, p] of path.entries()) {
      await touch("touchMove", p);
      if (between && i === Math.floor(path.length / 2)) await between();
    }
    if (lift) await touch("touchEnd", path.at(-1) ?? from);
    await cdp.detach();
    return;
  }
  const half = between ? Math.floor(path.length / 2) + 1 : path.length;
  const send = (moves: Point[], down: boolean, up: boolean) =>
    page.evaluate(
      ({ from, moves, down, up }) => {
        const held = window as unknown as { swipeFinger?: Element };
        if (down)
          held.swipeFinger =
            document.elementFromPoint(from.x, from.y) ?? document.body;
        const target = held.swipeFinger ?? document.body;
        const fire = (type: string, p: { x: number; y: number }) =>
          target.dispatchEvent(
            new PointerEvent(type, {
              pointerId: 11,
              pointerType: "touch",
              isPrimary: true,
              clientX: p.x,
              clientY: p.y,
              bubbles: true,
              cancelable: true,
              composed: true,
              button: type === "pointermove" ? -1 : 0,
            }),
          );
        if (down) fire("pointerdown", from);
        for (const p of moves) fire("pointermove", p);
        if (up) fire("pointerup", moves.at(-1) ?? from);
      },
      { from, moves, down, up },
    );
  await send(path.slice(0, half), true, lift && !between);
  if (between) {
    await between();
    await send(path.slice(half), false, lift);
  }
}

/** Steps from `from` by (dx, dy) in `steps` equal moves. */
function line(from: Point, dx: number, dy: number, steps = 10): Point[] {
  return Array.from({ length: steps }, (_, i) => ({
    x: from.x + (dx * (i + 1)) / steps,
    y: from.y + (dy * (i + 1)) / steps,
  }));
}

async function middleOf(row: Locator, x?: number): Promise<Point> {
  const box = await steadyBox(row);
  if (!box) throw new Error("row not drawn");
  return { x: x ?? box.x + box.width / 2, y: box.y + box.height / 2 };
}

describe.skipIf(!asked)("a phone list row's swipe", () => {
  for (const engine of engines) {
    test(`a vertical drag and an interrupted diagonal reveal nothing, in ${engine}`, async () => {
      const page = await open(engine);
      const row = reviewRow(page);
      const at = await middleOf(row, 250);
      // Slow and vertical: the list's.
      await finger(page, engine, at, line(at, 3, 120, 24));
      await expectSettled(() => side(row)).toBe(null);
      await expectSettled(() => inert(action(row, "end"))).toBe(true);
      await expectSettled(() => inert(action(row, "start"))).toBe(true);
      // A diagonal, never 1.35 times more across than down, lifted part way: not a swipe.
      const again = await middleOf(row, 250);
      await finger(page, engine, again, line(again, -12, 10, 4));
      await expectSettled(() => side(row)).toBe(null);
      // A diagonal going on more down than across: the list's, however far it goes across.
      const third = await middleOf(row, 250);
      await finger(page, engine, third, line(third, -60, 72, 12));
      await expectSettled(() => side(row)).toBe(null);
      await expectSettled(() => inert(action(row, "end"))).toBe(true);
      expect(await calls(page)).toMatchObject({
        dismiss: 0,
        review: 0,
        open: 0,
      });
    }, 60_000);

    test(`a short swipe shows Pin and pins nothing until it is tapped, and the lifting finger's click presses nothing, in ${engine}`, async () => {
      const page = await open(engine);
      const row = pinRow(page);
      const at = await middleOf(row, 250);
      await finger(page, engine, at, line(at, -50, 0));
      await expectSettled(() => side(row)).toBe("end");
      const pin = action(row, "end");
      await expectSettled(() => inert(pin)).toBe(false);
      await expectSettled(() => pin.getAttribute("aria-label")).toBe(
        "Pin Weekly report",
      );
      // The click a phone browser makes under the finger as it lifts lands on the action now
      // showing there: it is swallowed.
      await pin.evaluate((el) =>
        el.dispatchEvent(
          new MouseEvent("click", {
            bubbles: true,
            cancelable: true,
            detail: 1,
          }),
        ),
      );
      expect(await calls(page)).toMatchObject({ pin: 0, open: 0 });
      // A tap of its own pins, and the row goes back.
      await pin.tap();
      await expectSettled(async () => (await calls(page)).pin).toBe(1);
      await expectSettled(() => side(row)).toBe(null);
      await expectSettled(() => pin.getAttribute("aria-label")).toBe(
        "Unpin Weekly report",
      );
      await expectSettled(() => inert(pin)).toBe(true);
    }, 60_000);

    test(`a full swipe on an Inbox row dismisses once and never reviews, in ${engine}`, async () => {
      const page = await open(engine);
      const row = reviewRow(page);
      const at = await middleOf(row, 300);
      // 220px left on a 390px row: past its 156px full swipe.
      await finger(page, engine, at, line(at, -220, 0, 14));
      await expectSettled(async () => (await calls(page)).dismiss).toBe(1);
      await expectSettled(() => side(row)).toBe(null);
      expect(await calls(page)).toMatchObject({
        dismiss: 1,
        review: 0,
        open: 0,
        dismissOnly: 0,
      });
    }, 60_000);

    test(`a start at the screen's edge is left to the system, in ${engine}`, async () => {
      const page = await open(engine);
      // Right from the left edge (system Back) on a row with a right-swipe action.
      const left = await middleOf(reviewRow(page), 10);
      await finger(page, engine, left, line(left, 160, 0));
      // Left from the right edge.
      const right = await middleOf(dismissOnlyRow(page), 380);
      await finger(page, engine, right, line(right, -200, 0, 14));
      await expectSettled(() => side(reviewRow(page))).toBe(null);
      await expectSettled(() => side(dismissOnlyRow(page))).toBe(null);
      expect(await calls(page)).toMatchObject({
        review: 0,
        dismiss: 0,
        dismissOnly: 0,
      });
    }, 60_000);

    test(`Escape puts a shown row back with focus on the row, and the list drawn again keeps it shown, in ${engine}`, async () => {
      const page = await open(engine);
      const row = pinRow(page);
      const at = await middleOf(row, 250);
      // A live update in the middle of the swipe does not interrupt it.
      await finger(page, engine, at, line(at, -60, 0), {
        between: () =>
          page.evaluate(() => (window as unknown as Fixture).swipeRerender()),
      });
      await expectSettled(() => side(row)).toBe("end");
      await page.evaluate(() => (window as unknown as Fixture).swipeRerender());
      await expectSettled(() =>
        page.locator("[data-slot=list]").getAttribute("data-tick"),
      ).toBe("2");
      await expectSettled(() => side(row)).toBe("end");
      await expectSettled(() => inert(action(row, "end"))).toBe(false);
      await action(row, "end").focus();
      await page.keyboard.press("Escape");
      await expectSettled(() => side(row)).toBe(null);
      await expectSettled(() => inert(action(row, "end"))).toBe(true);
      await expectSettled(() =>
        row.evaluate((el) =>
          el.querySelector("[data-swipe-content] a")?.matches(":focus"),
        ),
      ).toBe(true);
      // The row's menu from the keyboard: Shift+F10.
      await page.keyboard.press("Shift+F10");
      await expectSettled(async () => (await calls(page)).preview).toBe(1);
      expect(await calls(page)).toMatchObject({ pin: 0 });
    }, 60_000);
  }

  test.if(!!shots && engines.includes("chromium"))(
    "screenshots: a revealed Pin row and a ready Dismiss row, light and dark",
    async () => {
      for (const dark of [false, true]) {
        const theme = dark ? "dark" : "light";
        const page = await open("chromium", dark);
        const pin = pinRow(page);
        const at = await middleOf(pin, 250);
        await finger(page, "chromium", at, line(at, -60, 0));
        await expectSettled(() => side(pin)).toBe("end");
        await shoot(page, `pin-revealed-${theme}`);
        // Held past the full swipe, the finger still down: Dismiss is ready. (Touching another row
        // puts the Pin row back: one row shows its action at a time.)
        const row = reviewRow(page);
        const from = await middleOf(row, 300);
        await finger(page, "chromium", from, line(from, -170, 0, 12), {
          lift: false,
        });
        await expectSettled(() =>
          row.evaluate((el) => el.hasAttribute("data-ready")),
        ).toBe(true);
        await expectSettled(() => side(pin)).toBe(null);
        await shoot(page, `dismiss-ready-${theme}`);
        await page.close();
      }
    },
    60_000,
  );
});

async function shoot(page: Page, name: string) {
  if (!shots) return;
  await still(page);
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `swipe-${name}.png`) });
}
