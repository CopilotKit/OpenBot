import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type {
  Browser,
  BrowserContextOptions,
  BrowserType,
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
 * THE PHONE SHELL'S GESTURES, as the design has them (the prototype's phoneGestures and its
 * `chatopts` scene), in a real browser at an iPhone's 390x844 with a touch screen:
 *
 * - The swipe that goes Back: from 24px in, a rightward swipe of the transcript shows a round cue
 *   that fills with the Bot's colour once letting go would go back, and letting go presses the
 *   screen's real Back button, once. Never from the screen's own edge (the system's), from a
 *   control, on a slow short swipe or a vertical drag, inside a table that scrolls across, or with
 *   a dialog open.
 * - Holding a row: the row's options open as the design's sheet, with a preview of the subthread
 *   at the top (the Bot, its title, the start of its text) that opens it, and the options below.
 *   Close puts the focus back on the row; the preview never opens the subthread by itself.
 * - The header while reading sits on 82% of the page's colour, blurred 19px.
 *
 * Chromium's own touch input (`Input.dispatchTouchEvent` over CDP); WebKit's Playwright touch
 * screen only taps, so WebKit gets touch pointer events as WebKit would send them.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/phone-shell-browser.test.tsx
 *
 * Chromium by default. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With OPENBOT_APP_SHOTS=<dir>
 * the cue mid-swipe and the preview sheet are saved, at 390 and 350 wide, light and dark.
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
const PHONE = { width: 390, height: 844 };
const NARROW = { width: 350, height: 760 };

beforeAll(async () => {
  if (!asked) return;
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "phone-shell-browser.fixture.tsx")],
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
    phones[engine] = phone;
  }
}, 120_000);

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
}, BROWSER_TEARDOWN_MS);

async function open(
  engine: Engine,
  path: "/subthread" | "/list",
  { dark = false, size = PHONE } = {},
): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    ...phones[engine],
    viewport: size,
    reducedMotion: "reduce",
    colorScheme: dark ? "dark" : "light",
  });
  atTestEnd(() => page.close());
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, (route) => {
    const at = new URL(route.request().url()).pathname;
    if (at === "/shell.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, at.split("/").pop() ?? "");
    if (at.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" data-redesign${dark ? ' class="dark"' : ""}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/shell.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}${path}`);
  await page
    .locator(path === "/list" ? "[data-swipe-row]" : "[data-phone-transcript]")
    .first()
    .waitFor();
  const classes = await page.evaluate(() => [
    ...new Set(
      [...document.querySelectorAll("[class]")].flatMap((element) => [
        ...element.classList,
      ]),
    ),
  ]);
  // And the classes of what opens later: the sheet hides its title for screen readers alone.
  await page.addStyleTag({
    content: await stylesheet([...classes, "sr-only"]),
  });
  // The phone's rules have landed once the header sits on the page's glass.
  if (path === "/subthread")
    await expectSettled(() =>
      page
        .locator("[data-phone-header]")
        .evaluate((el) => getComputedStyle(el).backdropFilter),
    ).toBe("blur(19px)");
  return page;
}

type Calls = Record<
  "back" | "open" | "rowLink" | "rename" | "inTranscript",
  number
>;
const calls = (page: Page) =>
  page.evaluate(() => ({
    ...(window as unknown as { shellCalls: Calls }).shellCalls,
  }));

type Point = { x: number; y: number };

/**
 * A finger on the page: down at `from`, through each of `path`, and up (or held, with `between`
 * run at the middle). Chromium's own touch input; in WebKit, touch pointer events on the element
 * first touched (a touch keeps its target, as WebKit's implicit capture does).
 */
async function finger(
  page: Page,
  engine: Engine,
  from: Point,
  path: Point[],
  { between, wait = 16 }: { between?: () => Promise<void>; wait?: number } = {},
) {
  const middle = Math.floor(path.length / 2);
  if (engine === "chromium") {
    const cdp = await page.context().newCDPSession(page);
    const touch = (type: "touchStart" | "touchMove" | "touchEnd", p: Point) =>
      cdp.send("Input.dispatchTouchEvent", {
        type,
        touchPoints: type === "touchEnd" ? [] : [{ x: p.x, y: p.y }],
      });
    await touch("touchStart", from);
    for (const [i, p] of path.entries()) {
      // A finger's pace, so the speed the release reads is a person's, not a script's.
      await page.evaluate((ms) => new Promise((r) => setTimeout(r, ms)), wait);
      await touch("touchMove", p);
      if (between && i === middle) await between();
    }
    await touch("touchEnd", path.at(-1) ?? from);
    await cdp.detach();
    return;
  }
  const send = (moves: Point[], down: boolean, up: boolean) =>
    page.evaluate(
      async ({ from, moves, down, up, wait }) => {
        const held = window as unknown as { shellFinger?: Element };
        if (down)
          held.shellFinger =
            document.elementFromPoint(from.x, from.y) ?? document.body;
        const target = held.shellFinger ?? document.body;
        const fire = (type: string, p: { x: number; y: number }) =>
          target.dispatchEvent(
            new PointerEvent(type, {
              pointerId: 12,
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
        for (const p of moves) {
          await new Promise((r) => setTimeout(r, wait));
          fire("pointermove", p);
        }
        if (up) fire("pointerup", moves.at(-1) ?? from);
      },
      { from, moves, down, up, wait },
    );
  const half = between ? middle + 1 : path.length;
  await send(path.slice(0, half), true, !between);
  if (between) {
    await between();
    await send(path.slice(half), false, true);
  }
}

/** Steps from `from` by (dx, dy) in `steps` equal moves. */
function line(from: Point, dx: number, dy: number, steps = 10): Point[] {
  return Array.from({ length: steps }, (_, i) => ({
    x: from.x + (dx * (i + 1)) / steps,
    y: from.y + (dy * (i + 1)) / steps,
  }));
}

/** The cue as drawn: whether it shows, is ready, and its fill. */
const cue = (page: Page) =>
  page.locator("[data-phone-back-cue]").evaluate((el) => ({
    active: el.hasAttribute("data-active"),
    ready: el.hasAttribute("data-ready"),
    finish: el.getAttribute("data-finish"),
    fill: getComputedStyle(el).backgroundColor,
    width: el.getBoundingClientRect().width,
  }));

/** Where the transcript's text is, below the header, at `x`. */
async function inTranscript(page: Page, x: number): Promise<Point> {
  const box = await steadyBox(page.locator("[data-phone-transcript]"));
  if (!box) throw new Error("no transcript");
  return { x, y: box.y + box.height * 0.6 };
}

/** A long press on the row, held until the row's options open, then let go. */
async function hold(page: Page, engine: Engine, at: Point) {
  const opened = () =>
    expectSettled(() => page.getByRole("dialog").count()).toBe(1);
  await finger(page, engine, at, [at, { x: at.x + 1, y: at.y }], {
    between: opened,
  });
}

describe.skipIf(!asked)("the phone shell's gestures", () => {
  for (const engine of engines) {
    test(`a swipe from 24px in goes back once, the cue filling in the Bot's colour, in ${engine}`, async () => {
      const page = await open(engine, "/subthread");
      const from = await inTranscript(page, 40);
      let mid: Awaited<ReturnType<typeof cue>> | undefined;
      // Halfway, 103px across: past the 76px where letting go goes back.
      await finger(page, engine, from, line(from, 180, 4, 14), {
        between: async () => {
          mid = await cue(page);
        },
      });
      expect(mid?.active).toBe(true);
      expect(mid?.ready).toBe(true);
      expect(mid?.width).toBe(42);
      // The Bot's saved finish, Lilac, carried onto the cue: its fill is the Bot's own.
      expect(mid?.finish).toBe("lilac");
      const lilac = await page
        .locator("[data-slot=subthread]")
        .evaluate((el) =>
          getComputedStyle(el).getPropertyValue("--bot-action").trim(),
        );
      expect(lilac).not.toBe("");
      await expectSettled(async () => (await calls(page)).back).toBe(1);
      await expectSettled(async () => (await cue(page)).active).toBe(false);
      expect((await calls(page)).inTranscript).toBe(0);
    }, 60_000);

    test(`no Back from the edge, a control, a short slow swipe, a vertical drag or a wide table, in ${engine}`, async () => {
      const page = await open(engine, "/subthread");
      // From the screen's own edge: the system's.
      const edge = await inTranscript(page, 12);
      await finger(page, engine, edge, line(edge, 130, 0, 14));
      // A short swipe, let go slowly: the cue goes back.
      const short = await inTranscript(page, 60);
      await finger(page, engine, short, line(short, 30, 0, 10), { wait: 40 });
      // Up the transcript: the transcript's scroll.
      const up = await inTranscript(page, 60);
      await finger(page, engine, up, line(up, 6, -160, 14));
      // On a control in the transcript.
      const button = await steadyBox(page.locator("[data-slot=in-transcript]"));
      if (!button) throw new Error("no button");
      const onButton = { x: button.x + 30, y: button.y + button.height / 2 };
      await finger(page, engine, onButton, line(onButton, 130, 0, 14));
      // Inside a table that scrolls across: the table's.
      const table = await steadyBox(page.locator("[data-slot=wide-table]"));
      if (!table) throw new Error("no table");
      const onTable = { x: 60, y: table.y + table.height / 2 };
      await finger(page, engine, onTable, line(onTable, 130, 0, 14));
      await still(page);
      expect(await calls(page)).toMatchObject({ back: 0 });
      expect((await cue(page)).active).toBe(false);
    }, 60_000);

    test(`holding a row opens its options with a preview, as the design's sheet, in ${engine}`, async () => {
      const page = await open(engine, "/list");
      const row = page.locator("[data-swipe-row]").first();
      const box = await steadyBox(row);
      if (!box) throw new Error("no row");
      await hold(page, engine, { x: 200, y: box.y + box.height / 2 });
      const sheet = page.getByRole("dialog", {
        name: "Engineering · Subthread options",
      });
      await sheet.waitFor();
      const peek = sheet.getByRole("button", {
        name: "Open subthread, Integration test results",
      });
      await peek.waitFor();
      // The sheet, against the design's `chatopts` phone geometry: full width, down to the bottom,
      // 96% glass blurred 27px, its top corners 3px, 8px in at the sides and 12px at the foot.
      const drawn = await sheet.evaluate((el) => {
        const s = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        const orb = el.querySelector(".phone-preview-owner > *");
        const items = [
          ...el.querySelectorAll(".phone-sheet-item:not(.phone-preview-open)"),
        ].map((item) => Math.round(item.getBoundingClientRect().height));
        return {
          x: r.x,
          width: r.width,
          bottom: r.bottom,
          radius: s.borderRadius,
          padding: [s.paddingLeft, s.paddingRight],
          blur: s.backdropFilter,
          fill: s.backgroundColor,
          orbX: orb ? Math.round(orb.getBoundingClientRect().x) : null,
          orbSize: orb ? Math.round(orb.getBoundingClientRect().width) : null,
          items,
        };
      });
      expect(drawn.x).toBe(0);
      expect(drawn.width).toBe(390);
      expect(drawn.bottom).toBe(844);
      expect(drawn.radius).toBe("3px 3px 0px 0px");
      expect(drawn.padding).toEqual(["8px", "8px"]);
      expect(drawn.blur).toContain("blur(27px)");
      expect(drawn.fill).toMatch(/0\.96\)$/);
      expect(drawn.orbX).toBe(20);
      expect(drawn.orbSize).toBe(22);
      expect(drawn.items).toEqual([50, 50, 50, 50, 50]);
      // The sheet's name is for screen readers: the Bot's name is what shows at the top.
      const titleShown = await sheet
        .locator(".phone-sheet-head h2, .phone-sheet-head [id]")
        .first()
        .evaluate((el) => el.getBoundingClientRect().width > 1);
      expect(titleShown).toBe(false);
      // Delete in the alert colour.
      const danger = await sheet
        .locator("[data-tone=danger]")
        .evaluate((el) => getComputedStyle(el).color);
      const plain = await sheet
        .locator(".phone-sheet-item:not([data-tone])")
        .nth(1)
        .evaluate((el) => getComputedStyle(el).color);
      expect(danger).not.toBe(plain);
      // Close: back on the row, and the preview never opened the subthread.
      await sheet.getByRole("button", { name: "Close" }).click();
      await expectSettled(() => page.getByRole("dialog").count()).toBe(0);
      await expectSettled(() =>
        page.evaluate(
          () =>
            !!document.activeElement?.closest("[data-swipe-row]") ||
            !!document.activeElement?.matches("[data-swipe-row] *"),
        ),
      ).toBe(true);
      expect(await calls(page)).toMatchObject({ open: 0, rowLink: 0 });
      // The preview opens the subthread.
      await hold(page, engine, { x: 200, y: box.y + box.height / 2 });
      await page
        .getByRole("button", {
          name: "Open subthread, Integration test results",
        })
        .click();
      await expectSettled(async () => (await calls(page)).open).toBe(1);
      await expectSettled(() => page.getByRole("dialog").count()).toBe(0);
    }, 60_000);

    test(`with the row's options open, the edge swipe does nothing, in ${engine}`, async () => {
      const page = await open(engine, "/subthread");
      await page.evaluate(() => {
        const dialog = document.createElement("dialog");
        dialog.textContent = "Open";
        document.body.append(dialog);
        dialog.show();
      });
      const from = await inTranscript(page, 40);
      await finger(page, engine, from, line(from, 130, 0, 14));
      await still(page);
      expect(await calls(page)).toMatchObject({ back: 0 });
    }, 60_000);
  }

  test.if(!!shots && engines.includes("chromium"))(
    "screenshots: the cue mid-swipe and the preview sheet, at 390 and 350, light and dark",
    async () => {
      for (const dark of [false, true])
        for (const size of [PHONE, NARROW]) {
          const name = `${size.width}-${dark ? "dark" : "light"}`;
          const page = await open("chromium", "/subthread", { dark, size });
          const from = await inTranscript(page, 40);
          await finger(page, "chromium", from, line(from, 180, 0, 14), {
            between: () => shoot(page, `edge-back-${name}`),
          });
          await page.close();
          const list = await open("chromium", "/list", { dark, size });
          const row = await steadyBox(list.locator("[data-swipe-row]").first());
          if (!row) throw new Error("no row");
          await hold(list, "chromium", { x: 200, y: row.y + row.height / 2 });
          await shoot(list, `row-preview-${name}`);
          await list.close();
        }
    },
    180_000,
  );
});

async function shoot(page: Page, name: string) {
  if (!shots) return;
  await still(page);
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${name}.png`) });
}
