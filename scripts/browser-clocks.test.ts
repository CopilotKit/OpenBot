import { expect, setDefaultTimeout, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { shortClocks } from "./browser-clocks";

/**
 * No Playwright wait in code that drives a real browser has a clock shorter than its test's, unless
 * a `// clock:` comment above it says why (browser-clocks.ts says why).
 */

// ci-reads: **/*.ts, **/*.tsx
// It starts git and parses every browser file (scripts/test-timeouts.ts): at least 15 s.
setDefaultTimeout(30_000);

const ROOT = join(import.meta.dir, "..");

/** A file that drives a real browser: it names Playwright, or asks for a real browser. */
const DRIVES_A_BROWSER =
  /playwright-core|from "playwright"|@playwright\/test|OPENBOT_APP_BROWSER/;

/** Each unexplained short clock in `text`, as `line method ms`. */
function unexplained(file: string, text: string): string[] {
  if (!DRIVES_A_BROWSER.test(text)) return [];
  return shortClocks(file, text)
    .filter((clock) => !clock.explained)
    .map((clock) => `${file}:${clock.line} ${clock.method} ${clock.ms}`);
}

test("no Playwright wait in browser code has a clock shorter than its test's, unless it says why", () => {
  const tracked = execFileSync(
    "git",
    ["ls-files", "-z", "--", "*.ts", "*.tsx"],
    { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  )
    .split("\0")
    .filter((file) => file && !file.startsWith("scripts/browser-clocks"));
  const found: string[] = [];
  for (const file of tracked) {
    let text: string;
    try {
      text = readFileSync(join(ROOT, file), "utf8");
    } catch {
      continue;
    }
    found.push(...unexplained(file, text));
  }
  expect(found).toEqual([]);
});

test("the rule, on the shapes it meets", () => {
  const browser = `import { chromium } from "playwright-core";\n`;
  const at = (body: string) =>
    shortClocks("x.test.ts", browser + body).map((clock) => ({
      ms: clock.ms,
      explained: clock.explained,
      probing: clock.probing,
    }));
  // A wait with its own short clock.
  expect(
    at(`await page.getByText("full").waitFor({ timeout: 5_000 });`),
  ).toEqual([{ ms: 5000, explained: false, probing: false }]);
  expect(at(`await page.waitForURL(url, { timeout: 3_000 });`)).toEqual([
    { ms: 3000, explained: false, probing: false },
  ]);
  // Behind a name of the file's own, it counts the same.
  expect(
    at(
      `const AT_ONCE_MS = 1_000;\nawait locator.waitFor({ timeout: AT_ONCE_MS });`,
    ),
  ).toEqual([{ ms: 1000, explained: false, probing: false }]);
  // As long as the test's, none, or no number: not a clock of its own.
  expect(at(`await locator.waitFor({ timeout: 15_000 });`)).toEqual([]);
  expect(at(`await locator.waitFor({ timeout: 0 });`)).toEqual([]);
  expect(at(`await locator.waitFor({ state: "hidden" });`)).toEqual([]);
  expect(at(`await locator.waitFor({ timeout: fromElsewhere });`)).toEqual([]);
  // A look for something that may not come, and one that says why.
  expect(
    at(`await locator.waitFor({ timeout: 2_000 }).catch(() => undefined);`),
  ).toEqual([{ ms: 2000, explained: false, probing: true }]);
  expect(
    at(
      `// clock: a look for something that may not come.\nawait locator.waitFor({ timeout: 2_000 }).catch(() => undefined);`,
    ),
  ).toEqual([{ ms: 2000, explained: true, probing: true }]);
  // A catch that throws again is a wait with a better message, not a look.
  expect(
    at(
      `await locator.waitFor({ timeout: 2_000 }).catch((error) => { console.error(1); throw error; });`,
    ),
  ).toEqual([{ ms: 2000, explained: false, probing: false }]);
  expect(
    at(
      `try { await locator.waitFor({ timeout: 2_000 }); } catch (error) { throw new Error("more", { cause: error }); }`,
    ),
  ).toEqual([{ ms: 2000, explained: false, probing: false }]);
  // Not Playwright's: a server's own timeout option.
  expect(at(`Bun.serve({ idleTimeout: 1, fetch, timeout: 1_000 });`)).toEqual(
    [],
  );
});
