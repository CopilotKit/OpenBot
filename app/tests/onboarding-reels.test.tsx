import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { expectSettled } from "../../tests/support/settled-read";

/**
 * Onboarding's reels play in a real browser as the designers' videos do: each scene on the video's
 * clock, round and round, in light and in dark, and standing still when less motion is asked for.
 *
 * The page is the reels' own (onboarding-reels.fixture.tsx), bundled and styled as the app's build
 * does, in a pane the size of onboarding's at 1440×900. The browser's clock is held, so where the
 * reel is does not depend on the machine: it is installed before the page, so the reel's frames run
 * on it, and each check moves it on.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/onboarding-reels.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> it also writes each reel at a moment of each scene, in light and in
 * dark, for a pull request.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";

async function bundle(): Promise<string> {
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, "onboarding-reels.fixture.tsx")],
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

let browser: Browser;
let script: string;
let css: string | undefined;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  const { chromium } = await import("playwright-core");
  // The CI job installs full Chromium without the headless shell.
  browser = await chromium.launch({ channel: "chromium" });
}, 120_000);

afterAll(async () => {
  await browser?.close();
}, BROWSER_TEARDOWN_MS);

type Reel = "welcome" | "business";

/**
 * A reel in its pane, where onboarding puts the pane at 1440×900, with the browser's clock held a
 * moment after the reel appears.
 */
async function open(
  reel: Reel,
  {
    theme = "light",
    computer = true,
    reduce = false,
  }: { theme?: "light" | "dark"; computer?: boolean; reduce?: boolean } = {},
): Promise<Page> {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
  });
  page.on("pageerror", (error) => console.error(error));
  if (reduce) await page.emulateMedia({ reducedMotion: "reduce" });
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/")
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="en" class="${theme}"><head><meta charset="utf-8"></head><body class="bg-sidebar text-foreground"><div id="root" style="position:absolute;left:572px;top:12px"></div><script type="module" src="/reels.js"></script></body></html>`,
      });
    if (path === "/reels.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    return route.fulfill({ status: 404 });
  });
  await page.clock.install();
  await page.goto(
    `${ORIGIN}/?${new URLSearchParams({ reel, computer: computer ? "1" : "0" })}`,
  );
  await page.locator("[data-onboarding-reel]").waitFor();
  if (!css) {
    const classes = await page.evaluate(() =>
      [...document.querySelectorAll("[class]")].flatMap((element) => [
        ...element.classList,
      ]),
    );
    // Both reels' classes, so one stylesheet serves every page.
    const sources = [
      "intro-reel.tsx",
      "business-reel.tsx",
      "reel.tsx",
      "reel-parts.tsx",
    ]
      .map((file) =>
        readFileSync(
          join(APP, "src", "components", "onboarding", "demos", file),
          "utf8",
        ),
      )
      .join(" ")
      .split(/[\s"'`]+/);
    css = await stylesheet([...new Set([...classes, ...sources])].sort());
  }
  await page.addStyleTag({ content: css });
  await page.evaluate(() => document.fonts.ready);
  await page.clock.pauseAt(Date.now() + 100);
  return page;
}

/** The scene the reel says is on. */
const scene = (page: Page) =>
  page.locator("[data-onboarding-reel]").getAttribute("data-scene");

/**
 * The scenes on screen at moments of the clock, each well clear of a change of scene: the reel's
 * clock starts when it appears, a little before the browser's is held.
 */
async function scenesAt(page: Page, seconds: number[]) {
  const seen: Array<[number, string | null]> = [];
  let now = 0;
  for (const at of seconds) {
    await page.clock.runFor(Math.round((at - now) * 1000));
    now = at;
    seen.push([at, await scene(page)]);
  }
  return seen;
}

/** Each reel at a moment of each scene, for the pull request. */
async function shoot(page: Page, name: string, seconds: number[]) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  let now = 0;
  for (const at of seconds) {
    await page.clock.runFor(Math.round((at - now) * 1000));
    now = at;
    await page
      .locator("[data-onboarding-demo]")
      .screenshot({ path: join(shots, `${name}-${at.toFixed(1)}s.png`) });
  }
}

describe.skipIf(!asked)("onboarding's reels in a browser", () => {
  test("the welcome reel plays its three scenes on the video's clock, and round again", async () => {
    const page = await open("welcome");
    expect(await scenesAt(page, [6.5, 8.6, 13.9, 19.9, 29.6])).toEqual([
      [6.5, "welcome"],
      [8.6, "computer"],
      [13.9, "team"],
      [19.9, "welcome"],
      [29.6, "computer"],
    ]);
    await page.close();
  }, 60_000);

  test("without a Bot computer, the welcome reel goes from the request to the Bots", async () => {
    const page = await open("welcome", { computer: false });
    expect(await scenesAt(page, [6.5, 8.6, 14.0])).toEqual([
      [6.5, "welcome"],
      [8.6, "team"],
      [14.0, "welcome"],
    ]);
    await expectSettled(() => page.locator("[data-slide-dot]").count()).toBe(2);
    await page.close();
  }, 60_000);

  test("the business reel plays where it runs, then the teams, and round again", async () => {
    const page = await open("business");
    expect(await scenesAt(page, [3, 7.5, 16.4])).toEqual([
      [3, "deploy"],
      [7.5, "teams"],
      [16.4, "deploy"],
    ]);
    await page.close();
  }, 60_000);

  for (const reel of ["welcome", "business"] as const)
    test(`with less motion asked for, the ${reel} reel stands still`, async () => {
      const page = await open(reel, { reduce: true });
      const pane = page.locator("[data-onboarding-demo]");
      const first = await pane.screenshot();
      await page.clock.runFor(8000);
      expect(Buffer.compare(first, await pane.screenshot())).toBe(0);
      await page.close();
    }, 60_000);

  test("in dark the reels draw on the dark scheme: their cards are dark, not white", async () => {
    for (const theme of ["light", "dark"] as const) {
      const page = await open("business", { theme });
      await page.clock.runFor(4000);
      const lightness = await page.evaluate(() => {
        const card = [
          ...document.querySelectorAll("[data-reel-stage] .bg-card"),
        ].find(
          (element) => (element as HTMLElement).offsetParent !== null,
        ) as HTMLElement;
        // In 0–255: the lightness of an oklch() color, or the mean of an rgb() one.
        const value = getComputedStyle(card).backgroundColor;
        const parts = (value.match(/[\d.]+/g) ?? []).map(Number);
        return value.startsWith("oklch")
          ? parts[0] * 255
          : (parts[0] + parts[1] + parts[2]) / 3;
      });
      if (theme === "light") expect(lightness).toBeGreaterThan(240);
      else expect(lightness).toBeLessThan(60);
      await page.close();
    }
  }, 60_000);

  test("shots of each scene, in light and in dark", async () => {
    if (!shots) return;
    for (const theme of ["light", "dark"] as const) {
      await shoot(
        await open("welcome", { theme }),
        `welcome-${theme}`,
        [4.5, 10.2, 17.0],
      );
      await shoot(
        await open("business", { theme }),
        `business-${theme}`,
        [4.5, 11.5],
      );
    }
  }, 60_000);
});
