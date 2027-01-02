import { afterAll, beforeAll, describe, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { ORB_SILK_SIZES } from "@openbot/shared/orb";
import { silkIntercept } from "@openbot/tokens/finish-lighting";
import { FINISHES } from "@openbot/tokens/finishes";
import type { Browser } from "playwright-core";
import { renderToStaticMarkup } from "react-dom/server";
import { FinishOrbArt } from "../src/components/agents/bot-orb";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { test } from "./renderer-crash";

/**
 * A METAL ORB DRAWN WITH ITS GREY SILK LOOKS AS IT DOES WITH THE DESIGN'S FILTER.
 *
 * The design takes a material orb's silk (Marble and the metals) to grey with an SVG filter on every
 * orb: `feColorMatrix` saturate 0, then each channel linear at the material's contrast. An SVG
 * filter is WebKit's slow path in a long list, so the app draws the silk through that filter once,
 * ahead of time (app/scripts/metal-silk.ts), and each orb draws a picture. This holds the two to the
 * same pixels: every material, light and dark, at each silk size, drawn by the app's own orb, and
 * again with the design's filter on the original silk, as the design writes it (a soft-light group
 * round the filtered silk). Screenshots in a real Chromium, compared pixel by pixel.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/metal-silk-browser.test.tsx
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";

/**
 * Largest difference in any one channel of any pixel, of 255. The two differ only in where the
 * picture is resampled (before the grey or after), which moves a pixel by up to 7 of 255.
 */
const MAX_CHANNEL = 10;
/** Mean difference over every channel of every pixel, of 255: 0.27 at most, measured. */
const MEAN_CHANNEL = 0.5;

const MATERIALS = FINISHES.filter((finish) => finish.finish);

/** A picture the drawing names, as the page loads it: inline, since the page has no server. */
function inlined(markup: string): string {
  return markup.replace(/href="([^"]+\.webp)"/g, (_, path: string) => {
    const file = path.replace(/^file:\/\//, "");
    return `href="data:image/webp;base64,${readFileSync(file).toString("base64")}"`;
  });
}

/** The same orb with the design's filter on the original silk, as the design draws it. */
function filtered(markup: string, contrast: number): string {
  const slope = contrast;
  const intercept = silkIntercept(contrast);
  const filter = `<filter id="designgray" color-interpolation-filters="sRGB" x="0" y="0" width="100%" height="100%"><feColorMatrix type="saturate" values="0"/><feComponentTransfer>${["R", "G", "B"].map((k) => `<feFunc${k} type="linear" slope="${slope}" intercept="${intercept}"/>`).join("")}</feComponentTransfer></filter>`;
  return markup
    .replace("</defs>", `${filter}</defs>`)
    .replace(/orb-silk\/metal-\d+\//, "orb-silk/")
    .replace(
      /<image([^>]*?) style="mix-blend-mode:soft-light"([^>]*)>(<\/image>)?/,
      (_, before: string, after: string) =>
        `<g style="mix-blend-mode:soft-light"><image${before} filter="url(#designgray)"${after}></image></g>`,
    );
}

/** The drawing with ids of its own: its clip's id names the prefix every id in it shares. */
function ownIds(markup: string, own: string): string {
  const prefix = /<clipPath id="([^"]+)c"/.exec(markup)?.[1];
  if (!prefix) throw new Error("a drawing with no clip");
  return markup
    .replaceAll(prefix, `${prefix}${own}`)
    .replaceAll("designgray", `designgray${own}`);
}

type Pair = {
  key: string;
  size: number;
  ours: string;
  design: string;
  /** The orb with its silk left in colour: what the grey is there to stop. */
  colour: string;
};

function pairs(): Pair[] {
  const out: Pair[] = [];
  for (const finish of MATERIALS)
    for (const dark of [false, true])
      for (const size of ORB_SILK_SIZES) {
        const markup = renderToStaticMarkup(
          <FinishOrbArt
            dark={dark}
            finish={finish}
            size={size}
            tilt={finish.tilt}
          />,
        );
        const contrast = /metal-(\d+)\//.exec(markup)?.[1];
        if (!contrast) throw new Error(`${finish.name} drew no grey silk`);
        out.push({
          key: `${finish.name} ${dark ? "dark" : "light"} ${size}px`,
          size,
          ours: inlined(markup),
          design: inlined(filtered(markup, Number(contrast) / 100)),
          colour: inlined(markup.replace(/orb-silk\/metal-\d+\//, "orb-silk/")),
        });
      }
  return out;
}

let browser: Browser | undefined;

beforeAll(async () => {
  if (!asked) return;
  const { chromium } = await import("playwright-core");
  // The CI job installs full Chromium without the headless shell.
  browser = await chromium.launch({ channel: "chromium" });
});

afterAll(async () => {
  await browser?.close();
}, BROWSER_TEARDOWN_MS);

describe.skipIf(!asked)("a metal orb's grey silk", () => {
  test("matches the design's filter, every material, light and dark, at every silk size", async () => {
    if (!browser) throw new Error("no browser");
    const all = pairs();
    const tab = await browser.newPage({
      viewport: { width: 1200, height: 800 },
      deviceScaleFactor: 2,
    });
    try {
      const cell = (id: string, size: number, svg: string) =>
        `<div id="${id}" style="width:${size}px;height:${size}px;background:#808080">${svg}</div>`;
      // Each drawing names its gradients and clip by its own ids: one apiece on the page, so no
      // drawing paints with another's. The page's load waits for every picture in it.
      await tab.setContent(
        `<!doctype html><html><style>body{margin:0}body>div{position:absolute;left:0;top:0;visibility:hidden}body>div.current{visibility:visible}</style><body>${all
          .map(
            (pair, at) =>
              cell(`o${at}`, pair.size, ownIds(pair.ours, `o${at}`)) +
              cell(`d${at}`, pair.size, ownIds(pair.design, `d${at}`)) +
              cell(`c${at}`, pair.size, ownIds(pair.colour, `c${at}`)),
          )
          .join("")}</body></html>`,
        { waitUntil: "load" },
      );
      // Compare at the same screen coordinates. On Linux Chromium an identical
      // 32px drawing moved across the row differed by 33 at its circular edge.
      // At the same origin the two methods differed by 4. Keep both limits.
      const shot = async (id: string) => {
        const cell = tab.locator(`#${id}`);
        await cell.evaluate((element) => {
          document.querySelector(".current")?.classList.remove("current");
          element.classList.add("current");
        });
        return (await cell.screenshot()).toString("base64");
      };
      const difference = (a: string, b: string) =>
        tab.evaluate(
          async ([a, b]) => {
            const pixels = async (base64: string) => {
              const image = new Image();
              image.src = `data:image/png;base64,${base64}`;
              await image.decode();
              const canvas = document.createElement("canvas");
              canvas.width = image.naturalWidth;
              canvas.height = image.naturalHeight;
              const context = canvas.getContext("2d");
              if (!context) throw new Error("no 2d context");
              context.drawImage(image, 0, 0);
              return context.getImageData(0, 0, canvas.width, canvas.height)
                .data;
            };
            const [x, y] = await Promise.all([pixels(a), pixels(b)]);
            let max = 0;
            let sum = 0;
            for (let i = 0; i < x.length; i++) {
              const diff = Math.abs(x[i] - y[i]);
              max = Math.max(max, diff);
              sum += diff;
            }
            return { max, mean: sum / x.length };
          },
          [a, b] as const,
        );
      for (const [at, pair] of all.entries()) {
        const design = await shot(`d${at}`);
        const { max, mean } = await difference(await shot(`o${at}`), design);
        expect({
          key: pair.key,
          close: max <= MAX_CHANNEL && mean <= MEAN_CHANNEL,
          max,
          mean,
        }).toEqual({ key: pair.key, close: true, max, mean });
        // The comparison sees what the grey is for: the same orb with its silk left in colour is
        // told apart from the design's.
        const colour = await difference(await shot(`c${at}`), design);
        expect({ key: pair.key, seen: colour.max > MAX_CHANNEL }).toEqual({
          key: pair.key,
          seen: true,
        });
      }
    } finally {
      await tab.close();
    }
  }, 120_000);
});
