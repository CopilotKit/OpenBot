import { afterAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";
import { still } from "./page-still";
import { test } from "./renderer-crash";

/**
 * New Bot in the new design, in a real browser, held to the design's measurements: the dialog's
 * box (472px wide on a desktop, 370px on a 390px phone, 10px from each edge, centred), its 3px
 * corners, its face and its blur, in light and dark, on New Bot, Templates and the orb's palette.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/bot-maker-layout.test.tsx
 *
 * Chromium by default. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With OPENBOT_APP_SHOTS=<dir>
 * each scene is saved as <scene>-<engine>-<theme>-<width>.png.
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
const WINDOWS = [
  { width: 1440, height: 900, box: { x: 484, width: 472 } },
  { width: 390, height: 844, box: { x: 10, width: 370 } },
];
/** The design's face and ink, per theme, as the browser reports them. */
const FACE = {
  light: { fill: "rgba(255, 255, 255, 0.965)", ink: "rgb(16, 17, 22)" },
  dark: { fill: "rgba(29, 29, 31, 0.96)", ink: "rgb(242, 242, 244)" },
};
/**
 * The screens, each reached as a person reaches it: About, Templates, the orb's palette, and the
 * screens that keep what today's New Bot said (Browse templates, a template's details, Connect an
 * agent with its framework row and docs, and the framework list).
 */
const SCENES = [
  "new-bot",
  "templates",
  "orb",
  "browse",
  "template",
  "connect",
  "framework",
] as const;
/** The scenes whose footer carries the finish's action. */
const WITH_ACTION = new Set<string>(["new-bot", "orb", "template"]);

/**
 * A computed colour's red, green, blue (0 to 255) and alpha, whichever way the browser spells it:
 * `rgba(255, 255, 255, 0.965)` for a colour written out, `color(srgb 1 1 1 / 0.965)` for one made
 * from a token (`rgb(from var(--popover) r g b / 0.965)`).
 */
function rgba(css: string): number[] {
  const numbers = (css.match(/[\d.]+/g) ?? []).map(Number);
  const [r = 0, g = 0, b = 0, a = 1] = numbers;
  return css.startsWith("color(srgb")
    ? [r * 255, g * 255, b * 255, a].map((n) => Math.round(n * 1000) / 1000)
    : [r, g, b, a];
}

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "bot-maker-layout.fixture.tsx")],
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

function packageDir(name: string): string {
  const dir = [
    join(APP, "node_modules", name),
    join(APP, "..", "node_modules", name),
  ].find(existsSync);
  if (!dir) throw new Error(`no package ${name}`);
  return dir;
}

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
if (asked) script = await bundle();
const browsers: Browser[] = [];
afterAll(async () => {
  await Promise.all(browsers.map((browser) => browser.close()));
}, 30_000);

async function styled(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
  await page.evaluate(() => document.fonts.ready);
  await still(page);
}

async function open(
  name: "chromium" | "webkit",
  theme: (typeof THEMES)[number],
  window: { width: number; height: number },
): Promise<Page> {
  const playwright = await import("playwright-core");
  const engine = playwright[name];
  const browser =
    name === "chromium"
      ? await engine.launch({ channel: "chromium" })
      : await engine.launch();
  browsers.push(browser);
  const page = await browser.newPage({
    viewport: { width: window.width, height: window.height },
    colorScheme: theme,
    reducedMotion: "reduce",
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
  await page.goto(`${ORIGIN}/`, { waitUntil: "domcontentloaded" });
  return page;
}

/** The dialog's box and surface as the browser draws it. */
function measure(page: Page) {
  return page.evaluate(() => {
    const dialog = document.getElementById("botBuilder");
    if (!dialog) return null;
    const box = dialog.getBoundingClientRect();
    const style = getComputedStyle(dialog);
    // Create Bot wears the finish's action colour, whatever the dialog's other button rules say.
    const save = dialog.querySelector<HTMLElement>(".mk-save");
    let saveFill: string | null = null;
    let actionFill: string | null = null;
    if (save?.parentElement) {
      const probe = document.createElement("i");
      probe.style.background = "var(--bot-action)";
      save.parentElement.append(probe);
      actionFill = getComputedStyle(probe).backgroundColor;
      probe.remove();
      saveFill = getComputedStyle(save).backgroundColor;
    }
    return {
      saveFill,
      actionFill,
      x: Math.round(box.x),
      width: Math.round(box.width),
      centred: Math.abs(box.top - (innerHeight - box.bottom)) <= 1.5,
      inside: box.top >= 0 && box.bottom <= innerHeight,
      radius: style.borderTopLeftRadius,
      fill: style.backgroundColor,
      ink: style.color,
      blur:
        style.backdropFilter ||
        (style as unknown as { webkitBackdropFilter: string })
          .webkitBackdropFilter,
      size: style.fontSize,
      sideways: document.documentElement.scrollWidth > innerWidth,
    };
  });
}

describe.skipIf(!asked)("New Bot in the new design", () => {
  for (const engine of engines)
    for (const theme of THEMES)
      for (const window of WINDOWS)
        for (const scene of SCENES) {
          const at = `${scene}-${engine}-${theme}-${window.width}`;
          test(`${scene} keeps the design's box and surface, in ${engine}, ${theme}, ${window.width}px`, async () => {
            const page = await open(engine, theme, window);
            await page.getByLabel("Name").waitFor();
            await styled(page);
            if (scene === "templates") {
              await page.getByRole("button", { name: "Templates" }).click();
              await page.getByRole("radio", { name: /^Plan My Day/ }).waitFor();
            }
            if (scene === "orb") {
              await page
                .getByRole("button", { name: /^Choose orb color/ })
                .click();
              await page.getByRole("group", { name: "Orb color" }).waitFor();
            }
            if (scene === "browse" || scene === "template") {
              await page.getByRole("button", { name: "Templates" }).click();
              await page.getByRole("button", { name: /^Browse all/ }).click();
              await page
                .getByRole("searchbox", { name: "Search templates" })
                .waitFor();
            }
            if (scene === "template") {
              await page
                .getByRole("button", { name: /^Status Update/ })
                .click();
              await page
                .getByRole("button", { name: "Use template" })
                .waitFor();
            }
            if (scene === "connect" || scene === "framework") {
              await page.getByRole("button", { name: /^Model/ }).click();
              await page
                .getByRole("button", { name: /^Connect an agent/ })
                .click();
              await page.getByRole("button", { name: /^Framework/ }).waitFor();
            }
            if (scene === "framework") {
              await page.getByRole("button", { name: /^Framework/ }).click();
              await page.getByRole("radio", { name: /^Mastra/ }).waitFor();
            }
            await styled(page);
            const drawn = await measure(page);
            expect(drawn).not.toBeNull();
            expect(drawn?.x).toBe(window.box.x);
            expect(drawn?.width).toBe(window.box.width);
            expect(drawn?.centred).toBe(true);
            expect(drawn?.inside).toBe(true);
            expect(drawn?.radius).toBe("3px");
            expect(rgba(drawn?.fill ?? "")).toEqual(rgba(FACE[theme].fill));
            expect(drawn?.ink).toBe(FACE[theme].ink);
            expect(drawn?.blur).toBe("blur(26px) saturate(1.12)");
            expect(drawn?.size).toBe("14px");
            expect(drawn?.sideways).toBe(false);
            if (WITH_ACTION.has(scene)) {
              expect(drawn?.saveFill).not.toBe("rgba(0, 0, 0, 0)");
              expect(drawn?.saveFill).toBe(drawn?.actionFill ?? "");
            }
            if (shots) {
              mkdirSync(shots, { recursive: true });
              await page.screenshot({ path: join(shots, `${at}.png`) });
            }
            if (scene === "browse") {
              // The template search is the shared search box (search-clear-guard.test.ts), drawn as
              // the maker's own field: 44 tall, and its x empties it with the cursor left in it.
              const search = page.getByRole("searchbox", {
                name: "Search templates",
              });
              const box = await page
                .locator(".mk-search")
                .evaluate((one) => one.getBoundingClientRect().height);
              expect(box).toBeGreaterThanOrEqual(44);
              await search.fill("status");
              await page.getByRole("button", { name: "Clear search" }).click();
              await expectSettled(() => search.inputValue()).toBe("");
              await expectSettled(() =>
                search.evaluate((one) => one === document.activeElement),
              ).toBe(true);
            }
            await page.close();
          }, 90_000);
        }
});
