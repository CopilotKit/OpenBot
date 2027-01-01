import { expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

setDefaultTimeout(15_000);

/**
 * EVERY EXPORTED OPENER IS PRESSED FROM SOMEWHERE.
 *
 * Bot settings, a whole side panel of the new design, was built, tested and fused with nothing that
 * opened it: its `openBotSettings` had no caller, and the chat heading and the rail still went to the
 * old pages. Its own tests opened it directly, so every one passed. This finds an opener like that on
 * the pull request that adds it.
 *
 * Counted: each `export function open…` (or `async function`) under app/src, outside the generated
 * API clients. Its name must appear in another file under app/src, where something calls it. One used
 * only inside its own file, or by tests, is listed below with why.
 */

const SRC = join(import.meta.dir, "..", "src");

/** Exported, and rightly used only in their own file (exported for a test, or a factory). */
const ONLY_IN_ITS_FILE: Record<string, string> = {
  openInDesktopAddress:
    "the artifact host page's own Open in OpenBot Desktop link; exported for its test",
  openFilesPanel:
    "the opener behind useOpenFilesPanel and the Files button in the same file, which are what screens call; exported for its test",
};

function sources(): Map<string, string> {
  const files = new Map<string, string>();
  for (const file of new Bun.Glob("**/*.{ts,tsx}").scanSync({ cwd: SRC })) {
    if (file.startsWith("lib/api/generated/")) continue;
    if (file.endsWith(".gen.ts")) continue;
    files.set(file, readFileSync(join(SRC, file), "utf8"));
  }
  return files;
}

test("every exported opener under app/src is called from another file, or listed with why", () => {
  const files = sources();
  const declared: { name: string; file: string }[] = [];
  for (const [file, text] of files)
    for (const match of text.matchAll(
      /export\s+(?:async\s+)?function\s+(open[A-Z]\w*)/g,
    ))
      declared.push({ name: match[1] as string, file });
  expect(declared.length).toBeGreaterThan(0);

  const uncalled = declared
    .filter(({ name, file }) => {
      const word = new RegExp(`\\b${name}\\b`);
      for (const [other, text] of files)
        if (other !== file && word.test(text)) return false;
      return true;
    })
    .map(({ name, file }) => `${name} (${file})`);

  const listed = Object.keys(ONLY_IN_ITS_FILE);
  expect(
    uncalled.filter(
      (entry) => !listed.some((name) => entry.startsWith(`${name} `)),
    ),
  ).toEqual([]);
  // A listed one that gained a caller, or went, leaves the list.
  expect(
    listed.filter(
      (name) => !uncalled.some((entry) => entry.startsWith(`${name} `)),
    ),
  ).toEqual([]);
});
