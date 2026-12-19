import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type {
  Browser,
  BrowserContextOptions,
  BrowserType,
  Locator,
  Page,
} from "playwright-core";
import { compile } from "tailwindcss";
import { atTestEnd, waitUntil } from "../../tests/support/wait-until";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";
import { steadyBox } from "../../tests/support/steady-box";
import { browserBuild } from "./browser-bundle";

/**
 * On a phone, a size tapped on the model picker's slider is the model the conversation runs on.
 *
 * Reported from OpenBot in an iPhone's browser: in Simplified, a tap on the slider moved it and the
 * popup's heading said the new size, but the composer's button still said "Medium", and closing the
 * popup put the slider back. The tap never reached the composer. Base UI's slider started its press
 * twice on a touch screen, once for the finger's `pointerdown` and again for the `touchstart` the
 * browser sends after it, and the second start forgot the value the first had set, so nothing was
 * committed when the finger came up (Base UI #5779, fixed in @base-ui/react 1.9.0). A mouse sends no
 * `touchstart`, which is why a computer never saw it.
 *
 * Drawn in a real browser with a phone's touch screen (an iPhone's in WebKit, an Android phone's in
 * Chromium), because which events a finger sends, and in what order, is the browser's to say. The
 * picker is the real component, bundled from the fixture beside this file, keeping its pick as a
 * conversation does, with the app's stylesheet. The person taps with a finger: the slider's stops,
 * the providers, and the page outside the popup to close it. A drag along the slider is Chromium's
 * alone: Playwright drives a finger that moves only there (WebKit's touch screen only taps).
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/model-picker-touch.test.tsx
 *
 * Chromium by default. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> the popup is saved after the tap, and the picker once it has closed, as
 * model-picker-touch-<engine>-<tapped|closed>.png.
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
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "model-picker-touch.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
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

/** Styles what the page draws now: opening the popup drew classes the last sheet was not built for. */
async function restyle(page: Page) {
  const classes = await page.evaluate(() => [
    ...new Set(
      [...document.querySelectorAll("[class]")].flatMap((element) => [
        ...element.classList,
      ]),
    ),
  ]);
  await page.addStyleTag({ content: await stylesheet(classes) });
}

const browsers = new Map<string, Browser>();
let script: string;
const phones: Record<string, BrowserContextOptions> = {};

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
    // A phone's screen, touch and pointer, at the 390px of the report's iPhone.
    const { defaultBrowserType: _, ...phone } =
      playwright.devices[engine === "webkit" ? "iPhone 15" : "Pixel 7"];
    phones[engine] = { ...phone, viewport: { width: 390, height: 844 } };
  }
}, 120_000);

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
}, BROWSER_TEARDOWN_MS);

async function open(engine: "chromium" | "webkit"): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    ...phones[engine],
    reducedMotion: "reduce",
  });
  // Closed once the test ends, however it ends: a wait that never comes true never reaches the
  // test's own `finally`. A page already closed closes again quietly.
  atTestEnd(() => page.close());
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/picker.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    return route.fulfill({
      contentType: "text/html",
      body: '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/picker.js"></script></body></html>',
    });
  });
  await page.goto(`${ORIGIN}/`);
  await trigger(page).waitFor();
  await restyle(page);
  return page;
}

const trigger = (page: Page) => page.locator("[data-slot=composer-model]");
const popup = (page: Page) => page.locator("[data-slot=model-picker-simple]");
/** What the composer holds: the pick a run would be sent with. */
const picked = async (page: Page) =>
  JSON.parse(
    (await page.locator("[data-slot=picked]").textContent()) ?? "null",
  );

/**
 * What `read` says once it has settled on `want`, for the test to compare. No deadline of its own: a
 * read that never comes to `want` meets the test's own limit, which says what it last read.
 */
async function settled<T>(read: () => Promise<T>, want: T): Promise<T> {
  let now: T | undefined;
  await waitUntil(
    async () => {
      now = await read();
      return Bun.deepEquals(now, want);
    },
    () => `${JSON.stringify(want)}, last read ${JSON.stringify(now)}`,
    { every: 25 },
  );
  return now as T;
}

/** Opens the popup with a tap, and waits for the slider in it. */
async function tapOpen(page: Page): Promise<Locator> {
  await trigger(page).tap();
  const shown = popup(page);
  const dot = shown.locator("[data-slot=slider-stop]").first();
  await dot.waitFor({ state: "attached" });
  // The dots have a size only once the popup's own classes are styled.
  await restyle(page);
  await dot.waitFor();
  return shown;
}

/**
 * The middle of the slider's stop `index`, its dot, where a finger lands on it: read once the popup
 * has stopped moving, since it opens in one place and moves a frame later (#3602).
 */
async function stopAt(shown: Locator, index: number) {
  const dot = await steadyBox(
    shown.locator("[data-slot=slider-stop]").nth(index),
  );
  if (!dot) throw new Error(`no stop ${index}`);
  return { x: dot.x + dot.width / 2, y: dot.y + dot.height / 2 };
}

/** A finger tapped on the slider's stop `index`. */
async function tapStop(page: Page, index: number) {
  const { x, y } = await stopAt(popup(page), index);
  await page.touchscreen.tap(x, y);
}

/** OpenAI's Extra large, the slider's last stop. */
const EXTRA_LARGE = {
  model: "gpt-6.2-astra",
  effort: "xhigh",
  connection: "openai",
};

describe.skipIf(!asked)("the model picker's slider, on a touch screen", () => {
  for (const engine of engines) {
    test(`a tapped size is picked, and stays picked when the popup closes, in ${engine}`, async () => {
      const page = await open(engine);
      try {
        const shown = await tapOpen(page);
        await tapStop(page, 4);
        // In the popup the tap shows at once, as it always did: the heading says the size.
        expect(
          await settled(
            () => shown.getByRole("heading").innerText(),
            "Extra large",
          ),
        ).toBe("Extra large");
        // Still open on the slider, for the next size: a pick doesn't close it.
        await expectSettled(() => popup(page).isVisible()).toBe(true);
        if (shots) {
          await still(page);
          mkdirSync(shots, { recursive: true });
          await page.screenshot({
            path: join(shots, `model-picker-touch-${engine}-tapped.png`),
          });
        }

        // Atai's steps: a tap outside to close it. The pick stays, the composer holds Extra large,
        // OpenAI's, and a run is sent on it. Before, the slider sprang back to Medium here.
        await page.touchscreen.tap(195, 120);
        await popup(page).waitFor({ state: "hidden" });
        const holds = await settled(() => picked(page), EXTRA_LARGE);
        if (shots) {
          await still(page);
          await page.screenshot({
            path: join(shots, `model-picker-touch-${engine}-closed.png`),
          });
        }
        expect(holds).toEqual(EXTRA_LARGE);
        await expectSettled(() =>
          trigger(page).getAttribute("aria-label"),
        ).toBe("Model: Extra large, GPT-6.2 Astra · Extra high");
        await expectSettled(() => trigger(page).innerText()).toContain(
          "Extra large",
        );

        // Opened again, it is on Extra large, and a tap on the far end picks Extra small.
        const again = await tapOpen(page);
        await expectSettled(() =>
          again.locator('input[type="range"]').getAttribute("aria-valuetext"),
        ).toBe("Extra large");
        await tapStop(page, 0);
        const extraSmall = {
          model: "gpt-6-luna",
          effort: "low",
          connection: "openai",
        };
        expect(await settled(() => picked(page), extraSmall)).toEqual(
          extraSmall,
        );
        await expectSettled(() => trigger(page).innerText()).toContain(
          "Extra small",
        );
      } finally {
        await page.close();
      }
    }, 60_000);

    test(`a tapped provider is picked at the size in use, and a tapped size on it, in ${engine}`, async () => {
      const page = await open(engine);
      try {
        const shown = await tapOpen(page);
        await shown
          .getByRole("group", { name: "AI providers" })
          .getByRole("button", { name: /Claude|Anthropic/ })
          .tap();
        // Anthropic's Medium, the size in use.
        const medium = {
          model: "claude-sonnet-5-5",
          effort: "medium",
          connection: "anthropic",
        };
        expect(await settled(() => picked(page), medium)).toEqual(medium);
        await tapStop(page, 3);
        const large = {
          model: "claude-opus-5-5",
          effort: "high",
          connection: "anthropic",
        };
        expect(await settled(() => picked(page), large)).toEqual(large);
        await expectSettled(() => trigger(page).innerText()).toContain("Large");
      } finally {
        await page.close();
      }
    }, 60_000);
  }

  test.if(engines.includes("chromium"))(
    "a finger dragged along the slider picks the size it lets go on, in chromium",
    async () => {
      const page = await open("chromium");
      try {
        const shown = await tapOpen(page);
        const from = await stopAt(shown, 2);
        const to = await stopAt(shown, 1);
        // A real finger, through Chromium's own touch input: down on the thumb, along, and up.
        const cdp = await page.context().newCDPSession(page);
        const touch = (
          type: "touchStart" | "touchMove" | "touchEnd",
          x: number,
          y: number,
        ) =>
          cdp.send("Input.dispatchTouchEvent", {
            type,
            touchPoints: type === "touchEnd" ? [] : [{ x, y }],
          });
        await touch("touchStart", from.x, from.y);
        for (let step = 1; step <= 8; step += 1)
          await touch(
            "touchMove",
            from.x + ((to.x - from.x) * step) / 8,
            from.y,
          );
        await touch("touchEnd", to.x, to.y);
        const small = {
          model: "gpt-6-luna",
          effort: "medium",
          connection: "openai",
        };
        expect(await settled(() => picked(page), small)).toEqual(small);
        await expectSettled(() => trigger(page).innerText()).toContain("Small");
      } finally {
        await page.close();
      }
    },
    60_000,
  );
});
