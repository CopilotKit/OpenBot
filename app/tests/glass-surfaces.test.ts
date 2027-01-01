import { afterAll, beforeAll, describe, expect } from "bun:test";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
} from "node:fs";
import { dirname, join, relative } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { browserBuild } from "./browser-bundle";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";

/**
 * THE NEW DESIGN'S GLASS READS, AND A DIALOG DIMS THE PAGE BEHIND IT, IN EVERY BROWSER.
 *
 * Share (the artifact's dialog) drew its glass desk as 79% of `--glass-base` with nothing under it
 * where the blur isn't drawn: in WebKit the page's words read through the dialog, and the dialog's
 * dim was the old faint 10% black, not the design's `--backdrop`. The design's own glass face
 * (prototype `--glassFace`) is see-through only where the browser blurs, and solid for a person who
 * asks for less transparency or more contrast; the search menu and the phone's Back cue each wrote
 * that by hand, the artifact desk didn't. Now every glass surface draws with `var(--glass-face)`
 * (components/ui/glass.css), written once.
 *
 * Two checks. Always: no stylesheet writes see-through glass outside an `@supports` that asks for
 * the blur (glass.css writes the face that way; OpenDuet's own glass is written that way). In a real
 * browser (Chromium and WebKit), with the production build's stylesheet: Share's dim is the design's
 * `--backdrop`, its desk is see-through only with a blur on it, and solid with more contrast.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/glass-surfaces.test.ts
 *
 * Chromium by default. With OPENBOT_APP_SHOTS=<dir> each case is saved as share-<engine>-<case>.png.
 * Playwright's WebKit reports and computes `backdrop-filter` but its screenshots don't draw the blur
 * (a snapshot skips GPU filter effects, WebKit bug 221662), which is how the staging shot showed the
 * page through Share. So in both engines this reads what the browser computes, never pixels: the
 * face's blur and its alpha. A WebKit shot still shows the glass unblurred; Safari draws the blur.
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
const SRC = join(APP, "src");
const ORIGIN = "http://openbot.test";
/** The moment the page is drawn at, on its own clock (browser-clock-pinned.test.ts says why). */
const DRAWN_AT = "2026-12-10T12:00:00Z";
const WINDOW = { width: 1440, height: 900 };

/** The design's dim behind its desk: prototype `#desk::backdrop{background:#0b0c132b}`. */
const BACKDROP_ALPHA = 0x2b / 255;
/** Below this, a face with nothing blurred behind it lets the page's words read through. */
const READABLE = 0.9;

/** Every stylesheet under app/src, as a path from there. */
function stylesheets(dir = SRC): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return stylesheets(path);
    return name.endsWith(".css") ? [relative(SRC, path)] : [];
  });
}

/**
 * Every see-through mix of `--glass-base` (under READABLE) a stylesheet draws with where nothing
 * says the browser blurs: not inside an `@supports` that asks for `backdrop-filter`. A custom
 * property that only names one (OpenDuet's `--openduet-glass`, drawn under its own `@supports`) is
 * not drawn where it is written.
 */
function unguardedGlass(css: string): string[] {
  const source = css.replace(/\/\*[\s\S]*?\*\//g, "");
  // A share written as a number under READABLE, or as a variable, which may be anything.
  const mixes = [
    ...source.matchAll(
      /color-mix\(\s*in\s+\w+\s*,\s*var\(--glass-base\)\s+([^,]+?)\s*,\s*transparent\s*\)/g,
    ),
  ].filter((match) => {
    const share = (match[1] ?? "").match(/^([\d.]+)%$/);
    return !share || Number(share[1]) / 100 < READABLE;
  });
  return mixes
    .filter((match) => {
      // The blocks this mix sits in, outermost first, each by the text before its `{`.
      const open: string[] = [];
      let prelude = "";
      for (const char of source.slice(0, match.index)) {
        if (char === "{") {
          open.push(prelude);
          prelude = "";
        } else if (char === "}") {
          open.pop();
          prelude = "";
        } else if (char === ";") prelude = "";
        else prelude += char;
      }
      // A custom property only names the colour; it is drawn where it is used, guarded there.
      if (prelude.trim().startsWith("--")) return false;
      return !open.some(
        (block) =>
          block.trim().startsWith("@supports") &&
          block.includes("backdrop-filter"),
      );
    })
    .map((match) => (match[1] ?? "").trim());
}

describe("the glass face", () => {
  test("the rule reads a see-through glass with no blur asked for, and not one with", () => {
    expect(
      unguardedGlass(`
        .a { background: color-mix(in srgb, var(--glass-base) 79%, transparent); }
        .b { background: var(--glass-face); }
        .c { background: color-mix(in srgb, var(--glass-base) 96%, transparent); }
        .e { background: color-mix(in srgb, var(--glass-base) var(--share), transparent); }
        .f { --named: color-mix(in srgb, var(--glass-base) 80%, transparent); }
        @supports (backdrop-filter: blur(1px)) {
          .d { background: color-mix(in oklab, var(--glass-base) 80%, transparent); }
        }
      `),
    ).toEqual(["79%", "var(--share)"]);
  });

  test("no stylesheet draws see-through glass where the browser may not blur", () => {
    const bare = stylesheets().flatMap((file) =>
      unguardedGlass(readFileSync(join(SRC, file), "utf8")).map(
        (share) => `${file}: ${share}`,
      ),
    );
    expect(bare).toEqual([]);
  });
});

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "glass-surfaces.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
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
  const entry = pkg.exports?.[`.${id.slice(name.length)}`];
  const file =
    typeof entry === "string"
      ? entry
      : (entry?.style ?? entry?.default ?? pkg.main ?? "index.css");
  return join(dir, file);
}

/** The app's stylesheet as its production build writes it: Tailwind's build, then its optimiser. */
async function stylesheet(): Promise<string> {
  const words = new Set<string>();
  for await (const file of new Bun.Glob("**/*.{ts,tsx}").scan(SRC))
    for (const word of readFileSync(join(SRC, file), "utf8").split(/[\s"`]+/))
      if (word) words.add(word);
  const tailwind = dirname(Bun.resolveSync("tailwindcss/package.json", APP));
  const entry = join(SRC, "styles.css");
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
  const plugin = dirname(
    Bun.resolveSync("@tailwindcss/vite/package.json", APP),
  );
  const { optimize } = await import(
    Bun.resolveSync("@tailwindcss/node", plugin)
  );
  return optimize(compiler.build([...words]), { minify: true }).code;
}

const browsers = new Map<string, Browser>();
let script: string;
let css: string;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  css = await stylesheet();
  const playwright = await import("playwright-core");
  for (const engine of engines) {
    const type: BrowserType = playwright[engine];
    browsers.set(
      engine,
      await type.launch(engine === "chromium" ? { channel: "chromium" } : {}),
    );
  }
}, 120_000);

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
}, BROWSER_TEARDOWN_MS);

type Case = {
  theme: "light" | "dark";
  contrast: "no-preference" | "more";
  marked?: boolean;
};

async function open(engine: string, { theme, contrast }: Case): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: WINDOW,
    colorScheme: theme,
    contrast,
    reducedMotion: "reduce",
  });
  await page.clock.setFixedTime(DRAWN_AT);
  page.on("pageerror", (error) => console.error(error));
  await page.route(`${ORIGIN}/**`, async (route) => {
    const at = new URL(route.request().url()).pathname;
    if (at === "/screens.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="/screens.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/`);
  await page.getByRole("dialog").waitFor();
  await page.addStyleTag({ content: css });
  await still(page);
  return page;
}

/** What the browser computes for the dim and the desk, each colour's alpha read off it. */
function drawn(page: Page) {
  return page.evaluate(() => {
    const alpha = (colour: string) => {
      const slash = colour.match(/\/\s*([\d.]+)(%?)\s*\)$/);
      if (slash) return Number(slash[1]) / (slash[2] ? 100 : 1);
      const rgba = colour.match(/^rgba\([^,]+,[^,]+,[^,]+,\s*([\d.]+)\s*\)$/);
      if (rgba) return Number(rgba[1]);
      return colour === "transparent" ? 0 : 1;
    };
    const overlay = document.querySelector('[data-slot="dialog-overlay"]');
    const desk = document.querySelector('[data-slot="dialog-content"]');
    if (!overlay || !desk) throw new Error("no dialog drawn");
    const face = getComputedStyle(desk);
    const blur =
      face.backdropFilter ||
      face.getPropertyValue("-webkit-backdrop-filter") ||
      "none";
    return {
      dim: alpha(getComputedStyle(overlay).backgroundColor),
      face: alpha(face.backgroundColor),
      blur,
      blurs:
        CSS.supports("backdrop-filter", "blur(1px)") ||
        CSS.supports("-webkit-backdrop-filter", "blur(1px)"),
      prefixed: face.getPropertyValue("-webkit-backdrop-filter"),
    };
  });
}

const CASES: Case[] = [
  { theme: "light", contrast: "no-preference" },
  { theme: "dark", contrast: "no-preference" },
  { theme: "light", contrast: "more" },
  // OpenBot Desktop marks the page from the Mac's Reduce transparency, which Safari doesn't expose.
  { theme: "light", contrast: "no-preference", marked: true },
];

describe.skipIf(!asked)("Share over a page, in the new design", () => {
  for (const engine of engines)
    for (const one of CASES)
      test(`in ${engine}, ${one.theme}, contrast ${one.contrast}${one.marked ? ", reduce transparency" : ""}`, async () => {
        const page = await open(engine, one);
        try {
          if (one.marked) {
            await page.evaluate(() =>
              document.documentElement.setAttribute(
                "data-reduce-transparency",
                "",
              ),
            );
            await still(page);
          }
          if (shots) {
            mkdirSync(shots, { recursive: true });
            await page.screenshot({
              path: join(
                shots,
                `share-${engine}-${one.theme}-${one.contrast}${one.marked ? "-reduced" : ""}.png`,
              ),
            });
          }
          const seen = await drawn(page);
          // The page behind dims with the design's --backdrop, not the old faint black.
          expect(seen.dim).toBeCloseTo(BACKDROP_ALPHA, 2);
          if (one.contrast === "more" || one.marked) {
            // Asked for more contrast or less transparency: a solid desk.
            expect(seen.face).toBe(1);
          } else if (seen.face < 1) {
            // See-through only where the browser blurs, and only with a blur on it.
            expect(seen.blurs).toBe(true);
            expect(seen.blur).toContain("blur(");
          }
          // The design's 79% (light) and 80% (dark) wherever the blur is drawn, Safari included;
          // solid where it isn't.
          if (one.contrast === "no-preference" && !one.marked) {
            const expected = !seen.blurs
              ? 1
              : one.theme === "dark"
                ? 0.8
                : 0.79;
            expect(seen.face).toBeCloseTo(expected, 2);
          }
          // In WebKit the blur reaches the face through Safari's own prefixed property too, the only
          // one Safari before 18 reads.
          if (engine === "webkit" && seen.face < 1)
            expect(seen.prefixed).toContain("blur(");
        } finally {
          await page.close();
        }
      }, 60_000);
});
