import { afterAll, describe, expect } from "bun:test";
import { ADDED, SURFACES } from "@openbot/tokens/redesign";
import type { Browser } from "playwright-core";
import { REDESIGN_PALETTE } from "../../mobile/src/redesign-palette";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { setDefaultTimeout, test } from "./renderer-crash";

// Starts a browser: 30 s, the least a browser test is given.
setDefaultTimeout(30_000);

/**
 * OpenBot Mobile can't draw `color-mix()` or `oklch()`, so the generator works each of the new
 * design's colors out to a hex for it (mobile/src/redesign-palette.ts). Here a real browser draws
 * the design's own value, and the phone's hex has to be the same color, to within one step of 255 in
 * each channel and its alpha, so every Bot and surface looks the same on the phone as on the web.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/redesign-palette-browser.test.ts
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const browsers: Browser[] = [];

afterAll(async () => {
  await Promise.all(browsers.map((browser) => browser.close()));
}, BROWSER_TEARDOWN_MS);

/** A computed color, `rgb(…)`, `rgba(…)` or `color(srgb …)`, as channels of 0–255 and an alpha. */
function channels(computed: string): number[] {
  const numbers = (computed.match(/[\d.]+/g) ?? []).map(Number);
  if (computed.startsWith("color(srgb")) {
    const [r = 0, g = 0, b = 0, alpha = 1] = numbers;
    return [r * 255, g * 255, b * 255, alpha * 255];
  }
  const [r = 0, g = 0, b = 0, alpha = 1] = numbers;
  return [r, g, b, alpha * 255];
}

function hexChannels(hex: string): number[] {
  const at = (i: number) => Number.parseInt(hex.slice(i, i + 2), 16);
  return [at(1), at(3), at(5), hex.length === 9 ? at(7) : 255];
}

describe.skipIf(!asked)("the phone's hex is the design's color", () => {
  test("every surface and added color, light and dark", async () => {
    const playwright = await import("playwright-core");
    // The CI job installs full Chromium without the headless shell.
    const browser = await playwright.chromium.launch({ channel: "chromium" });
    browsers.push(browser);
    const page = await browser.newPage();
    const off: string[] = [];
    for (const mode of ["light", "dark"] as const) {
      const palette: Record<string, string> = REDESIGN_PALETTE[mode];
      for (const [name, hex] of Object.entries(palette)) {
        const value = (SURFACES[name] ?? ADDED[name])?.[mode] as string;
        const computed = await page.evaluate((color) => {
          const probe = document.createElement("div");
          probe.style.backgroundColor = color;
          document.body.append(probe);
          const seen = getComputedStyle(probe).backgroundColor;
          probe.remove();
          return seen;
        }, value);
        const drawn = channels(computed);
        const phone = hexChannels(hex);
        if (drawn.some((v, i) => Math.abs(v - (phone[i] as number)) > 1))
          off.push(`${name} ${mode}: ${value} draws ${computed}, phone ${hex}`);
      }
    }
    expect(off).toEqual([]);
  });
});
