import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { expectSettled } from "../../tests/support/settled-read";
import { SKINS } from "../src/skins/registry";
import { SKIN_IDS, type SkinId } from "../src/skins/types";
import { browserBuild } from "./browser-bundle";
import { ownBrowsersAsked } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
// A WebKit renderer crash under CI's load runs the test again (renderer-crash.ts).
import { test } from "./renderer-crash";

/**
 * Each skin in the new design, in the whole app in a real browser, light and dark, desktop and
 * phone width: the skin a person saved before is the one they get; it is drawn as a variant of the
 * new design's frame (never today's frame, never a half-old look); its rails show or hide as it
 * says; nothing spills off the side; the phone's tab bar is the frame's or the skin's, never both;
 * and it opens no live connection beyond what the frame opens in the default skin. Then the skin
 * picker sits in Settings, under Preferences, after Appearance, and names the skin in use.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/skins-redesign.test.tsx
 *
 * Chromium by default; OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each case is saved as skins-<skin>-<design>-<theme>-<size>.png, today's
 * design beside the new one.
 */
const asked = ownBrowsersAsked();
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

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "skins-redesign.fixture.tsx")],
    target: "browser",
    external: ["maplibre-gl"],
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
  const script = built.outputs.find((output) => output.kind === "entry-point");
  if (!script) throw new Error("bundle has no entry point");
  return script.text();
}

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

let script: string;
const browsers: Browser[] = [];
const launched = new Map<string, Promise<Browser>>();

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
});

afterAll(async () => {
  await Promise.all(browsers.map((browser) => browser.close()));
}, BROWSER_TEARDOWN_MS);

type Engine = "chromium" | "webkit";
type Theme = "light" | "dark";
const SIZES = {
  desktop: { width: 1440, height: 900 },
  phone: { width: 390, height: 844 },
} as const;
type Size = keyof typeof SIZES;

async function open(
  engine: Engine,
  path: string,
  theme: Theme,
  size: Size,
): Promise<Page> {
  const playwright = await import("playwright-core");
  let browser = launched.get(engine);
  if (!browser) {
    browser = (
      engine === "chromium"
        ? playwright.chromium.launch({ channel: "chromium" })
        : playwright.webkit.launch()
    ).then((one) => {
      browsers.push(one);
      return one;
    });
    launched.set(engine, browser);
  }
  const page = await (await browser).newPage({
    viewport: SIZES[size],
    colorScheme: theme,
    reducedMotion: "reduce",
    hasTouch: size === "phone",
  });
  page.on("pageerror", (error) => console.error(error));
  await page.route(`${ORIGIN}/**`, (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/app.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    if (url.pathname.includes("."))
      return route.fulfill({ status: 404, body: "" });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}${path}`, { waitUntil: "domcontentloaded" });
  return page;
}

/** Style the page for every class it has drawn so far. */
async function style(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
  await still(page);
}

async function save(page: Page, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

const live = (page: Page) =>
  page.evaluate(() => (window as unknown as { live: string[] }).live.length);

const skinned = SKIN_IDS.filter((id) => id !== "openbot");

describe.skipIf(!asked)("skins in the new design", () => {
  for (const engine of engines)
    for (const theme of ["light", "dark"] as const)
      for (const size of ["desktop", "phone"] as const) {
        test(`${engine}, ${theme}, ${size}: each skin is a variant of the new frame, with no connection of its own`, async () => {
          // The default skin first: what the frame itself opens.
          const plain = await open(engine, "/?skin=openbot", theme, size);
          let baseline: number;
          try {
            await plain.locator(".redesign-shell").waitFor();
            await style(plain);
            baseline = await live(plain);
            await save(plain, `skins-openbot-new-${theme}-${size}`);
          } finally {
            await plain.close();
          }

          for (const id of skinned as SkinId[]) {
            const variant = SKINS[id].variant;
            const page = await open(engine, `/?skin=${id}`, theme, size);
            try {
              const shell = page.locator(
                `.redesign-shell[data-skin-variant="${id}"]`,
              );
              await shell.waitFor();
              await style(page);
              // The skin saved on the account is the one drawn, in the new design.
              expect(
                await page.evaluate(() => ({
                  redesign: "redesign" in document.documentElement.dataset,
                  skin: document.documentElement.dataset.skin,
                })),
              ).toEqual({ redesign: true, skin: id });
              // Drawn once, in the new frame: no second frame beside it.
              expect(await page.locator(".redesign-shell").count()).toBe(1);

              // The rails, as the skin says. On a phone the frame hides them either way.
              if (size === "desktop") {
                await expectSettled(() =>
                  page.locator(".bot-rail").count(),
                ).toBe(variant?.rails === "hidden" ? 0 : 1);
                expect(
                  await page.locator(".shell-rails-toggle:visible").count(),
                ).toBe(variant?.rails === "hidden" ? 0 : 1);
                // A skin with its own bar keeps the toggle in that bar's row, never in a page's
                // head below it (OpenDots' bar is 64px).
                if (variant?.Top && variant.rails !== "hidden") {
                  const box = await page
                    .locator(".shell-rails-toggle:visible")
                    .first()
                    .boundingBox();
                  expect(
                    (box?.y ?? 999) + (box?.height ?? 0),
                  ).toBeLessThanOrEqual(64);
                }
              }

              // A skin drawn in a phone's column keeps to it on a wide screen.
              const column = await shell.getAttribute("data-skin-column");
              expect(column).toBe(
                variant?.column?.("/", { skin: id }) ?? "page",
              );
              if (size === "desktop" && column === "phone") {
                const main = await page
                  .locator(".shell-main")
                  .first()
                  .evaluate((element) => element.getBoundingClientRect().width);
                expect(main).toBeLessThanOrEqual(431);
              }

              // Nothing spills off the side.
              expect(
                await page.evaluate(
                  () =>
                    document.documentElement.scrollWidth <=
                    document.documentElement.clientWidth,
                ),
              ).toBe(true);

              // On a phone, one tab bar: the skin's own, or the frame's.
              if (size === "phone")
                expect(
                  await page.locator("[data-phone-tabs-dock]").count(),
                ).toBe(variant?.ownsPhoneTabs ? 0 : 1);

              // The frame's one live connection serves the skin: it opens none of its own.
              expect(await live(page)).toBe(baseline);
              await save(page, `skins-${id}-new-${theme}-${size}`);
            } finally {
              await page.close();
            }

            // Today's design, for the pictures side by side: the skin's own frame, untouched.
            if (shots) {
              const today = await open(
                engine,
                `/?skin=${id}&redesign=0`,
                theme,
                size,
              );
              try {
                await today.locator("#root *").first().waitFor();
                await style(today);
                await save(today, `skins-${id}-today-${theme}-${size}`);
              } finally {
                await today.close();
              }
            }
          }
        }, 240_000);
      }

  for (const engine of engines)
    test(`${engine}: the skin picker is in Settings, after Appearance, with the skin in use`, async () => {
      for (const id of SKIN_IDS) {
        const page = await open(
          engine,
          `/settings?skin=${id}`,
          "light",
          "desktop",
        );
        try {
          const row = page.locator('[data-pref="skin"]');
          await row.waitFor();
          await style(page);
          // Right after Appearance, in the same list.
          expect(
            await row.evaluate((element) => {
              let before = element.previousElementSibling;
              while (before && !before.hasAttribute("data-pref"))
                before = before.previousElementSibling;
              return before?.getAttribute("data-pref");
            }),
          ).toBe("appearance");
          expect((await row.getByRole("combobox").textContent())?.trim()).toBe(
            SKINS[id].name,
          );
          // A skin that carries the page's title in its own bar carries the one shown, never the
          // wide title and the phone's run together (OpenDuet once read "GeneralSettings").
          if (id === "openduet")
            expect(
              (
                await page
                  .locator(".shell-main > header p")
                  .first()
                  .textContent()
              )?.trim(),
            ).toBe("General");
          await save(page, `skins-${id}-picker`);
        } finally {
          await page.close();
        }
      }
    }, 120_000);
});
