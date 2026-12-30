import { afterAll, describe, expect } from "bun:test";
import { readFileSync } from "node:fs";
import type { Browser, BrowserType, Page } from "playwright-core";
import { renderToStaticMarkup } from "react-dom/server";
import { OpenBotOrb } from "../src/components/agents/openbot-orb";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { setDefaultTimeout, test } from "./renderer-crash";

// It launches a browser (scripts/test-timeouts.ts): at least 30 s, Playwright's own test default.
setDefaultTimeout(30_000);

/**
 * OpenBot's orb at the top of the strip looks the same at any zoom.
 *
 * Reported on OpenBot Desktop: zoomed in, the orb at the top left went pale and soft, with a lilac
 * ring, beside Bot orbs that stayed crisp. A Mac's WKWebView zooms the way a browser does: at 200% on
 * a Retina screen the page has a device pixel ratio of 4, not 2. The orb laid a pattern of dots over
 * its colours, and on an orb this small each dot was 0.11px across, in a 0.22px tile, finer than a
 * pixel at any ratio a screen has. A browser draws a tile that fine as whole pixels or not at all, so
 * at a ratio of 2 the dots drew nothing, and at 3 or 4 they drew a solid film of the orb's pale ground
 * over it. OpenBot's orb is the designers' now (`OpenBotOrb`), with no dots, and it is held to the
 * same rule.
 *
 * Rendered in a real browser, because how a pattern is drawn at each ratio is the browser's to
 * decide. The orb is the strip's own (`HomeOrb` in section-strip.tsx: 28px), held still so every
 * shot draws the same frame, at each ratio Desktop's zoom steps give a Retina screen (110% is 2.2,
 * 125% is 2.5, up to 200% at 4), and a ratio of 1 for a screen that isn't Retina. Each shot is
 * compared with the shot at 2, 100% on a Retina screen.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/openbot-orb-zoom.test.tsx
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((engine) => engine.trim())
  .filter((engine) => engine === "chromium" || engine === "webkit");

/** The strip's orb, and the orbs the other small places draw (onboarding's and a new chat's 24px). */
const SIZES = [28, 24] as const;
/** OpenBot Desktop's zoom steps (desktop/src-tauri/src/zoom.rs) on a Retina screen: 110% to 200%. */
const RATIOS = [1, 2.2, 2.5, 3, 3.5, 4] as const;
/** How far the orb's average colour may move from the shot at 2, per channel, out of 255. */
const SAME = 6;

const PAGE_PADDING = 16;

function markup(size: number): string {
  // The silk picture is a file the page can't reach under `bun test`: inlined, as Vite inlines it.
  return renderToStaticMarkup(
    <div style={{ padding: PAGE_PADDING }}>
      <OpenBotOrb size={`${size}px`} still />
    </div>,
  ).replace(
    /href="([^"]+\.webp)"/,
    (_, path: string) =>
      `href="data:image/webp;base64,${readFileSync(path).toString("base64")}"`,
  );
}

const browsers: [string, Browser][] = [];
if (asked) {
  const { chromium, webkit } = await import("playwright-core");
  for (const engine of engines)
    browsers.push([
      engine,
      engine === "webkit"
        ? await (webkit as BrowserType).launch()
        : // The CI job installs full Chromium without the headless shell.
          await chromium.launch({ channel: "chromium" }),
    ]);
}

afterAll(async () => {
  for (const [, browser] of browsers) await browser.close();
}, BROWSER_TEARDOWN_MS);

/** The orb drawn at this device pixel ratio, as a PNG of its own box. */
async function shot(
  browser: Browser,
  size: number,
  ratio: number,
): Promise<Buffer> {
  const page = await browser.newPage({
    viewport: {
      width: size + PAGE_PADDING * 2,
      height: size + PAGE_PADDING * 2,
    },
    deviceScaleFactor: ratio,
    reducedMotion: "reduce",
  });
  await page.setContent(
    `<!doctype html><html><body style="margin:0;background:#eef0f4">${markup(size)}</body></html>`,
  );
  await page.locator("[data-orb=openbot]").waitFor();
  const png = await page.screenshot({
    clip: { x: PAGE_PADDING, y: PAGE_PADDING, width: size, height: size },
    animations: "disabled",
  });
  await page.close();
  return png;
}

/**
 * The average colour inside the orb's disc (its edge left out), each shot scaled to the same grid,
 * read by a browser's canvas.
 */
async function average(page: Page, png: Buffer): Promise<number[]> {
  return page.evaluate(
    async (src) => {
      const image = new Image();
      await new Promise((resolve, reject) => {
        image.onload = resolve;
        image.onerror = reject;
        image.src = src;
      });
      const grid = 64;
      const canvas = document.createElement("canvas");
      canvas.width = grid;
      canvas.height = grid;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("no 2d canvas");
      context.imageSmoothingQuality = "high";
      context.drawImage(image, 0, 0, grid, grid);
      const { data } = context.getImageData(0, 0, grid, grid);
      const sum = [0, 0, 0];
      let count = 0;
      for (let y = 0; y < grid; y++)
        for (let x = 0; x < grid; x++) {
          const dx = x + 0.5 - grid / 2;
          const dy = y + 0.5 - grid / 2;
          if (dx * dx + dy * dy > (grid / 2 - 6) ** 2) continue;
          const at = (y * grid + x) * 4;
          for (let channel = 0; channel < 3; channel++)
            sum[channel] += data[at + channel];
          count++;
        }
      return sum.map((value) => Math.round(value / count));
    },
    `data:image/png;base64,${png.toString("base64")}`,
  );
}

describe.skipIf(!asked)("OpenBot's orb at any zoom", () => {
  for (const [engine, browser] of browsers)
    for (const size of SIZES)
      test(`${engine}: a ${size}px orb is the same colour at every device pixel ratio`, async () => {
        const reader = await browser.newPage();
        const atTwo = await average(reader, await shot(browser, size, 2));
        const moved: Record<string, number> = {};
        for (const ratio of RATIOS) {
          const here = await average(reader, await shot(browser, size, ratio));
          moved[`ratio ${ratio}`] = Math.max(
            ...here.map((value, channel) => Math.abs(value - atTwo[channel])),
          );
        }
        await reader.close();
        // Every ratio whose orb moved further than that from the one at 2, and by how much.
        expect(
          Object.entries(moved).filter(([, distance]) => distance > SAME),
        ).toEqual([]);
      });
});
