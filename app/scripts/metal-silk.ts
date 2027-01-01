/**
 * Writes the grey silk a material's orb (Marble and the metals) is drawn with, into
 * `shared/orb-silk/metal-<contrast×100>/<size>.webp`, from the silk every orb is drawn with
 * (`shared/orb-silk/<size>.webp`), then copies the whole folder into OpenBot Mobile's assets.
 *
 * The design takes a material orb's silk to grey with an SVG filter on every orb: `feColorMatrix`
 * saturate 0, then `feComponentTransfer` with each channel linear at the material's contrast as
 * slope and `(1 - contrast) / 2` as intercept (tokens/src/finish-lighting.ts), in sRGB. An SVG filter
 * is WebKit's slow path in a long list (WebKit bug 287982), so the filter runs here, once, and the
 * orb draws a picture. These are the filter's own sums, on the silk's own pixels: the luminance
 * weights SVG gives saturate 0 (0.213, 0.715, 0.072, https://www.w3.org/TR/filter-effects-1/#feColorMatrixElement),
 * on unpremultiplied colour, clamped to 0..1, its alpha untouched. The pictures are lossless WebP.
 * app/tests/metal-silk-browser.test.tsx holds an orb drawn with them to one drawn with the filter.
 *
 * It runs in Chromium, through playwright-core (the root package's own dependency), so the
 * pictures are decoded and encoded as a browser does. Run it again when the silk changes:
 *
 *   bun app/scripts/metal-silk.ts
 */

import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright-core";
import {
  SILK_CONTRASTS,
  silkIntercept,
} from "../../tokens/src/finish-lighting";
import { ORB_SILK_SIZES } from "../../shared/orb";

const SILK = join(import.meta.dir, "../../shared/orb-silk");
const PHONE_SILK = join(import.meta.dir, "../../mobile/assets/orb-silk");

/** The folder a contrast's grey silk is kept in, beside the silk: `metal-96`, `metal-118`. */
export const metalSilkFolder = (contrast: number) =>
  `metal-${Math.round(contrast * 100)}`;

if (import.meta.main) {
  const browser = await chromium.launch({
    headless: true,
    args: ["--force-color-profile=srgb"],
  });
  try {
    const page = await browser.newPage();
    await page.route("**/*", (route) => route.abort());
    await page.setContent("<!doctype html><title>metal silk</title>");
    for (const contrast of SILK_CONTRASTS) {
      const folder = join(SILK, metalSilkFolder(contrast));
      mkdirSync(folder, { recursive: true });
      for (const size of ORB_SILK_SIZES) {
        const silk = `data:image/webp;base64,${readFileSync(join(SILK, `${size}.webp`)).toString("base64")}`;
        const url = await page.evaluate(
          async ({ silk, slope, intercept }) => {
            const image = new Image();
            image.src = silk;
            await image.decode();
            const canvas = document.createElement("canvas");
            canvas.width = image.naturalWidth;
            canvas.height = image.naturalHeight;
            const context = canvas.getContext("2d", {
              colorSpace: "srgb",
              willReadFrequently: true,
            });
            if (!context) throw new Error("no 2d context");
            context.drawImage(image, 0, 0);
            const pixels = context.getImageData(
              0,
              0,
              canvas.width,
              canvas.height,
            );
            const data = pixels.data;
            for (let at = 0; at < data.length; at += 4) {
              const grey =
                (0.213 * data[at] +
                  0.715 * data[at + 1] +
                  0.072 * data[at + 2]) /
                255;
              const value = Math.round(
                Math.min(1, Math.max(0, slope * grey + intercept)) * 255,
              );
              data[at] = value;
              data[at + 1] = value;
              data[at + 2] = value;
            }
            context.putImageData(pixels, 0, 0);
            // Quality 1 is WebP's lossless encoding in Chromium.
            return canvas.toDataURL("image/webp", 1);
          },
          { silk, slope: contrast, intercept: silkIntercept(contrast) },
        );
        if (!url.startsWith("data:image/webp"))
          throw new Error("Chromium wrote no WebP");
        const path = join(folder, `${size}.webp`);
        writeFileSync(
          path,
          Buffer.from(url.slice(url.indexOf(",") + 1), "base64"),
        );
        console.log(
          `wrote shared/orb-silk/${metalSilkFolder(contrast)}/${size}.webp`,
        );
      }
    }
  } finally {
    await browser.close();
  }
  // OpenBot Mobile can't read shared/: it bundles its own copy of every silk picture, held to these
  // byte for byte by mobile/tests/orb-layers.test.ts.
  cpSync(SILK, PHONE_SILK, { recursive: true });
  console.log("copied shared/orb-silk to mobile/assets/orb-silk");
}
