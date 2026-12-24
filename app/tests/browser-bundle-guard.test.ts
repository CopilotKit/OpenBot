import { expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

setDefaultTimeout(15_000);

/**
 * Every real-browser test bundles its page with `browserBuild` (app/tests/browser-bundle.ts), split
 * as the app's build is, never with a bare `Bun.build` that writes every lazily loaded library into
 * each page: that put a median of 31.5 MB on every page load and cost main's real-browser shards
 * runner minutes on every run (15 December 2026).
 *
 * The files below keep `Bun.build`, each for its reason. The list only shrinks: one that no longer
 * calls `Bun.build` fails here until it comes off.
 */
const KEEPS_BUN_BUILD: Record<string, string> = {
  "settings-tool-card-bundles.test.ts":
    "not a page: it splits the cards itself and reads what the entry point loads",
  "artifact-print-browser.test.ts":
    "its page answers every address itself (`**/*`), the bundle's origin included",
  "stay-signed-in-browser.test.tsx":
    "it takes the page offline, where a chunk asked for after could not load",
  "app-error-reporting-browser.test.ts":
    "its page carries the app's own Content-Security-Policy, as index.html writes it, which it tests",
  "trusted-types.test.ts":
    "its page carries the app's own Content-Security-Policy, which it tests, and it builds a classic script (`iife`)",
  "artifact-bridge-browser.test.ts":
    "it builds the artifact page runtime as one classic script (`iife`), inlined in a sandboxed page",
  "artifact-collab-browser.test.tsx":
    "it builds the artifact page runtime as one classic script (`iife`), inlined in a sandboxed page",
  "artifact-page-present-browser.test.ts":
    "it builds the artifact page runtime as one classic script (`iife`), inlined in a sandboxed page",
  "artifact-page-stays-in-frame-browser.test.ts":
    "it builds the artifact page runtime as one classic script (`iife`), inlined in a sandboxed page",
  "bot-page-focus-browser.test.tsx":
    "it builds the artifact page runtime as one classic script (`iife`), inlined in a sandboxed page",
  "artifact-page-storage-browser.test.ts":
    "it builds the artifact page runtime as one classic script (`iife`), inlined in a sandboxed page",
};

const DIR = import.meta.dir;
const files = readdirSync(DIR).filter((name) => /\.tsx?$/.test(name));
const source = (name: string) => readFileSync(join(DIR, name), "utf8");

test("every browser test bundles its page with browserBuild, split as the app's build is", () => {
  const bare = files.filter(
    (name) =>
      name !== "browser-bundle.ts" &&
      name !== "browser-bundle-guard.test.ts" &&
      !(name in KEEPS_BUN_BUILD) &&
      source(name).includes("Bun.build("),
  );
  expect(bare).toEqual([]);
});

test("every file kept on Bun.build still calls it", () => {
  const gone = Object.keys(KEEPS_BUN_BUILD).filter(
    (name) => !files.includes(name) || !source(name).includes("Bun.build("),
  );
  expect(gone).toEqual([]);
});
