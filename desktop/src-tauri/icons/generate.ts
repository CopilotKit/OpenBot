import { requireBrowserGuest } from "../../../scripts/local-browser/policy";
/**
 * Writes OpenBot Desktop's icons from the two masters beside this file, with Tauri's own icon tool.
 *
 *   bun desktop/src-tauri/icons/generate.ts
 *
 * from the repository root, after `bun install` there and in desktop/: it runs desktop's locked
 * `tauri icon`, and pads the macOS master in Chromium through the root's playwright-core.
 *
 * - `icon.png` is the app icon as the design draws it: the rounded square across the whole 1024px
 *   canvas, clear outside it. `tauri icon` scales it, unchanged, to `32x32.png`, `128x128.png`,
 *   `128x128@2x.png` and `icon.ico`: Windows and Linux add no shape and no margin of their own.
 * - macOS does: an icon there is the rounded square 824px across, 100px in from each edge of the
 *   1024px canvas, as every icon in the Dock is drawn. `icon.icns` is made from `icon.png` scaled
 *   into that square, nothing else changed. `tauri icon` copies its source as it is, so the margin
 *   is added here first.
 * - `orb.png` is the orb alone, clear around it. `tray.png`, the tray's 64px icon, is made from it,
 *   so the tray keeps the orb without the icon's square. app/scripts/web-icons.ts draws the web
 *   app's icons from it too.
 *
 * Nothing is drawn here: every size is `tauri icon`'s own resampling. README.md says where the
 * masters come from.
 */
import {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";

const icons = import.meta.dir;
const desktop = join(icons, "..", "..");
const tauri = join(desktop, "node_modules", ".bin", "tauri");

const CANVAS = 1024;
/** Apple's macOS icon grid: the icon's square, and its margin on every side. */
const MACOS_BODY = 824;
const MACOS_MARGIN = (CANVAS - MACOS_BODY) / 2;

function tauriIcon(source: string, output: string, ...args: string[]) {
  const run = Bun.spawnSync(
    [tauri, "icon", source, "--output", output, ...args],
    { cwd: desktop, stdout: "pipe", stderr: "pipe" },
  );
  if (run.exitCode !== 0)
    throw new Error(`tauri icon ${source} failed:\n${run.stderr.toString()}`);
}

/** `icon.png` scaled into the macOS grid's square, clear around it. */
async function padForMacOS(master: string, out: string) {
  const browser = await chromium.launch({
    headless: true,
    args: ["--force-color-profile=srgb"],
  });
  try {
    const page = await browser.newPage();
    await page.route("**/*", (route) => route.abort());
    await page.setContent("<!doctype html><title>icon</title>");
    const url = await page.evaluate(
      async ({ master, canvas, body, margin }) => {
        const image = new Image();
        image.src = master;
        await image.decode();
        const target = document.createElement("canvas");
        target.width = canvas;
        target.height = canvas;
        const context = target.getContext("2d");
        if (!context) throw new Error("no 2d context");
        context.imageSmoothingQuality = "high";
        context.drawImage(image, margin, margin, body, body);
        return target.toDataURL("image/png");
      },
      {
        master: `data:image/png;base64,${readFileSync(master).toString("base64")}`,
        canvas: CANVAS,
        body: MACOS_BODY,
        margin: MACOS_MARGIN,
      },
    );
    writeFileSync(out, Buffer.from(url.slice(url.indexOf(",") + 1), "base64"));
  } finally {
    await browser.close();
  }
}

if (import.meta.main) {
  requireBrowserGuest();
  const scratch = mkdtempSync(join(tmpdir(), "openbot-icons-"));
  try {
    tauriIcon(join(icons, "icon.png"), join(scratch, "app"));
    for (const file of [
      "32x32.png",
      "128x128.png",
      "128x128@2x.png",
      "icon.ico",
    ]) {
      copyFileSync(join(scratch, "app", file), join(icons, file));
      console.log(`wrote desktop/src-tauri/icons/${file}`);
    }

    await padForMacOS(join(icons, "icon.png"), join(scratch, "macos.png"));
    tauriIcon(join(scratch, "macos.png"), join(scratch, "macos"));
    copyFileSync(join(scratch, "macos", "icon.icns"), join(icons, "icon.icns"));
    console.log("wrote desktop/src-tauri/icons/icon.icns");

    tauriIcon(join(icons, "orb.png"), join(scratch, "tray"), "--png", "64");
    copyFileSync(join(scratch, "tray", "64x64.png"), join(icons, "tray.png"));
    console.log("wrote desktop/src-tauri/icons/tray.png");
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
