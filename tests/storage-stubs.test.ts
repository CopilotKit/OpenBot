/**
 * NO TEST GIVES THE PAGE A STORAGE OF ITS OWN BUT THROUGH app/tests/refused-storage.ts.
 *
 * The app reads `localStorage` and `sessionStorage` only through shared/browser-storage.ts, which
 * reads `window[kind]` and keeps memory where there is no window. app/tests/was-signed-in.test.ts and
 * invitation-link.test.ts gave `globalThis` a storage of their own in a test with no DOM: it was
 * never read, so their "refused" cases passed against memory without meeting a refusal, and their
 * "nothing is stored" case read what an earlier test had kept in that memory. It went red only when
 * the nightly shuffled run (seed 215851512) put "is true once remembered" first.
 *
 * refused-storage.ts puts a refusal on the registered DOM's `window`, where the app reads it, fails
 * loudly with no window, and tests/support/each-test-starts-clean.ts gives the window its own storage
 * back after each test. So any other way of replacing a storage property in a test fails here.
 */
import { expect, setDefaultTimeout, test } from "bun:test";
import { join, relative } from "node:path";

// It reads every test and source file of the app, OpenBot Desktop and shared code.
setDefaultTimeout(15_000);

const REPO = join(import.meta.dir, "..");

/** Where a test or its helpers can live. The Recorder extension is not part of this. */
const ROOTS = [
  "app/tests",
  "app/src",
  "app/workbench",
  "desktop/src",
  "desktop/workbench",
  "shared",
  "tests",
];

/**
 * The files allowed to replace a storage property: the helper, and the preload that undoes it. And
 * this file, whose controls below spell the shapes out.
 */
const ALLOWED = new Set([
  "app/tests/refused-storage.ts",
  "tests/support/each-test-starts-clean.ts",
  "tests/storage-stubs.test.ts",
]);

const HOLDER = "(?:globalThis|window|self|global)";
const KIND = String.raw`["'\x60](?:localStorage|sessionStorage)["'\x60]`;
const SHAPES = [
  // Object.defineProperty(globalThis, "localStorage", ...)
  new RegExp(String.raw`defineProperty\(\s*${HOLDER}\s*,\s*${KIND}`),
  // globalThis.localStorage = ..., window["sessionStorage"] = ...
  new RegExp(
    String.raw`${HOLDER}(?:\.(?:localStorage|sessionStorage)|\[\s*${KIND}\s*\])\s*=(?!=)`,
  ),
  // spyOn(globalThis, "localStorage", "get")
  new RegExp(String.raw`spyOn\(\s*${HOLDER}\s*,\s*${KIND}`),
];

/** The lines of a file that replace a storage property, as "line: text". */
function storageStubsIn(text: string): string[] {
  const found: string[] = [];
  text.split("\n").forEach((line, index) => {
    if (SHAPES.some((shape) => shape.test(line)))
      found.push(`${index + 1}: ${line.trim()}`);
  });
  return found;
}

test("no test replaces localStorage or sessionStorage but through app/tests/refused-storage.ts", async () => {
  const offences: string[] = [];
  let read = 0;
  for (const root of ROOTS) {
    const glob = new Bun.Glob("**/*.{ts,tsx}");
    for await (const file of glob.scan({ cwd: join(REPO, root) })) {
      if (file.includes("node_modules/")) continue;
      const path = relative(REPO, join(REPO, root, file));
      if (ALLOWED.has(path)) continue;
      read += 1;
      for (const line of storageStubsIn(
        await Bun.file(join(REPO, path)).text(),
      ))
        offences.push(`${path}:${line}`);
    }
  }
  expect(offences).toEqual([]);
  // And the walk reached the trees: a scan of nothing reports nothing.
  expect(read).toBeGreaterThan(500);
});

test("the shapes that stubbed storage where the app never reads it are found, and the helper's calls are not", () => {
  // As was-signed-in.test.ts and invitation-link.test.ts had them.
  expect(
    storageStubsIn(
      [
        'Object.defineProperty(globalThis, "localStorage", {',
        "  Object.defineProperty(globalThis, 'sessionStorage', {",
        "Object.defineProperty(window, `localStorage`, { get() { throw 1; } });",
        "globalThis.localStorage = fake;",
        'window["sessionStorage"] = fake;',
        'spyOn(globalThis, "localStorage", "get");',
      ].join("\n"),
    ),
  ).toHaveLength(6);
  expect(
    storageStubsIn(
      [
        'refuseStorage("localStorage", "Chrome");',
        'refuseStorageWrites("sessionStorage");',
        'window.localStorage.setItem("openbot-theme", "dark");',
        "if (globalThis.localStorage === undefined) return;",
        'const kind = "localStorage";',
      ].join("\n"),
    ),
  ).toEqual([]);
});
