import { expect, setDefaultTimeout, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Code that drives a real browser awaits the value, `expect(await x).toBe(y)`, never
 * `await expect(x).resolves.toBe(y)` or `.rejects`.
 *
 * Our tests drive Playwright in the test's own process, and its client and server pass every
 * message to each other with `setImmediate` (playwright-core's inprocess.ts), so an object's
 * `__create__` must run before any later message that names it. In bun up to 1.4.5, `.resolves` and
 * `.rejects` waited for their promise by running the event loop inside the matcher
 * (https://github.com/oven-sh/bun/issues/45629). Started from a test that went on in the middle of a
 * batch of immediates, that inner run ran newer immediates before the rest of the batch: Playwright's
 * client got an event for an object whose `__create__` was still queued, and threw outside any test,
 * failing a run whose every test passed: "Object with guid response@... was not bound in the
 * connection" (desktop-window-sign-in.test.tsx at its `.resolves`, CI run 48915459480, attempt 3),
 * and "Cannot find object to \"previewUpdated\"" (free-runs-heads-up-layout and plan-notices-layout,
 * runs 48866454335, 48871449200, 48875327173 and 48889475918). Every file it hit used `.resolves`.
 * bun's fix (https://github.com/oven-sh/bun/pull/44833: these matchers "return a promise and never
 * spin the event loop") is on its main branch and in no release we run yet. A plain `await` waits in
 * the event loop's own turn, so the immediates keep their order.
 *
 * The files held to it: every test file and helper that names Playwright or asks for a real browser
 * (OPENBOT_APP_BROWSER), anywhere in the repository.
 */

// ci-reads: **/*.ts, **/*.tsx
// It starts git (scripts/test-timeouts.ts): well past its few hundred ms on a laptop, at least 15 s.
setDefaultTimeout(15_000);

const ROOT = join(import.meta.dir, "..");

/** Files that may name the pattern, each with why. */
const ALLOWED: Record<string, string> = {
  "scripts/browser-matchers.test.ts": "this rule's own examples",
  "tests/support/playwright-in-order.test.ts":
    "reproduces the cause with `.resolves` on purpose, and drives no browser",
};

/** A file that drives a real browser: it names Playwright, or asks for a real browser. */
const DRIVES_A_BROWSER =
  /playwright-core|from "playwright"|@playwright\/test|OPENBOT_APP_BROWSER/;

/** `expect(...).resolves` or `.rejects`: a matcher that runs the event loop inside itself. */
const WAITS_INSIDE_THE_MATCHER = /\)\s*\.\s*(resolves|rejects)\b/;

/** The source without its comments, so a comment that names the pattern is not counted. */
function code(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

/** The lines of `text` that wait inside a matcher, if it drives a real browser. */
export function waitsInsideMatchers(text: string): string[] {
  if (!DRIVES_A_BROWSER.test(text)) return [];
  return code(text)
    .split("\n")
    .filter((line) => WAITS_INSIDE_THE_MATCHER.test(line))
    .map((line) => line.trim());
}

test("no code that drives a real browser waits inside expect(...).resolves or .rejects", () => {
  const tracked = execFileSync(
    "git",
    ["ls-files", "-z", "--", "*.ts", "*.tsx"],
    { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  )
    .split("\0")
    .filter((file) => file && !(file in ALLOWED));
  const found: string[] = [];
  for (const file of tracked) {
    let text: string;
    try {
      text = readFileSync(join(ROOT, file), "utf8");
    } catch {
      continue;
    }
    for (const line of waitsInsideMatchers(text))
      found.push(`${file}: ${line}`);
  }
  expect(found).toEqual([]);
});

test("the rule finds a matcher that waits inside itself, and not a plain await", () => {
  const browser = 'import { chromium } from "playwright-core";\n';
  expect(
    waitsInsideMatchers(
      `${browser}await expect(link.getAttribute("href")).resolves.toBe("/sign");`,
    ),
  ).toHaveLength(1);
  expect(
    waitsInsideMatchers(
      `${browser}await expect(\n  page.getByRole("link").count(),\n).resolves.toBe(0);`,
    ),
  ).toHaveLength(1);
  expect(
    waitsInsideMatchers(
      `${browser}await expect(browser.newPage()).rejects.toThrow("no");`,
    ),
  ).toHaveLength(1);
  expect(
    waitsInsideMatchers(
      `${browser}expect(await link.getAttribute("href")).toBe("/sign");`,
    ),
  ).toEqual([]);
  // A comment that names it, and a file that drives no browser, are not counted.
  expect(
    waitsInsideMatchers(`${browser}// never expect(x).resolves here`),
  ).toEqual([]);
  expect(
    waitsInsideMatchers("await expect(fetchIt()).resolves.toBe(1);"),
  ).toEqual([]);
});
