import { afterAll, describe, expect } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { FINISHES, finishNamed } from "@openbot/tokens/finishes";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { buttonVariants } from "@/components/ui/button";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { setDefaultTimeout, test } from "./renderer-crash";

// Each test starts a browser: 30 s, the least a browser test is given.
setDefaultTimeout(30_000);

/**
 * The new design is drawn only where the server offers it, and exactly (docs/design-system.md, "The
 * new design, and the one it replaces"). Read from what a real browser computes from the app's own
 * stylesheet, built by Tailwind as the app's build does:
 *
 * - with `data-redesign` on the page, the canvas is the design's white or near-black, every control
 *   has the 3px corner, the message box 28px, and Allow once is painted in the finish of the Bot it
 *   belongs to (Coral beside Gold on one page), light and dark;
 * - under a skin with it, the same: a skin is a variant of the new design, and every finish still
 *   paints its own Bot's controls (OpenDuet, OpenDots and OpenFuse, each of the 16 finishes);
 * - without it, with a skin or not, the corner and the fills are today's.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/redesign-paint.test.ts
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each page is saved as redesign-<engine>-<theme>-<mode>.png.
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
const THEMES = ["light", "dark"] as const;
type Theme = (typeof THEMES)[number];
/** `today` and `redesign` in the default skin; `<skin>` and `today-<skin>` under a skin, with and without the switch. */
type Mode = "today" | "redesign" | SkinId | `today-${SkinId}`;
const SKINS = ["openduet", "opendots", "openfuse"] as const;
type SkinId = (typeof SKINS)[number];

/** Where `@import "<package>[/<file>]"` lands, by the package's `style` export as Vite reads it. */
function packageStylesheet(id: string): string {
  const parts = id.split("/");
  const name = id.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
  const dir = [
    join(APP, "node_modules", name as string),
    join(APP, "..", "node_modules", name as string),
  ].find(existsSync);
  if (!dir) throw new Error(`no package ${name}`);
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const entry = pkg.exports?.[`.${id.slice((name as string).length)}`];
  const file =
    typeof entry === "string"
      ? entry
      : (entry?.style ?? entry?.default ?? pkg.main ?? "index.css");
  return join(dir, file);
}

/** The app's stylesheet, built by Tailwind for these classes. */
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

const PLAIN = buttonVariants();
const ALLOW = buttonVariants({ variant: "bot" });
const CHOICE = buttonVariants({ variant: "choice" });
const COMPOSER =
  "rounded-composer phone:rounded-composer-phone h-12 w-64 bg-composer-face";
const SIGNAL = "text-bot-signal";
const HEADING = "text-heading";
const HALF_STEP = "text-12.5";
// A target the design makes 44px under a finger or in a phone's window, and one only under a finger.
const TAP = "block min-h-8 tap:min-h-11";
const TOUCH = "block w-8 touch:w-11";

/**
 * The Bot's colour as text, as the design writes it, for the browser to work out itself: Coral's badge
 * with its lightness held at most 0.455 in light and at least 0.79 in dark.
 */
const designSignal = (theme: Theme) =>
  `oklch(from ${finishNamed("red")?.[theme].badge} ${theme === "light" ? "min(l, .455)" : "max(l, .79)"} c h)`;

/** Every finish's Allow once, for the check that each skin still paints every Bot's colour. */
const FINISH_NAMES = FINISHES.map((finish) => finish.name);

function page(theme: Theme, mode: Mode): string {
  const skin = mode.replace(/^today-/, "");
  const marks = [
    mode === "today" || mode.startsWith("today-") ? "" : "data-redesign",
    skin === "today" || skin === "redesign" ? "" : `data-skin="${skin}"`,
  ].join(" ");
  return `<!doctype html><html lang="en" class="${theme}" ${marks}><head><meta charset="utf-8"></head><body>
<button data-probe="plain" class="${PLAIN}">Save</button>
<div data-finish="red"><button data-probe="coral" class="${ALLOW}">Allow once</button> <button class="${CHOICE}">Yes, book it</button> <span data-probe="signal" class="${SIGNAL}">Review</span> <span data-probe="design-signal" style="color: ${designSignal(theme)}">Review</span></div>
<div data-finish="gold"><button data-probe="gold" class="${ALLOW}">Allow once</button></div>
<div data-probe="composer" class="${COMPOSER}"></div>
<h1 data-probe="heading" class="${HEADING}">Inbox</h1>
<p data-probe="half-step" class="${HALF_STEP}">Bot name</p>
<span data-probe="tap" class="${TAP}"></span><span data-probe="touch" class="${TOUCH}"></span>
${FINISH_NAMES.map((name) => `<div data-finish="${name}"><button data-finish-probe="${name}" class="${ALLOW}">Allow once</button></div>`).join("")}
</body></html>`;
}

const css = asked
  ? await stylesheet(
      [
        PLAIN,
        ALLOW,
        CHOICE,
        COMPOSER,
        SIGNAL,
        HEADING,
        HALF_STEP,
        TAP,
        TOUCH,
      ].flatMap((classes) => classes.split(/\s+/)),
    )
  : "";
const browsers: Browser[] = [];

afterAll(async () => {
  await Promise.all(browsers.map((browser) => browser.close()));
}, BROWSER_TEARDOWN_MS);

async function open(
  name: "chromium" | "webkit",
  theme: Theme,
  mode: Mode,
  touch = false,
): Promise<Page> {
  const playwright = await import("playwright-core");
  const browser =
    name === "chromium"
      ? // The CI job installs full Chromium without the headless shell.
        await playwright.chromium.launch({ channel: "chromium" })
      : await playwright.webkit.launch();
  browsers.push(browser);
  const tab = await browser.newPage({
    viewport: { width: 1200, height: 800 },
    hasTouch: touch,
  });
  await tab.route(`${ORIGIN}/**`, (route) =>
    route.fulfill({ contentType: "text/html", body: page(theme, mode) }),
  );
  await tab.goto(`${ORIGIN}/`, { waitUntil: "domcontentloaded" });
  await tab.addStyleTag({ content: css });
  await still(tab);
  if (shots)
    await tab.screenshot({
      path: join(shots, `redesign-${name}-${theme}-${mode}.png`),
    });
  return tab;
}

/** What the browser computes: colors as #rrggbb, read back through its own canvas. */
async function computed(tab: Page) {
  return tab.evaluate(() => {
    const hex = (color: string) => {
      const canvas = document.createElement("canvas");
      canvas.width = 1;
      canvas.height = 1;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("no 2d context");
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      const [r, g, b] = context.getImageData(0, 0, 1, 1).data;
      return `#${[r, g, b].map((n) => (n ?? 0).toString(16).padStart(2, "0")).join("")}`;
    };
    const probe = (name: string) => {
      const element = document.querySelector(`[data-probe="${name}"]`);
      if (!element) throw new Error(`no ${name}`);
      return getComputedStyle(element);
    };
    return {
      canvas: hex(getComputedStyle(document.body).backgroundColor),
      corner: probe("plain").borderTopLeftRadius,
      composer: probe("composer").borderTopLeftRadius,
      coral: hex(probe("coral").backgroundColor),
      gold: hex(probe("gold").backgroundColor),
      plainFill: hex(probe("plain").backgroundColor),
      signal: hex(probe("signal").color),
      designSignal: hex(probe("design-signal").color),
      finishes: Object.fromEntries(
        [...document.querySelectorAll("[data-finish-probe]")].map((element) => [
          element.getAttribute("data-finish-probe"),
          hex(getComputedStyle(element).backgroundColor),
        ]),
      ),
      heading: [
        probe("heading").fontSize,
        probe("heading").lineHeight,
        probe("heading").letterSpacing,
      ].join(" "),
      halfStep: probe("half-step").fontSize,
    };
  });
}

const lower = (color: string | undefined) => color?.toLowerCase();

describe.skipIf(!asked)("the new design, as the browser draws it", () => {
  for (const engine of engines) {
    for (const theme of THEMES) {
      // The default skin and each skin draw the new design alike: a skin is a variant of its frame.
      for (const mode of ["redesign", ...SKINS] as const) {
        test(`${engine}, ${theme}: under the switch${mode === "redesign" ? "" : `, in ${mode}`}`, async () => {
          const tab = await open(engine, theme, mode);
          const seen = await computed(tab);
          const { designSignal, finishes, ...rest } = seen;
          expect(rest).toEqual({
            canvas: theme === "light" ? "#ffffff" : "#171719",
            corner: "3px",
            composer: "28px",
            coral: lower(finishNamed("red")?.[theme].textFill) as string,
            gold: lower(finishNamed("gold")?.[theme].textFill) as string,
            plainFill: theme === "light" ? "#101116" : "#f2f2f4",
            // The Bot's colour as text is the design's own clamp of its badge, as this browser works it out.
            signal: designSignal,
            // A page's heading: 15px, line 1.5 (22.5px), tracked -0.028em (-0.42px); a half step.
            heading: "15px 22.5px -0.42px",
            halfStep: "12.5px",
          });
          // Every Bot's finish paints its own Allow once, in this skin too.
          expect(finishes).toEqual(
            Object.fromEntries(
              FINISHES.map((finish) => [
                finish.name,
                lower(finish[theme].textFill),
              ]),
            ),
          );
        });
      }

      // The phone layout: a narrow window, and a short wide one (a phone on its side).
      test(`${engine}, ${theme}: phone: holds in a narrow window and a short wide one, not a wide one`, async () => {
        const tab = await open(engine, theme, "redesign");
        const corners: Record<string, string> = {};
        for (const [name, size] of [
          ["wide", { width: 1200, height: 800 }],
          ["narrow", { width: 820, height: 800 }],
          ["short", { width: 950, height: 500 }],
          ["just wider", { width: 951, height: 500 }],
        ] as const) {
          await tab.setViewportSize(size);
          await still(tab);
          corners[name] = (await computed(tab)).composer;
        }
        expect(corners).toEqual({
          wide: "28px",
          narrow: "26px",
          short: "26px",
          "just wider": "28px",
        });
      });

      // tap: and touch: give a finger its 44px target, on a wide touch screen too. Chromium is
      // the engine whose touch emulation reports a coarse pointer.
      test.skipIf(engine !== "chromium")(
        `${engine}, ${theme}: tap: and touch: under a finger, tap: in a phone's window`,
        async () => {
          const sizes = async (tab: Page) =>
            tab.evaluate(() => {
              const box = (name: string) => {
                const element = document.querySelector(
                  `[data-probe="${name}"]`,
                );
                if (!element) throw new Error(`no ${name}`);
                return element.getBoundingClientRect();
              };
              return { tap: box("tap").height, touch: box("touch").width };
            });
          const mouse = await open(engine, theme, "redesign");
          const wideMouse = await sizes(mouse);
          await mouse.setViewportSize({ width: 820, height: 800 });
          await still(mouse);
          const phoneMouse = await sizes(mouse);
          const finger = await open(engine, theme, "redesign", true);
          const wideFinger = await sizes(finger);
          expect({ wideMouse, phoneMouse, wideFinger }).toEqual({
            wideMouse: { tap: 32, touch: 32 },
            phoneMouse: { tap: 44, touch: 32 },
            wideFinger: { tap: 44, touch: 44 },
          });
        },
      );

      for (const mode of [
        "today",
        ...SKINS.map((skin) => `today-${skin}` as const),
      ] as const) {
        test(`${engine}, ${theme}: without the switch${mode === "today" ? "" : `, in ${mode.slice(6)}`}, today's look`, async () => {
          const tab = await open(engine, theme, mode);
          const seen = await computed(tab);
          // Today's corner is --radius (12px) times 0.8, and Allow once falls back to the main
          // action's fill, whatever the finish.
          expect(seen.corner).toBe("9.6px");
          expect(seen.coral).toBe(seen.plainFill);
          expect(seen.gold).toBe(seen.plainFill);
          if (mode === "today")
            expect(seen.canvas).not.toBe(
              theme === "light" ? "#ffffff" : "#171719",
            );
        });
      }
    }
  }
});
