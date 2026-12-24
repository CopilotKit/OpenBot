import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

// It reads a directory tree (scripts/test-timeouts.ts): bun's 5 s default is too close.
setDefaultTimeout(15_000);

/**
 * EVERY DOWNLOAD THE APP STARTS ITSELF GOES THROUGH `saveFile`.
 *
 * A Download in this app is a link with `download` on it, and one listener on the document
 * (`lib/downloads.ts`) routes each press: the browser's own download, the share sheet on an iPhone
 * or iPad, OpenBot Desktop's Downloads. A link drawn in the page (a card's Download, a link in a
 * Bot's words, Streamdown's) reaches it on its own. A link the code makes and presses itself does
 * only when it is in the document when pressed, and is kept by its address while it is read:
 * the diff's Download made a link it never added to the page, which no listener ever heard
 * (found while fixing OpenBot Desktop's downloads on 2026-12-15). So the code makes none: it calls
 * `saveFile`, and this test fails on a download link made anywhere else.
 */

const SRC = join(import.meta.dir, "..", "src");
const HELPER = join("lib", "downloads.ts");

/** Every source file under app/src, but the generated ones. */
function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory())
      return entry.name === "generated" ? [] : sources(path);
    return /\.(ts|tsx)$/.test(entry.name) && !/\.gen\.ts$/.test(entry.name)
      ? [path]
      : [];
  });
}

/** How code makes a download link of its own: names one, or marks one. */
const MAKES_A_DOWNLOAD = [
  /\.download\s*=(?!=)/,
  /setAttribute\(\s*["'`]download["'`]/,
  /createElement\(\s*["'`]a["'`]\s*\)/,
];

describe("downloads", () => {
  test("only the shared helper makes and presses a download link", () => {
    const makers = sources(SRC)
      .filter((path) => relative(SRC, path) !== HELPER)
      .flatMap((path) =>
        readFileSync(path, "utf8")
          .split("\n")
          .flatMap((line, index) =>
            MAKES_A_DOWNLOAD.some((pattern) => pattern.test(line))
              ? [`${relative(SRC, path).split(sep).join("/")}:${index + 1}`]
              : [],
          ),
      );
    expect(makers).toEqual([]);
  });

  test("the helper is the one the app's root and the artifacts host mount", () => {
    const root = readFileSync(join(SRC, "routes", "__root.tsx"), "utf8");
    const host = readFileSync(join(SRC, "artifacts-host", "boot.tsx"), "utf8");
    expect(root).toMatch(/\buseDownloads\(\)/);
    expect(host).toMatch(/<Downloads \/>/);
  });
});
