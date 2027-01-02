/**
 * A PHONE TEST THAT HOLDS A COPY TO THE WEB'S NEVER SKIPS ITSELF.
 *
 * The phone's dock-order test ran its scenarios through the web's rule only where the web's file was in the tree, and
 * skipped them otherwise. When the file moved, the test went quiet and the phone's copy drifted with nothing red. So a
 * test here that loads a file from the web app or shared/ may not run on a condition: no skipIf, todoIf or if, no skip,
 * no existsSync deciding whether to load or run, and no catch that gives up quietly. If the file it checks against is
 * gone, the test fails and names it, the way a plain import does.
 */
import { expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Glob } from "bun";

setDefaultTimeout(15_000);

const TESTS = join(import.meta.dir);

/** Files under mobile/tests that read the source tree for rules of their own, rather than holding a copy to the web's. */
const NOT_PARITY = new Set(["parity-never-skips.test.ts", "web-rule-copies.test.ts"]);

/**
 * Parity tests that still skip, each with why and what ends it. The list only shrinks: an entry whose file no longer
 * skips fails, so it is taken off.
 */
const STILL_SKIPS: Readonly<Record<string, string>> = {
  "dock-order.test.ts":
    "Its web scenarios run only where the web's dock-order file is; the change that makes the phone's dock order the generated copy takes the skip out",
};

/** A test that loads a file from the web app or shared/ by a path written out in it. */
const LOADS_WEB = /["'`](?:\.\.\/)+(?:app|shared)\//;

/** The ways a test skips itself, each with what to say. */
const SKIPS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\.(?:skipIf|todoIf|if)\s*\(/, "runs on a condition (skipIf, todoIf or if)"],
  [/\b(?:test|it|describe)\.skip\s*\(/, "is skipped (.skip)"],
  [
    /\bif\s*\(\s*!?\s*existsSync\b|\bexistsSync\s*\([^)]*\)\s*(?:\?|&&|\|\|)|(?:&&|\|\||!)\s*existsSync\b/,
    "decides by existsSync whether to load or run",
  ],
  [/\bcatch\s*(?:\([^)]*\))?\s*\{\s*(?:return\b[^}]*)?\}/, "has a catch that gives up quietly"],
];

function skipsIn(text: string): string[] {
  return SKIPS.filter(([pattern]) => pattern.test(text)).map(([, said]) => said);
}

function parityTests(): Map<string, string> {
  const found = new Map<string, string>();
  for (const file of new Glob("**/*.ts").scanSync({ cwd: TESTS })) {
    if (NOT_PARITY.has(file)) continue;
    const text = readFileSync(join(TESTS, file), "utf8");
    if (LOADS_WEB.test(text)) found.set(file, text);
  }
  return found;
}

test("no phone test that holds a copy to the web's skips itself", () => {
  const problems: string[] = [];
  for (const [file, text] of parityTests()) {
    if (file in STILL_SKIPS) continue;
    for (const said of skipsIn(text)) {
      problems.push(
        `mobile/tests/${file} ${said}. Load the web or shared file outright (a plain import), so the test fails and ` +
          "names the file when it's gone, rather than skipping while the phone's copy drifts.",
      );
    }
  }
  expect(problems).toEqual([]);
});

test("every test still let skip does skip, with a reason", () => {
  const tests = parityTests();
  const stale: string[] = [];
  for (const [file, reason] of Object.entries(STILL_SKIPS)) {
    if (reason.trim().split(/\s+/).length < 4) stale.push(`${file}: say why in a sentence`);
    const text = tests.get(file);
    if (!text || skipsIn(text).length === 0) stale.push(`${file} no longer skips, so take it off STILL_SKIPS`);
  }
  expect(stale).toEqual([]);
});
