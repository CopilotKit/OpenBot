import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Glob } from "bun";

setDefaultTimeout(15_000);

/**
 * SCARF'S HOST AND THE APP'S PIXEL ID LIVE IN ONE FILE, LOADED ONLY BEHIND THE SERVER'S `usagePixel`.
 *
 * David's line (15 Dec 2026): OpenBot Cloud and OpenBot Desktop count their loads with the usage
 * pixel; an OpenBot a company runs itself sends Scarf nothing. The app is the same build everywhere,
 * so what keeps a company's own OpenBot quiet is that nothing it runs can reach Scarf: the host and
 * the id are in app/src/lib/usage-pixel/scarf.ts alone, and that file is fetched only by the dynamic
 * import in lib/usage-pixel/index.ts, after the server said `usagePixel: true`
 * (usage-pixel-browser.test.ts proves the request side in Chromium and WebKit).
 *
 * This fails a change that names Scarf's host, its pixel parameter or the app's pixel id anywhere
 * else in what OpenBot runs (the web app, OpenBot Desktop, OpenBot Mobile, scripts, the Compose
 * files), or that imports the pixel's file by name, which would put it in what every page loads.
 */
const ROOT = join(import.meta.dir, "..", "..");
const PIXEL_FILE = "app/src/lib/usage-pixel/scarf.ts";
const LOADER = "app/src/lib/usage-pixel/index.ts";

/** Everything OpenBot runs or ships from this repository, as source. Tests and docs aside. */
const RUN = [
  "app/src/**/*.{ts,tsx,js,jsx,css,html}",
  "app/index.html",
  "app/public/**/*",
  "app/vite.config.ts",
  "desktop/src/**/*.{ts,tsx,js,jsx,html}",
  "desktop/src-tauri/src/**/*.rs",
  "desktop/src-tauri/*.{json,yml,yaml,toml}",
  "mobile/src/**/*.{ts,tsx}",
  "mobile/app/**/*.{ts,tsx}",
  "scripts/**/*.{ts,sh}",
  "*.{yml,yaml}",
  "Dockerfile*",
  ".env*.example",
];

function files(): string[] {
  const found = new Set<string>();
  for (const pattern of RUN)
    for (const path of new Glob(pattern).scanSync({ cwd: ROOT, dot: true }))
      if (!path.includes("node_modules/") && !path.includes("/generated/"))
        found.add(path);
  return [...found].sort();
}

const pixelSource = readFileSync(join(ROOT, PIXEL_FILE), "utf8");
const pixelId = /export const OPENBOT_APP_PIXEL_ID = "([^"]*)"/.exec(
  pixelSource,
)?.[1];

describe("the usage pixel's host and id", () => {
  test("the pixel's file names Scarf's pixel and the app's id", () => {
    expect(pixelSource).toContain("https://static.scarf.sh/a.png");
    expect(pixelSource).toContain('"x-pxid"');
    expect(pixelId).toBeString();
  });

  test("nothing else OpenBot runs names Scarf's host, its pixel parameter or the app's pixel id", () => {
    const all = files();
    // The globs reach what they are meant to: the app, Desktop and the pixel's own file.
    expect(all).toContain(PIXEL_FILE);
    expect(all).toContain("app/src/routes/_authed.tsx");
    expect(all.some((path) => path.startsWith("desktop/src-tauri/src/"))).toBe(
      true,
    );
    const naming = all.filter((path) => {
      if (path === PIXEL_FILE) return false;
      const text = readFileSync(join(ROOT, path), "utf8");
      return (
        /scarf\.sh/i.test(text) ||
        text.includes("x-pxid") ||
        (pixelId !== undefined && pixelId !== "" && text.includes(pixelId))
      );
    });
    expect(naming).toEqual([]);
  });

  test("only the loader brings in the pixel's file, and only with a dynamic import()", () => {
    const importing = files().filter((path) => {
      if (path === PIXEL_FILE) return false;
      const text = readFileSync(join(ROOT, path), "utf8");
      return /usage-pixel\/scarf["']|from\s+["']\.\/scarf["']/.test(text);
    });
    expect(importing).toEqual([]);
    const loader = readFileSync(join(ROOT, LOADER), "utf8");
    // The loader's one way to it: `import("./scarf")`, never a static import.
    expect(loader).toContain('import("./scarf")');
    expect(/^\s*import[^(]*["']\.\/scarf["']/m.test(loader)).toBe(false);
  });
});
