import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { expectSettled } from "../../tests/support/settled-read";
import { atTestEnd } from "../../tests/support/wait-until";
import { browserBuild } from "./browser-bundle";
import { launchBrowserEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import geometry from "./fixtures/inbox-geometry.json";
import {
  type Asked,
  FINDING_ENTRY,
  FINDING_ID,
  HELD_TASK,
  inboxReadsUnanswered,
  NOON,
  OFFLINE_APP,
  OFFLINE_TASK,
  QUESTION_ASKED,
  QUESTION_CHOICES,
  QUESTION_ENTRY,
  RESULT_ENTRY,
  RETRYING_TASK,
  type Scene,
  WORK_TASK,
  type World,
  writesIn,
} from "./inbox-scene";
import { still } from "./page-still";
import { drawnBox, styler } from "./page-style";
import { test } from "./renderer-crash";

const restyle = styler({ settle: "still" });

/**
 * THE INBOX, AS THE NEW DESIGN MEASURES IT, AND OPENING IT STARTS NOTHING.
 *
 * The whole app on its real route tree (inbox-app.fixture.tsx), with the server offering the new
 * design (`redesign` on getDeployment, the `data-redesign` mark on <html>), against a stand-in for
 * the API that answers the design's own scene (inbox-scene.ts): a Bot's finding Now, six things for
 * Today, among them a task ready for review.
 *
 * - Each of the Inbox's own elements measures as the design does (app/tests/fixtures/
 *   inbox-geometry.json, the design's measured scenes `inbox`, `result` and `finding`), at a laptop's
 *   1440x900 and a phone's 390x844, light and dark: its box (within 1px, from the page region's own
 *   top-left, so the rail beside it, another part's, moves nothing here), its type (size, weight,
 *   line), its fill and ink (as sRGB numbers, whatever syntax the engine writes them in), its corner,
 *   padding and gap.
 * - Opening Inbox, every tab, a finding's page, a row by its address, a review opened and Back sends
 *   the server nothing but reads: never a Chief of Staff's first look, a check, Work on it, a
 *   routine or a goal, each of which starts a run the person pays for. The world is one where the old
 *   Chief of Staff page would start one (it has never looked).
 * - Work on it, with no card on file and the free trial used up, stops at the card check and sends
 *   nothing; with a card on file it sends one Work on it and opens the conversation it names.
 * - On a phone, each tab's first screen (Home, the Inbox, Settings, the Subthreads and Bots lists)
 *   ends where the 76px tab bar at its foot begins, and nothing of it scrolls on under the bar; a page
 *   opened from one (a finding, a page of Settings) has no tab bar and the whole screen.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/inbox-layout-browser.test.tsx
 *
 * Chromium by default; OPENBOT_APP_ENGINES=webkit draws it in Safari's engine. With
 * OPENBOT_APP_SHOTS=<dir> each scene is saved as <scene>-<desktop|phone>-<light|dark>.png (a WebKit
 * run adds -webkit), with what didn't match beside it as <scene>-<view>.json.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const selection = process.env.OPENBOT_APP_ENGINES;

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";

type View = "desktop" | "phone";
type Theme = "light" | "dark";
const WINDOWS: Record<View, { width: number; height: number }> = {
  desktop: { width: 1440, height: 900 },
  phone: { width: 390, height: 844 },
};

/** The page region: the design's `#work`. Every box is measured from its top-left. */
const REGION = "[data-inbox-page]";

/** The design's selector, and the page's own element it stands for, in each scene. */
function ours(handoff: string, scene: Scene | "finding"): string {
  const row = `${REGION} article.inbox-row`;
  switch (handoff) {
    case "#work":
      return REGION;
    case "#workTitle":
      return `${REGION} h1#inbox-title`;
    case "#work .wHead":
      return `${REGION} .inbox-heading`;
    case "#work .pTask":
      return row;
    case "#work .wRow":
      return scene === "finding"
        ? `${REGION} .inbox-finding .inbox-finding-source`
        : `${row} .inbox-row-main`;
    case "#work .reviewToggle":
      return `${row} .inbox-review-toggle`;
    case "#work .pTaskAnswer":
      return `${REGION} .inbox-answer`;
    default:
      throw new Error(`no element of ours for ${handoff}`);
  }
}

type Measured = {
  x: number;
  y: number;
  w: number;
  h: number;
  size: string;
  weight: string;
  line: string;
  fill: string;
  ink: string;
  radius: string;
  pad: string;
  gap: string;
};
type Scenes = Record<string, Record<string, Record<string, Measured>>>;
const SCENES = (geometry as unknown as { scenes: Scenes }).scenes;

let script: string;
const browsers: [string, Browser][] = [];

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "inbox-app.fixture.tsx")],
    target: "browser",
    external: ["maplibre-gl"],
    // `@/lib/marks` is Vite's `import.meta.glob`, so no brand marks, as in the other browser tests.
    plugins: [
      {
        name: "no-marks",
        setup(build) {
          build.onResolve({ filter: /^@\/lib\/marks$/ }, () => ({
            path: "marks",
            namespace: "no-marks",
          }));
          build.onLoad({ filter: /.*/, namespace: "no-marks" }, () => ({
            contents: "export const markFor = () => null;",
            loader: "js",
          }));
        },
      },
    ],
    define: {
      "process.env.NODE_ENV": JSON.stringify("production"),
      "import.meta.env.DEV": "false",
      "import.meta.env.PROD": "true",
      "import.meta.env.MODE": JSON.stringify("production"),
    },
  });
  if (!built.success) throw new AggregateError(built.logs, "bundle failed");
  const entry = built.outputs.find((output) => output.kind === "entry-point");
  if (!entry) throw new Error("bundle has no entry point");
  return entry.text();
}

function packageDir(name: string): string {
  const dir = [
    join(APP, "node_modules", name),
    join(APP, "..", "node_modules", name),
  ].find(existsSync);
  if (!dir) throw new Error(`no package ${name}`);
  return dir;
}

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  await launchBrowserEngines(
    await import("playwright-core"),
    selection,
    browsers,
  );
}, 180_000);

afterAll(async () => {
  for (const [, browser] of browsers) await browser.close();
}, BROWSER_TEARDOWN_MS);

/** Every request the page made, across its loads (each load starts its own list). */
type Opened = { page: Page; asked: () => Promise<Asked[]> };

async function open(
  engine: string,
  path: string,
  {
    view,
    theme,
    world,
    ready = REGION,
  }: { view: View; theme: Theme; world: World; ready?: string },
): Promise<Opened> {
  const browser = browsers.find(([name]) => name === engine)?.[1];
  if (!browser) throw new Error(`no ${engine}`);
  const phone = view === "phone";
  const page = await browser.newPage({
    viewport: WINDOWS[view],
    colorScheme: theme,
    reducedMotion: "reduce",
    timezoneId: "UTC",
    ...(phone ? { hasTouch: true, isMobile: engine === "chromium" } : {}),
  });
  atTestEnd(() => page.close());
  page.on("pageerror", (error) => console.error(error));
  // The scene's day, stated: rows say times of day.
  await page.clock.setFixedTime(new Date(NOON));
  await page.addInitScript((given) => {
    (window as unknown as { inboxWorld: unknown }).inboxWorld = given;
  }, world);
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, (route) => {
    const at = new URL(route.request().url()).pathname;
    if (at === "/app.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, at.split("/").pop() ?? "");
    // The injected stylesheet's ./files/ resolves under the current page, including
    // /inbox/findings/. Measure headings in the shipped typeface at every depth.
    if (/\/files\/inter-[\w-]+\.woff2$/.test(at) && existsSync(font))
      return route.fulfill({ path: font });
    if (at.includes(".")) return route.fulfill({ status: 404, body: "" });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>`,
    });
  });
  const seen: Asked[] = [];
  const take = async () => {
    if (page.isClosed()) return;
    seen.push(
      ...(await page.evaluate(() =>
        (window as unknown as { inboxAsked?: Asked[] }).inboxAsked
          ? (window as unknown as { inboxAsked: Asked[] }).inboxAsked.splice(0)
          : [],
      )),
    );
  };
  await page.goto(`${ORIGIN}${path}`);
  await page.locator(ready).first().waitFor();
  await restyle(page);
  return {
    page,
    asked: async () => {
      await take();
      return [...seen];
    },
  };
}

/** Each owned element's measures, from the page region's own top-left, as the design gives them. */
async function measure(page: Page, selectors: Record<string, string>) {
  return page.evaluate(
    ({ selectors, region }) => {
      const base = document.querySelector(region)?.getBoundingClientRect();
      const out: Record<string, Record<string, unknown> | null> = {};
      for (const [key, selector] of Object.entries(selectors)) {
        const element = document.querySelector(selector);
        if (!element || !base) {
          out[key] = null;
          continue;
        }
        const rect = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        // The design's #work holds the phone's tab bar at its foot (the prototype puts `.phoneRoutes`
        // inside #work, in the flow, under the list); ours docks it under the page, beside it, the
        // page ending where the bar begins. So on a screen with the tab bar, the design's #work is the
        // page and its bar together. Where the page itself ends is held by the test of every phone
        // page under the tab bar, below.
        const dock = document
          .querySelector("[data-phone-tabs-dock]")
          ?.getBoundingClientRect();
        const bottom =
          key === "#work" && dock
            ? Math.max(rect.bottom, dock.bottom)
            : rect.bottom;
        out[key] = {
          x: rect.left - base.left,
          y: rect.top - base.top,
          w: rect.width,
          h: bottom - rect.top,
          size: style.fontSize,
          weight: style.fontWeight,
          line: style.lineHeight,
          fill: style.backgroundColor,
          ink: style.color,
          radius: style.borderTopLeftRadius,
          pad: [
            style.paddingTop,
            style.paddingRight,
            style.paddingBottom,
            style.paddingLeft,
          ].join(" "),
          gap:
            style.rowGap === style.columnGap
              ? style.rowGap
              : `${style.rowGap} ${style.columnGap}`,
        };
      }
      return out;
    },
    { selectors, region: REGION },
  );
}

/**
 * The phone's tab bar under the page, if it shows (its box, rounded), where the page's own room ends
 * (the frame's page column, less the room it keeps for the bar), and anything of the page that
 * scrolls on below that.
 */
const placed = (page: Page) =>
  page.evaluate(() => {
    const round = (value: number) => Math.round(value);
    const dock = document
      .querySelector("[data-phone-tabs-dock]")
      ?.getBoundingClientRect();
    const main = document.querySelector<HTMLElement>(".shell-main");
    if (!main) return { bar: null, end: null, under: ["no page"] };
    const box = main.getBoundingClientRect();
    const end =
      box.bottom - Number.parseFloat(getComputedStyle(main).paddingBottom);
    const under = [...main.querySelectorAll<HTMLElement>("*")]
      .filter(
        (one) =>
          /auto|scroll/.test(getComputedStyle(one).overflowY) &&
          one.getBoundingClientRect().bottom > end + 0.5,
      )
      .map((one) => one.className || one.tagName);
    return {
      bar: dock
        ? { y: round(dock.top), h: round(dock.height), w: round(dock.width) }
        : null,
      end: round(end),
      under,
    };
  });

/** A phone list's own tab bar (its box, rounded) and where the list above it ends. */
const listPlaced = (page: Page) =>
  page.evaluate(() => {
    const round = (value: number) => Math.round(value);
    const bar = document
      .querySelector(".side-panel-phone-footer [data-phone-tabs]")
      ?.getBoundingClientRect();
    const list = document
      .querySelector(".side-panel[data-full-screen] .side-panel-body")
      ?.getBoundingClientRect();
    return {
      bar: bar
        ? { y: round(bar.top), h: round(bar.height), w: round(bar.width) }
        : null,
      end: list ? round(list.bottom) : null,
    };
  });

/** A CSS colour as sRGB numbers, 0-255 and alpha 0-1, whatever syntax the engine wrote it in. */
export function srgb(colour: string): [number, number, number, number] | null {
  const text = colour.trim().toLowerCase();
  if (text === "transparent") return [0, 0, 0, 0];
  const numbers = (inside: string) =>
    inside
      .replace(/[,/]/g, " ")
      .split(/\s+/)
      .filter(Boolean)
      .map((part) =>
        part.endsWith("%") ? Number.parseFloat(part) / 100 : Number(part),
      );
  const alphaOf = (inside: string) => {
    const slash = inside.split("/")[1];
    if (slash === undefined) return 1;
    const value = slash.trim();
    return value.endsWith("%") ? Number.parseFloat(value) / 100 : Number(value);
  };
  const encode = (linear: number) => {
    const clamped = Math.min(1, Math.max(0, linear));
    return (
      255 *
      (clamped <= 0.0031308
        ? 12.92 * clamped
        : 1.055 * clamped ** (1 / 2.4) - 0.055)
    );
  };
  const fromOklab = (l: number, a: number, b: number, alpha: number) => {
    const l1 = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
    const m1 = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
    const s1 = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
    return [
      encode(4.0767416621 * l1 - 3.3077115913 * m1 + 0.2309699292 * s1),
      encode(-1.2684380046 * l1 + 2.6097574011 * m1 - 0.3413193965 * s1),
      encode(-0.0041960863 * l1 - 0.7034186147 * m1 + 1.707614701 * s1),
      alpha,
    ] as [number, number, number, number];
  };
  const call = /^([a-z-]+)\((.*)\)$/.exec(text);
  if (!call) return null;
  const [, fn, inside = ""] = call;
  if (fn === "rgb" || fn === "rgba") {
    const commas = inside.includes(",");
    const values = numbers(inside);
    const [r = 0, g = 0, b = 0] = values;
    const alpha = commas ? (values[3] ?? 1) : alphaOf(inside);
    return [r, g, b, alpha];
  }
  if (fn === "color") {
    const [space, ...rest] = inside.split(/\s+/);
    if (space !== "srgb") return null;
    const values = numbers(rest.join(" ").split("/")[0] ?? "");
    const [r = 0, g = 0, b = 0] = values;
    return [r * 255, g * 255, b * 255, alphaOf(inside)];
  }
  if (fn === "oklab") {
    const [l = 0, a = 0, b = 0] = numbers(inside.split("/")[0] ?? "");
    return fromOklab(l, a, b, alphaOf(inside));
  }
  if (fn === "oklch") {
    const [l = 0, c = 0, h = 0] = numbers(inside.split("/")[0] ?? "");
    const radians = (h * Math.PI) / 180;
    return fromOklab(
      l,
      c * Math.cos(radians),
      c * Math.sin(radians),
      alphaOf(inside),
    );
  }
  return null;
}

/** The same colour: both see-through, or each channel within 1 of 255 and alpha within 1/255. */
function sameColour(expected: string, got: string): boolean {
  const one = srgb(expected);
  const other = srgb(got);
  if (!one || !other) return false;
  if (one[3] === 0 && other[3] === 0) return true;
  return (
    one
      .slice(0, 3)
      .every((value, at) => Math.abs(value - (other[at] ?? 0)) <= 1) &&
    Math.abs(one[3] - other[3]) <= 1 / 255
  );
}

const px = (value: string) =>
  value.endsWith("px") ? Number.parseFloat(value) : Number.NaN;

/** Four sides from a CSS padding shorthand. */
function sides(value: string): string[] {
  const [top, right = top, bottom = top, left = right] = value.split(/\s+/);
  return [top, right, bottom, left].map((side) =>
    side === "0" ? "0px" : (side ?? ""),
  );
}

/** Row gap and column gap from a `gap` value. */
function gaps(value: string): string[] {
  const [row, column = row] = value.split(/\s+/);
  return [row ?? "", column ?? ""];
}

/** What doesn't match, field by field, for one scene in one window and theme. */
function differences(
  scene: string,
  key: string,
  handoff: Record<string, Measured>,
  got: Record<string, Record<string, unknown> | null>,
): string[] {
  const work = handoff["#work"];
  if (!work) throw new Error(`${scene} ${key}: the design has no #work`);
  // The page centres its column in the region, and the region's width is the frame's: the rail
  // beside it is another part's. So across the region x is read from its middle, and a region of
  // another width (said below, as its own line) moves nothing of the page's.
  const region = Number(got["#work"]?.w ?? work.w);
  const out: string[] = [];
  const round = (value: number) => Math.round(value * 10) / 10;
  for (const [selector, want] of Object.entries(handoff)) {
    const have = got[selector];
    const at = `${scene} ${key} ${selector}`;
    if (!have) {
      out.push(`${at}: missing`);
      continue;
    }
    const inside = selector !== "#work";
    const box = {
      x: want.x - work.x - (inside ? work.w / 2 : 0),
      y: want.y - work.y,
      w: want.w,
      h: want.h,
    };
    const measured = {
      x: Number(have.x) - (inside ? region / 2 : 0),
      y: Number(have.y),
      w: Number(have.w),
      h: Number(have.h),
    };
    for (const field of ["x", "y", "w", "h"] as const)
      if (Math.abs(box[field] - measured[field]) > 1)
        out.push(
          `${at} ${field}${field === "x" && inside ? " (from the region's middle)" : ""}: expected ${round(box[field])}, got ${round(measured[field])}`,
        );
    for (const field of ["size", "line"] as const)
      if (!(Math.abs(px(want[field]) - px(String(have[field]))) <= 0.01))
        out.push(`${at} ${field}: expected ${want[field]}, got ${have[field]}`);
    if (Number(want.weight) !== Number(have.weight))
      out.push(`${at} weight: expected ${want.weight}, got ${have.weight}`);
    for (const field of ["fill", "ink"] as const)
      if (!sameColour(want[field], String(have[field])))
        out.push(`${at} ${field}: expected ${want[field]}, got ${have[field]}`);
    if (want.radius !== have.radius)
      out.push(`${at} radius: expected ${want.radius}, got ${have.radius}`);
    if (sides(want.pad).join(" ") !== sides(String(have.pad)).join(" "))
      out.push(`${at} pad: expected ${want.pad}, got ${have.pad}`);
    if (gaps(want.gap).join(" ") !== gaps(String(have.gap)).join(" "))
      out.push(`${at} gap: expected ${want.gap}, got ${have.gap}`);
  }
  return out;
}

function save(name: string, value: unknown) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  writeFileSync(join(shots, name), `${JSON.stringify(value, null, 1)}\n`);
}

async function shoot(page: Page, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

const WORLD: World = { scene: "inbox", usedUp: false, redesign: true };

/** The For review tab, drawn with its rows. */
async function refreshInbox(
  page: Page,
  additionalTasks: number,
  answered: string[],
) {
  await page.evaluate(
    (next) =>
      (
        window as unknown as {
          refreshInbox: (next: Partial<World>) => Promise<void>;
        }
      ).refreshInbox(next),
    { additionalTasks, answered },
  );
  await still(page);
}

const rowsDrawn = (page: Page) =>
  page.locator(`${REGION} article.inbox-row`).first().waitFor();

describe.skipIf(!asked)("the Inbox", () => {
  for (const [engine] of selection?.includes("webkit")
    ? [["webkit"]]
    : [["chromium"]]) {
    const suffix = engine === "webkit" ? "-webkit" : "";

    test(`a long Inbox history reaches the oldest day with each load on a phone, in ${engine}`, async () => {
      const { page } = await open(engine, "/inbox?tab=done&history=done", {
        view: "phone",
        theme: "light",
        world: { ...WORLD, longHistory: true },
      });
      const history = page.locator('[data-history="done"]');
      const more = history.locator(".inbox-history-more");
      await more.click();
      await more.click();
      await more.waitFor({ state: "detached" });
      const last = history.locator('[data-entry-key="task:complete_199"]');
      await last.waitFor();
      await restyle(page);
      await page.locator(`${REGION} .inbox-body`).evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });
      await last.scrollIntoViewIfNeeded();
      await still(page);
      await shoot(page, `inbox-history-last${suffix}`);
      save(
        `inbox-history-last${suffix}.json`,
        await history.evaluate((el) => ({
          rows: el.querySelectorAll("article").length,
          items: el.querySelectorAll("*").length,
        })),
      );
      await expectSettled(() =>
        last.evaluate((el) => el.getBoundingClientRect().bottom <= innerHeight),
      ).toBe(true);
      await expectSettled(() =>
        history.locator("article.inbox-row").count(),
      ).toBeLessThan(48);
      await expectSettled(() =>
        history.getByRole("heading", { level: 3 }).count(),
      ).toBeGreaterThan(0);
    }, 120_000);

    test(`focus on a closed review survives a live change from 40 to 41 rows in ${engine}`, async () => {
      const { page } = await open(engine, "/inbox", {
        view: "phone",
        theme: "dark",
        world: { ...WORLD, additionalTasks: 34, answered: [FINDING_ENTRY] },
      });
      const toggle = page.locator(
        '[data-entry-key="task:targets"] .inbox-review-toggle',
      );
      await toggle.focus();
      await refreshInbox(page, 35, [FINDING_ENTRY]);
      await expectSettled(() =>
        toggle.evaluate((el) => el.closest("li")?.getAttribute("aria-setsize")),
      ).toBe("41");
      await expectSettled(() =>
        toggle.evaluate((el) => el === document.activeElement),
      ).toBe(true);
      await refreshInbox(page, 60, [FINDING_ENTRY]);
      await expectSettled(() =>
        toggle.evaluate((el) => el.closest("li")?.getAttribute("aria-setsize")),
      ).toBe("66");
      await expectSettled(() =>
        toggle.evaluate((el) => el === document.activeElement),
      ).toBe(true);
    }, 120_000);

    test(`an unfinished Inbox answer survives the first Now item and a live change from 40 to 41 rows and back in ${engine}`, async () => {
      const { page } = await open(engine, "/inbox", {
        view: "phone",
        theme: "dark",
        world: { ...WORLD, additionalTasks: 34, answered: [FINDING_ENTRY] },
      });
      const row = page.locator(`[data-entry-key="${QUESTION_ENTRY}"]`);
      await row.locator(".inbox-review-toggle").click();
      const reply = row.getByRole("textbox", { name: /^Reply to / });
      await reply.fill("Ask Taylor.");
      await page.keyboard.press("ArrowLeft");
      const refresh = async (additionalTasks: number, answered: string[]) => {
        await refreshInbox(page, additionalTasks, answered);
        await expectSettled(() =>
          reply.evaluate((el: HTMLTextAreaElement) => ({
            focus: el === document.activeElement,
            value: el.value,
            cursor: el.selectionStart,
          })),
        ).toEqual({ focus: true, value: "Ask Taylor.", cursor: 10 });
      };
      await refresh(34, []);
      await page.locator("#inbox-now-title").waitFor();
      await refresh(35, []);
      await expectSettled(() =>
        row.evaluate((el) => el.closest("li")?.getAttribute("aria-setsize")),
      ).toBe("41");
      await refresh(34, []);
      await refresh(34, [FINDING_ENTRY]);
      await page.locator("#inbox-now-title").waitFor({ state: "detached" });
      await page.keyboard.type(" today");
      await expectSettled(() => reply.inputValue()).toBe("Ask Taylor today.");
    }, 120_000);

    for (const view of ["desktop", "phone"] as const) {
      test(`a long Inbox opens the linked task on page four and keeps focus when scrolled, ${view}, in ${engine}`, async () => {
        const { page } = await open(engine, "/inbox?entry=task:targets", {
          view,
          theme: "dark",
          world: { ...WORLD, additionalTasks: 300 },
        });
        const linked = page.locator(
          '[data-entry-key="task:targets"] .inbox-review-toggle',
        );
        await linked.waitFor();
        await restyle(page);
        const entries = page.locator(`${REGION} article.inbox-row`);
        const inView = () =>
          linked.evaluate((el) => {
            const top =
              el
                .closest(".inbox-body")
                ?.querySelector(".inbox-tabs")
                ?.getBoundingClientRect().bottom ?? 0;
            const rect = el.getBoundingClientRect();
            return rect.top >= top && rect.bottom <= innerHeight;
          });
        const counts = () =>
          page.evaluate(() => ({
            mounted: document.querySelectorAll(".inbox-row").length,
            elements: document.querySelectorAll("*").length,
          }));
        await expectSettled(() => linked.getAttribute("aria-expanded")).toBe(
          "true",
        );
        await still(page);
        await shoot(page, `inbox-long-end-${view}${suffix}`);
        save(`inbox-long-end-${view}${suffix}.json`, await counts());
        await expectSettled(inView).toBe(true);
        await expectSettled(() => entries.count()).toBeLessThan(48);
        await linked.click();
        await expectSettled(() => linked.getAttribute("aria-expanded")).toBe(
          "false",
        );
        await linked.focus();
        const body = page.locator(`${REGION} .inbox-body`);
        await body.evaluate((el) => {
          el.scrollTop = 0;
        });
        await page.locator('[data-entry-key="task:draft_0"]').waitFor();
        await expectSettled(inView).toBe(false);
        await expectSettled(() =>
          linked.evaluate((el) => el === document.activeElement),
        ).toBe(true);
        // Option-Tab includes buttons with WebKit's default keyboard settings.
        await page.keyboard.press(
          engine === "webkit" ? "Alt+Shift+Tab" : "Shift+Tab",
        );
        await expectSettled(() =>
          page.evaluate(
            () => document.activeElement?.closest("article")?.dataset.entryKey,
          ),
        ).toBe("task:targets");
        // WebKit scrolls the newly focused link into view on the following frame.
        // Let the keyboard move finish before scrolling away from that row again.
        await expectSettled(inView).toBe(true);
        await still(page);
        await body.evaluate((el) => {
          el.scrollTop = el.scrollHeight / 2;
        });
        await expectSettled(() =>
          page.locator(`${REGION} [data-entry-key="task:draft_150"]`).count(),
        ).toBe(1);
        await still(page);
        await shoot(page, `inbox-long-middle-${view}${suffix}`);
        save(`inbox-long-middle-${view}${suffix}.json`, await counts());
        await expectSettled(() => entries.count()).toBeLessThan(48);
      }, 120_000);
    }
    for (const view of ["desktop", "phone"] as const)
      for (const theme of ["light", "dark"] as const) {
        const key = `${view}-${theme}`;

        // Every row has a mark where the design draws its Bot's orb (seen in real use:
        // the checks' rows had a blank, then no slot at all, their titles out of line).
        test(`a finding from Checks across Bots leads with their mark at the orb's place, its title in line with a Bot's row, ${key}, in ${engine}`, async () => {
          const { page } = await open(engine, "/inbox", {
            view,
            theme,
            world: { ...WORLD, acrossBots: true },
          });
          await rowsDrawn(page);
          const row = page.locator(`[data-entry-key="${FINDING_ENTRY}"]`);
          const finding = row.locator(".inbox-row-words");
          await finding.getByText(/Checks across Bots/).waitFor();
          await restyle(page);
          await shoot(page, `inbox-checks-${key}${suffix}`);
          const botRow = page
            .locator(`${REGION} article.inbox-row`)
            .filter({ has: page.locator('[data-lead="orb"]') })
            .first();
          const mark = await drawnBox(
            row.locator('[data-lead="checks"] [data-slot="item-media"]'),
          );
          const orb = await drawnBox(botRow.locator('[data-lead="orb"]'));
          const words = await drawnBox(finding);
          const botWords = await drawnBox(botRow.locator(".inbox-row-words"));
          // The mark fills the orb's slot, at its size and place.
          expect(mark.x).toBeCloseTo(orb.x, 0);
          expect(mark.width).toBeCloseTo(orb.width, 0);
          expect(mark.height).toBeCloseTo(orb.height, 0);
          // Both titles start in one column.
          expect(words.x).toBeCloseTo(botWords.x, 0);
        }, 120_000);

        test(`the list measures as the design does, ${key}, in ${engine}`, async () => {
          const { page } = await open(engine, "/inbox", {
            view,
            theme,
            world: WORLD,
          });
          await rowsDrawn(page);
          await restyle(page);
          // The finding is first, Now, on the For review tab.
          await expectSettled(() =>
            page
              .locator(`${REGION} article.inbox-row`)
              .first()
              .getAttribute("data-entry-key"),
          ).toBe(FINDING_ENTRY);
          const handoff = SCENES.inbox?.[key] ?? {};
          const got = await measure(
            page,
            Object.fromEntries(
              Object.keys(handoff).map((one) => [one, ours(one, "inbox")]),
            ),
          );
          await shoot(page, `inbox-${key}${suffix}`);
          const wrong = differences("inbox", key, handoff, got);
          save(`inbox-${key}${suffix}.json`, { measured: got, wrong });
          expect(wrong).toEqual([]);
        }, 120_000);

        test(`a review opened measures as the design does, ${key}, in ${engine}`, async () => {
          const { page } = await open(engine, "/inbox", {
            view,
            theme,
            world: { ...WORLD, scene: "result" },
          });
          await rowsDrawn(page);
          const row = page.locator(
            `${REGION} article.inbox-row[data-entry-key="${RESULT_ENTRY}"]`,
          );
          const toggle = row.locator(".inbox-review-toggle");
          await expectSettled(() => toggle.getAttribute("aria-expanded")).toBe(
            "false",
          );
          await toggle.click();
          await expectSettled(() => toggle.getAttribute("aria-expanded")).toBe(
            "true",
          );
          const answer = row.locator(".inbox-answer");
          await answer.waitFor();
          // The result, and what to do with it: mark it done, or keep it open.
          await answer.getByRole("button", { name: "Mark done" }).waitFor();
          await answer.getByRole("button", { name: "Keep open" }).waitFor();
          await restyle(page);
          const handoff = SCENES.result?.[key] ?? {};
          const got = await measure(
            page,
            Object.fromEntries(
              Object.keys(handoff).map((one) => [one, ours(one, "result")]),
            ),
          );
          await shoot(page, `result-${key}${suffix}`);
          const wrong = differences("result", key, handoff, got);
          save(`result-${key}${suffix}.json`, { measured: got, wrong });
          expect(wrong).toEqual([]);
        }, 120_000);

        test(`a question opens in place, said once, with its chips and a reply box inside the page, and Inbox shows its count, ${key}, in ${engine}`, async () => {
          const { page } = await open(engine, "/inbox", {
            view,
            theme,
            world: WORLD,
          });
          await rowsDrawn(page);
          // The count the server gives, on the rail's Inbox or on the phone's Inbox tab.
          const badge =
            view === "desktop"
              ? page.locator("nav.bot-rail a#railInbox b")
              : page.locator("[data-phone-tab-badge]");
          await expectSettled(() => badge.first().textContent()).toBe("7");
          const row = page.locator(
            `${REGION} article.inbox-row[data-entry-key="${QUESTION_ENTRY}"]`,
          );
          await row.scrollIntoViewIfNeeded();
          const toggle = row.locator(".inbox-review-toggle");
          await toggle.click();
          await expectSettled(() => toggle.getAttribute("aria-expanded")).toBe(
            "true",
          );
          const chips = row.getByRole("group", { name: "Suggested replies" });
          await chips.waitFor();
          const reply = row.getByRole("textbox", { name: /^Reply to / });
          await reply.waitFor();
          await restyle(page);
          await row.scrollIntoViewIfNeeded();
          await shoot(page, `question-${key}${suffix}`);
          // Said once, and its answers as chips in the server's order.
          await expectSettled(
            async () =>
              ((await row.textContent()) ?? "").split(QUESTION_ASKED).length -
              1,
          ).toBe(1);
          await expectSettled(() =>
            chips.getByRole("button").allTextContents(),
          ).toEqual(QUESTION_CHOICES);
          // The badge is drawn, on the icon's corner, not hidden or clipped.
          const mark = await drawnBox(badge.first());
          expect(mark).not.toBeNull();
          expect((mark?.width ?? 0) > 0 && (mark?.height ?? 0) > 0).toBe(true);
          // Every chip, the reply box and Send sit inside the window, on a phone too.
          const frame = WINDOWS[view];
          for (const one of [
            ...(await chips.getByRole("button").all()),
            reply,
            row.getByRole("button", { name: "Send reply" }),
          ]) {
            const box = await drawnBox(one);
            expect(box).not.toBeNull();
            expect((box?.x ?? -1) >= 0).toBe(true);
            expect((box?.x ?? 0) + (box?.width ?? 0) <= frame.width + 0.5).toBe(
              true,
            );
          }
        }, 120_000);

        test(`a finding's page measures as the design does, ${key}, in ${engine}`, async () => {
          const { page } = await open(engine, `/inbox/findings/${FINDING_ID}`, {
            view,
            theme,
            world: WORLD,
          });
          await page.locator(`${REGION} .inbox-finding`).waitFor();
          await page.locator(`${REGION} .inbox-finding-source`).waitFor();
          await restyle(page);
          expect(
            await page.evaluate(() =>
              [...document.fonts].some(
                (face) =>
                  face.family.includes("Inter Variable") &&
                  face.status === "loaded",
              ),
            ),
          ).toBe(true);
          const handoff = SCENES.finding?.[key] ?? {};
          const got = await measure(
            page,
            Object.fromEntries(
              Object.keys(handoff).map((one) => [one, ours(one, "finding")]),
            ),
          );
          await shoot(page, `finding-${key}${suffix}`);
          const wrong = differences("finding", key, handoff, got);
          save(`finding-${key}${suffix}.json`, { measured: got, wrong });
          expect(wrong).toEqual([]);
        }, 120_000);

        test(`a finding's source opens what the Bot read there, inside the window, ${key}, in ${engine}`, async () => {
          const { page } = await open(engine, `/inbox/findings/${FINDING_ID}`, {
            view,
            theme,
            world: { ...WORLD, served: true },
          });
          const source = page.locator(
            `${REGION} button.inbox-finding-source-preview`,
          );
          await source.waitFor();
          await expectSettled(() => source.getAttribute("aria-haspopup")).toBe(
            "dialog",
          );
          await source.click();
          const preview = page.getByRole("dialog", {
            name: "Google Drive preview",
          });
          await preview.waitFor();
          await preview
            .getByRole("link", { name: /Open in Google Drive/ })
            .waitFor();
          await restyle(page);
          // The whole preview is inside the window, on a phone too.
          const box = await drawnBox(preview);
          const frame = WINDOWS[view];
          await shoot(page, `finding-preview-${key}${suffix}`);
          expect(box).not.toBeNull();
          expect((box?.x ?? -1) >= 0).toBe(true);
          expect((box?.x ?? 0) + (box?.width ?? 0) <= frame.width + 0.5).toBe(
            true,
          );
        }, 120_000);

        test(`a task stopped on a signed-out app opens with Reconnect, and one trying again says when, ${key}, in ${engine}`, async () => {
          const { page } = await open(engine, "/inbox", {
            view,
            theme,
            world: { ...WORLD, served: true },
          });
          await rowsDrawn(page);
          const row = page.locator(
            `${REGION} article.inbox-row[data-entry-key="${OFFLINE_TASK}"]`,
          );
          await row.scrollIntoViewIfNeeded();
          const toggle = row.locator(".inbox-review-toggle");
          await toggle.click();
          await expectSettled(() => toggle.getAttribute("aria-expanded")).toBe(
            "true",
          );
          await row
            .getByRole("button", { name: `Reconnect ${OFFLINE_APP.name}` })
            .waitFor();
          await restyle(page);
          await row.scrollIntoViewIfNeeded();
          await shoot(page, `reconnect-${key}${suffix}`);
          // In progress: the task waiting out a passing failure says when it tries again.
          await page
            .getByRole("group", { name: "Inbox status" })
            .getByRole("button")
            .nth(1)
            .click();
          const retrying = page.locator(
            `${REGION} article.inbox-row[data-entry-key="${RETRYING_TASK}"]`,
          );
          await retrying.waitFor();
          await expectSettled(async () =>
            /Trying again at/.test((await retrying.textContent()) ?? ""),
          ).toBe(true);
          await restyle(page);
          await shoot(page, `retrying-${key}${suffix}`);
        }, 120_000);

        /*
         * A JOB THE PERSON TOOK OVER READS HELD IN PROGRESS, AS ITS SUBTHREAD AND ITS ROW IN THE MAIN
         * CHAT SAY IT. FOUND IN 1.5: the row read "Working on it" for a job its own thread said the
         * person had taken over, since the list's words (state, ask, waitingOn) stay those of any job
         * at work, for the apps already released. The server says where the job stands beside them
         * (`jobState`); from an older server that says none, the row reads as it always has.
         */
        test(`a job the person took over reads held In progress, and from an older server as before, ${key}, in ${engine}`, async () => {
          const rowOf = (page: Page) =>
            page.locator(
              `${REGION} article.inbox-row[data-entry-key="${HELD_TASK}"]`,
            );
          const said = await open(engine, "/inbox?tab=progress", {
            view,
            theme,
            world: { ...WORLD, held: "said" },
          });
          const held = rowOf(said.page);
          await held.waitFor();
          await expectSettled(async () => ({
            state: await held.getAttribute("data-state"),
            held: await held.getAttribute("data-job-held"),
          })).toEqual({ state: "being_handled", held: "" });
          await held.scrollIntoViewIfNeeded();
          await restyle(said.page);
          await shoot(said.page, `held-in-progress-${key}${suffix}`);

          const older = await open(engine, "/inbox?tab=progress", {
            view,
            theme,
            world: { ...WORLD, held: "unsaid" },
          });
          const before = rowOf(older.page);
          await before.waitFor();
          await expectSettled(async () => ({
            state: await before.getAttribute("data-state"),
            held: await before.getAttribute("data-job-held"),
          })).toEqual({ state: "being_handled", held: null });
        }, 120_000);

        test(`what was done before today opens under Done today, inside the page, ${key}, in ${engine}`, async () => {
          const { page } = await open(engine, "/inbox?tab=done&history=done", {
            view,
            theme,
            world: { ...WORLD, more: true },
          });
          const history = page.locator(
            `${REGION} section[data-history="done"]`,
          );
          await history.locator("article.inbox-row").first().waitFor();
          await restyle(page);
          await expectSettled(() =>
            history.getByRole("button", { expanded: true }).first().isVisible(),
          ).toBe(true);
          // Nothing in it runs past the page's own edge.
          const over = await page.evaluate((region) => {
            const page = document.querySelector(region);
            if (!page) return ["no page"];
            const edge = page.getBoundingClientRect().right + 0.5;
            return [...page.querySelectorAll("[data-history] *")]
              .filter((one) => one.getBoundingClientRect().right > edge)
              .map((one) => one.className || one.tagName);
          }, REGION);
          await shoot(page, `history-${key}${suffix}`);
          expect(over).toEqual([]);
        }, 120_000);
      }

    for (const theme of ["light", "dark"] as const)
      test(`the Now dot is the shared alert colour, ${theme}, in ${engine}`, async () => {
        const { page } = await open(engine, "/inbox", {
          view: "desktop",
          theme,
          world: WORLD,
        });
        await rowsDrawn(page);
        const [dot, alert, destructive] = await page.evaluate((region) => {
          const now = document.querySelector(
            `${region} .inbox-subhead[data-now]`,
          );
          const probe = (value: string) => {
            const one = document.createElement("i");
            one.style.backgroundColor = value;
            document.querySelector(region)?.append(one);
            const got = getComputedStyle(one).backgroundColor;
            one.remove();
            return got;
          };
          return [
            now ? getComputedStyle(now, "::before").backgroundColor : "",
            probe("var(--alert)"),
            probe("var(--destructive)"),
          ];
        }, REGION);
        expect(sameColour(alert, dot)).toBe(true);
        // The design's own alert, not the app's destructive red.
        expect(sameColour(destructive, alert)).toBe(false);
      }, 120_000);

    /*
     * The design's phone Inbox bar ends with Search OpenBot (`.inboxBar`'s `panelSearch`), the same
     * search as ⌘K or Ctrl+K: pressed, it opens, and a row's title finds the conversation it is
     * answered in. The phone's Inbox had no search at all. And Home's message box keeps its name,
     * "Message", whatever its empty box shows.
     */
    for (const theme of ["light", "dark"] as const)
      test(`on a phone, the Inbox's bar ends with Search OpenBot, which finds a row, and Home's box is still named Message, ${theme}, in ${engine}`, async () => {
        const { page } = await open(engine, "/inbox", {
          view: "phone",
          theme,
          world: { ...WORLD, conversations: true },
        });
        await rowsDrawn(page);
        const search = page
          .locator(`${REGION} .inbox-bar`)
          .getByRole("button", { name: "Search OpenBot" });
        await search.waitFor();
        await restyle(page);
        await shoot(page, `inbox-search-phone-${theme}${suffix}`);
        // At the bar's end, whole inside the window, a 44px target on the title's line.
        const at = await drawnBox(search);
        const heading = await drawnBox(
          page.locator(`${REGION} h1#inbox-title`),
        );
        expect(at.x + at.width).toBeLessThanOrEqual(WINDOWS.phone.width);
        expect(at.x).toBeGreaterThan(heading.x + heading.width);
        expect(Math.round(at.width)).toBe(44);
        expect(Math.round(at.height)).toBe(44);
        expect(
          Math.abs(at.y + at.height / 2 - (heading.y + heading.height / 2)),
        ).toBeLessThanOrEqual(2);

        // Pressed, the search opens, and a row's title finds its conversation.
        await search.click();
        const lookup = page.locator("[data-search-menu] [role=combobox]");
        await lookup.waitFor();
        await lookup.fill("pricing launch");
        await expectSettled(() =>
          page.locator("[data-search-menu] [role=option]").allTextContents(),
        ).toContainEqual(
          expect.stringContaining("Signups after the pricing launch"),
        );
        await restyle(page);
        await shoot(page, `inbox-search-found-phone-${theme}${suffix}`);

        // Home's box, named for what it is, whatever its empty box shows.
        const home = await open(engine, "/", {
          view: "phone",
          theme,
          world: WORLD,
          ready: "[data-phone-tabs-dock]",
        });
        await home.page.getByRole("textbox", { name: "Message" }).waitFor();
        await restyle(home.page);
        await shoot(home.page, `home-box-phone-${theme}${suffix}`);
      }, 120_000);

    test(`on a phone, each tab's first screen ends where the tab bar begins, and a page opened from one has the whole screen, in ${engine}`, async () => {
      const { width, height } = WINDOWS.phone;
      // The design's tab bar (`.phoneRoutes`, prototype 3915): the screen's width, 76px at its foot.
      const bar = { y: height - 76, h: 76, w: width };
      for (const [path, ready, tabs] of [
        ["/", "[data-phone-tabs-dock]", true],
        ["/inbox", REGION, true],
        ["/settings", "[data-phone-tabs-dock]", true],
        [`/inbox/findings/${FINDING_ID}`, REGION, false],
        ["/settings/notifications", ".shell-main h1", false],
      ] as const) {
        const { page } = await open(engine, path, {
          view: "phone",
          theme: "light",
          world: WORLD,
          ready,
        });
        await expectSettled(() => placed(page)).toEqual({
          bar: tabs ? bar : null,
          // Where the page's own room ends: at the bar's top, or the screen's foot.
          end: tabs ? bar.y : height,
          // Nothing of the page scrolls on under the bar.
          under: [],
        });
        await shoot(
          page,
          `tab-bar${path === "/" ? "-home" : path.replaceAll("/", "-")}`,
        );
        if (path !== "/inbox") continue;
        // The Subthreads and Bots lists: full screen, their own bar at their foot, the list above it.
        for (const name of ["Bots", "Subthreads"]) {
          await page
            .locator("[data-phone-tabs]")
            .last()
            .getByRole("button", { name, exact: true })
            .click();
          await page.locator(".side-panel[data-full-screen]").waitFor();
          // The list's sheet brings classes the page had none of when it was styled.
          await restyle(page);
          await expectSettled(() => listPlaced(page)).toEqual({
            bar,
            end: bar.y,
          });
          await shoot(page, `tab-bar-${name.toLowerCase()}`);
        }
      }
    }, 240_000);

    test(`opening it, every tab, a finding, a row by its address, a review and Back read only, in ${engine}`, async () => {
      const { page, asked: requests } = await open(engine, "/inbox", {
        view: "desktop",
        theme: "light",
        world: WORLD,
      });
      await rowsDrawn(page);
      // Every tab, each pressed in turn.
      const tabs = page
        .getByRole("group", { name: "Inbox status" })
        .getByRole("button");
      await expectSettled(() => tabs.count()).toBe(3);
      for (const at of [1, 2, 0]) {
        await tabs.nth(at).click();
        await expectSettled(() =>
          tabs.nth(at).getAttribute("aria-pressed"),
        ).toBe("true");
        await still(page);
      }
      // The finding's page, from its row, and back.
      await page
        .locator(
          `${REGION} article.inbox-row[data-entry-key="${FINDING_ENTRY}"] .inbox-row-main`,
        )
        .click();
      await page.waitForURL(`${ORIGIN}/inbox/findings/${FINDING_ID}`);
      await page.locator(`${REGION} .inbox-finding`).waitFor();
      await still(page);
      await page.goBack();
      await page.waitForURL(/\/inbox(\?.*)?$/);
      await rowsDrawn(page);
      // A row by its address opens in place; its review closed and opened again by pressing; Back.
      await requests();
      await page.goto(`${ORIGIN}/inbox?entry=task:targets`);
      const row = page.locator(
        `${REGION} article.inbox-row[data-entry-key="task:targets"]`,
      );
      await row.waitFor();
      const toggle = row.locator(".inbox-review-toggle");
      const expanded = (state: "true" | "false") =>
        expectSettled(() => toggle.getAttribute("aria-expanded")).toBe(state);
      await expanded("true");
      await toggle.click();
      await expanded("false");
      await toggle.click();
      await expanded("true");
      await still(page);
      await page.goBack();
      await page.waitForLoadState("domcontentloaded");
      await still(page);
      const all = await requests();
      expect(all.length).toBeGreaterThan(0);
      expect(writesIn(all)).toEqual([]);
      expect(
        inboxReadsUnanswered(
          await page.evaluate(
            () =>
              (window as unknown as { unanswered?: string[] }).unanswered ?? [],
          ),
        ),
      ).toEqual([]);
    }, 120_000);

    /*
     * Back from a finding opened far down the Inbox comes back to the same place in the list, with
     * focus on the row that was opened (lib/list-place.ts): before, it landed at the top, focus
     * nowhere. As Gmail's Back to the thread list and Linear's list after an issue do.
     */
    test(`Back from a finding opened far down the Inbox keeps the list's place and focuses its row, in ${engine}`, async () => {
      const { page } = await open(engine, "/inbox", {
        view: "desktop",
        theme: "light",
        world: { ...WORLD, additionalTasks: 30, additionalNow: true },
      });
      await rowsDrawn(page);
      const body = page.locator(`${REGION} .inbox-body`);
      const row = page.locator(
        `${REGION} article.inbox-row[data-entry-key="${FINDING_ENTRY}"]`,
      );
      const link = row.locator(".inbox-row-main");
      // Down the list to the finding, below the first screen of rows.
      await body.evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });
      await link.waitFor();
      await link.scrollIntoViewIfNeeded();
      await still(page);
      // at once: the place the list was left at, once it is still, to come back to.
      const top = await body.evaluate((el) => el.scrollTop);
      expect(top).toBeGreaterThan(200);
      await link.click();
      await page.waitForURL(`${ORIGIN}/inbox/findings/${FINDING_ID}`);
      await page.locator(`${REGION} .inbox-finding`).waitFor();
      await still(page);
      await page.goBack();
      await page.waitForURL(/\/inbox(\?.*)?$/);
      await rowsDrawn(page);
      await expectSettled(() =>
        body.evaluate((el) => Math.round(el.scrollTop)),
      ).toBeWithin(Math.round(top) - 2, Math.round(top) + 3);
      await expectSettled(() =>
        row
          .locator(".inbox-row-main")
          .evaluate((el) => el === document.activeElement),
      ).toBe(true);
      // The row is on screen, inside the list's own visible part.
      await expectSettled(() =>
        page.evaluate((key) => {
          const list = document.querySelector(".inbox-body");
          const opened = document.querySelector(
            `article.inbox-row[data-entry-key="${key}"]`,
          );
          if (!list || !opened) return false;
          const a = opened.getBoundingClientRect();
          const b = list.getBoundingClientRect();
          return a.top >= b.top && a.bottom <= b.bottom;
        }, FINDING_ENTRY),
      ).toBe(true);
    }, 120_000);

    test(`Work on it, with the free trial used up and no card, stops at the card and sends nothing, in ${engine}`, async () => {
      const { page, asked: requests } = await open(
        engine,
        `/inbox/findings/${FINDING_ID}`,
        { view: "desktop", theme: "light", world: { ...WORLD, usedUp: true } },
      );
      await page.locator(`${REGION} .inbox-finding`).waitFor();
      // The plan is read before anybody presses anything.
      await expectSettled(async () =>
        (await requests()).some((one) => one.path.endsWith("/plan")),
      ).toBe(true);
      await still(page);
      // The app says the trial is used up as it opens; the person puts that away first.
      const told = page.getByRole("dialog");
      await told.waitFor();
      // Drawn after the page was styled: style what it draws, so it settles where it sits.
      await restyle(page);
      await told.getByRole("button", { name: "Not now" }).click();
      await told.waitFor({ state: "detached" });
      await page.getByRole("button", { name: "Work on it" }).click();
      await page.getByRole("dialog").waitFor();
      await still(page);
      expect(writesIn(await requests())).toEqual([]);
      // Still on the finding: nothing opened in its place.
      expect(new URL(page.url()).pathname).toBe(
        `/inbox/findings/${FINDING_ID}`,
      );
    }, 120_000);

    test(`Work on it, with a card on file, sends one Work on it and opens its conversation, in ${engine}`, async () => {
      const { page, asked: requests } = await open(
        engine,
        `/inbox/findings/${FINDING_ID}`,
        { view: "desktop", theme: "light", world: WORLD },
      );
      await page.locator(`${REGION} .inbox-finding`).waitFor();
      await expectSettled(async () =>
        (await requests()).some((one) => one.path.endsWith("/plan")),
      ).toBe(true);
      await page.getByRole("button", { name: "Work on it" }).click();
      await page.waitForURL(`${ORIGIN}/channel/conv_fix_link`);
      // Opening the conversation marks that one read. The only paid run is Work on it.
      await expectSettled(async () =>
        writesIn(await requests()).sort(),
      ).toEqual([
        `POST /api/v2/organizations/default/check-in-items/${FINDING_ID}/work-on (workOnCheckInItem: starts a paid run)`,
        "POST /api/v2/organizations/default/conversations/conv_fix_link/mark-read",
      ]);
    }, 120_000);

    /*
     * SEEN IN REAL USE: a subthread the checks across Bots worked a finding in opened
     * in their Bot's own list, headed "Chat with Checks across Bots", a chat the new design has
     * nowhere. Their Bot leads no list: the subthread opens in Home's, with no Bot's head over it.
     */
    test(`a subthread the checks across Bots work in opens in Home's list, never a list of their own${suffix}`, async () => {
      const { page } = await open(
        engine,
        `/channel/${WORK_TASK.conversationId}`,
        {
          view: "desktop",
          theme: "light",
          world: {
            ...WORLD,
            acrossBots: true,
            checksWork: true,
            work: "working",
            worked: true,
          },
          // The list is drawn: its New Subthread is there.
          ready: "#newTopic",
        },
      );
      // The conversation is read, and whose it is known: its message box, or the line in its
      // place, names the checks across Bots. The list it opens in is decided by then.
      await page
        .locator(
          '[placeholder*="Checks across Bots"], :text-matches("checks across Bots", "i")',
        )
        .first()
        .waitFor();
      await expectSettled(() => page.locator("#botConversation").count()).toBe(
        0,
      );
      await expectSettled(() => page.locator("#railDetails").count()).toBe(0);
    }, 120_000);

    /*
     * SEEN IN REAL USE: with task threads on, Work on it answers the task, and the page
     * stayed on the finding saying "This is done." with no way to the Bot's work, and said so again
     * once the run failed. Work on it opens the task's subthread, listed under its Bot; the finding
     * then says where its work stands, read from the task, and leads there.
     */
    for (const view of ["desktop", "phone"] as const)
      for (const theme of ["light", "dark"] as const) {
        const name = `${view}-${theme}${suffix}`;
        test(`Work on it from the Inbox opens the task's subthread, and the finding leads there, ${name}`, async () => {
          // As the server answered in real use: the started item names no task; the task list does.
          const { page, asked: requests } = await open(engine, "/inbox", {
            view,
            theme,
            world: { ...WORLD, work: "working", unnamed: true },
          });
          await rowsDrawn(page);
          await page
            .locator(
              `${REGION} article.inbox-row[data-entry-key="${FINDING_ENTRY}"] .inbox-row-main`,
            )
            .click();
          await page.waitForURL(`${ORIGIN}/inbox/findings/${FINDING_ID}`);
          await page.getByRole("button", { name: "Work on it" }).click();
          // Straight into the conversation where the Bot works, in place of the finding.
          await page.waitForURL(
            `${ORIGIN}/channel/${WORK_TASK.conversationId}`,
          );
          await still(page);
          await shoot(page, `work-on-subthread-${name}`);
          // The task opens directly. It belongs to the Bot's list, not the person's.
          if (view === "desktop") {
            const filter = page.getByRole("button", {
              name: "Filter subthreads",
            });
            const task = page.locator(
              `button[data-topic][data-ref="${WORK_TASK.conversationId}"]`,
            );
            await expectSettled(() =>
              filter.getAttribute("data-driver-filter"),
            ).toBe("you");
            await expectSettled(() => task.count()).toBe(0);
            await filter.click();
            await page
              .getByRole("menuitemradio", { name: /Bots are driving/ })
              .click();
            await expectSettled(() =>
              filter.getAttribute("data-driver-filter"),
            ).toBe("bot");
            await expectSettled(() => task.isVisible()).toBe(true);
            await expectSettled(() => task.getAttribute("aria-current")).toBe(
              "page",
            );
            await expectSettled(() => task.getAttribute("data-driver")).toBe(
              "bot",
            );
            await shoot(page, `work-on-subthread-filtered-${name}`);
          }
          // Opening the real conversation marks only that thread as read and joins its live room.
          // No second job, unrelated write or run may accompany the handoff.
          const opened = `POST /api/v2/organizations/default/conversations/${WORK_TASK.conversationId}`;
          await expectSettled(async () =>
            writesIn(await requests()).sort(),
          ).toEqual([
            `POST /api/v2/organizations/default/check-in-items/${FINDING_ID}/work-on (workOnCheckInItem: starts a paid run)`,
            `${opened}/join-tokens`,
            `${opened}/mark-read`,
          ]);
          const writes = writesIn(await requests());
          for (const one of writes.filter((each) =>
            each.includes("/conversations/"),
          ))
            expect(one).toContain(
              `/conversations/${WORK_TASK.conversationId}/`,
            );
          // The finding, opened again, says its Bot is on it and leads to the conversation.
          await page.goBack();
          await page.waitForURL(/\/inbox(\?.*)?$/);
          await rowsDrawn(page);
          await page
            .locator(
              `${REGION} article.inbox-row[data-entry-key="${FINDING_ENTRY}"] .inbox-row-main`,
            )
            .click();
          const work = page.locator(`${REGION} [data-finding-work]`);
          await expectSettled(() =>
            work.getAttribute("data-finding-work"),
          ).toBe("working");
          const link = work.getByRole("link", { name: "Open conversation" });
          await expectSettled(() => link.getAttribute("href")).toBe(
            `/channel/${WORK_TASK.conversationId}`,
          );
          await expectSettled(() =>
            page.getByText("This is done.").count(),
          ).toBe(0);
          await still(page);
          /*
           * SEEN IN REAL USE: the shell's rails toggle sat over the finding's Back, so
           * the page had no way back, and its bar had no Search. Back and Search are what a press at
           * their middle reaches, Search ends the bar and the gear the heading, as the design's
           * finding page draws them.
           */
          const head = await page.evaluate(() => {
            const reached = (selector: string) => {
              const one = document.querySelector(selector);
              const box = one?.getBoundingClientRect();
              const hit = box
                ? document.elementFromPoint(
                    box.x + box.width / 2,
                    box.y + box.height / 2,
                  )
                : null;
              return !!one && !!hit && one.contains(hit);
            };
            const edge = (selector: string) =>
              document.querySelector(selector)?.getBoundingClientRect().right ??
              Number.NaN;
            return {
              back: reached('[aria-label="Back to Inbox"]'),
              search: reached('.inbox-bar [aria-label="Search OpenBot"]'),
              gearGap:
                edge(".inbox-heading") -
                edge('.inbox-heading [aria-label="Proactive checks"]'),
              searchGap:
                document.documentElement.clientWidth -
                edge('.inbox-bar [aria-label="Search OpenBot"]'),
            };
          });
          expect(head.back).toBe(true);
          expect(head.search).toBe(true);
          expect(head.gearGap).toBeLessThan(12);
          expect(head.searchGap).toBeLessThan(40);
          await shoot(page, `work-on-finding-working-${name}`);
          await link.click();
          await page.waitForURL(
            `${ORIGIN}/channel/${WORK_TASK.conversationId}`,
          );
        }, 120_000);

        test(`a finding whose run couldn't finish says so, with Try again, never done, ${name}`, async () => {
          const { page, asked: requests } = await open(
            engine,
            `/inbox/findings/${FINDING_ID}`,
            { view, theme, world: { ...WORLD, work: "failed", worked: true } },
          );
          const work = page.locator(`${REGION} [data-finding-work]`);
          await expectSettled(() =>
            work.getAttribute("data-finding-work"),
          ).toBe("failed");
          const alert = work.locator('[data-slot="finding-turn-failed"]');
          await alert.waitFor();
          await expectSettled(() =>
            alert.getByText("Couldn't finish").count(),
          ).toBe(1);
          await expectSettled(() => alert.textContent()).toContain(
            "Your AI provider refused the request",
          );
          await expectSettled(() =>
            page.getByText("This is done.").count(),
          ).toBe(0);
          await expectSettled(() =>
            work
              .getByRole("link", { name: "Open conversation" })
              .getAttribute("href"),
          ).toBe(`/channel/${WORK_TASK.conversationId}`);
          await still(page);
          await shoot(page, `work-on-finding-failed-${name}`);
          // Try again runs it once more, and the finding says it is working again.
          await alert.getByRole("button", { name: "Try again" }).click();
          await expectSettled(() =>
            work.getAttribute("data-finding-work"),
          ).toBe("working");
          expect(writesIn(await requests())).toEqual([
            `POST /api/v2/organizations/default/tasks/${WORK_TASK.id}/retry`,
          ]);
        }, 120_000);

        /*
         * SEEN IN REAL USE, where the item becomes no task: its turn failed, and the
         * finding said "This is done.", gone from For review. Back for review, from its row in the
         * Inbox: Couldn't finish, why, the way to its conversation, and Try again, which is Work on
         * it once more and opens that conversation.
         */
        test(`a finding whose own conversation's turn couldn't finish is back for review, with Try again, ${name}`, async () => {
          const { page, asked: requests } = await open(engine, "/inbox", {
            view,
            theme,
            world: { ...WORLD, itemFailed: true },
          });
          await rowsDrawn(page);
          await page
            .locator(
              `${REGION} article.inbox-row[data-entry-key="${FINDING_ENTRY}"] .inbox-row-main`,
            )
            .click();
          await page.waitForURL(`${ORIGIN}/inbox/findings/${FINDING_ID}`);
          const work = page.locator(`${REGION} [data-finding-work="failed"]`);
          const alert = work.locator('[data-slot="finding-turn-failed"]');
          await alert.waitFor();
          await expectSettled(() =>
            alert.getByText("Couldn't finish").count(),
          ).toBe(1);
          await expectSettled(() => alert.textContent()).toContain(
            "Your AI provider refused the request: prompt is too long.",
          );
          await expectSettled(() =>
            page.getByText("This is done.").count(),
          ).toBe(0);
          // Try again is Work on it here: offered once.
          await expectSettled(() =>
            page.getByRole("button", { name: "Work on it" }).count(),
          ).toBe(0);
          await expectSettled(() =>
            work
              .getByRole("link", { name: "Open conversation" })
              .getAttribute("href"),
          ).toBe("/channel/conv_fix_link");
          await still(page);
          await shoot(page, `work-on-item-failed-${name}`);
          await alert.getByRole("button", { name: "Try again" }).click();
          await page.waitForURL(`${ORIGIN}/channel/conv_fix_link`);
          const writes = writesIn(await requests());
          expect(
            writes.filter((one) => !one.includes("/conversations/")),
          ).toEqual([
            `POST /api/v2/organizations/default/check-in-items/${FINDING_ID}/work-on (workOnCheckInItem: starts a paid run)`,
          ]);
        }, 120_000);
      }
  }
});
