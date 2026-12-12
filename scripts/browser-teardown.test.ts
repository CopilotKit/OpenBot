import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { BROWSER_TEARDOWN_MS } from "../app/tests/browser-teardown";
import { bounded, testFiles, unbounded } from "./browser-teardown";

// It reads a directory tree, which grows with the repository (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

const ROOT = join(import.meta.dir, "..");

/**
 * Every afterAll in the app's and the extension's tests that closes something gives it a minute,
 * not the run's 5 s: closing WebKit on a loaded runner took longer and failed CI run 48636293759,
 * whose every test had passed. A new browser test that closes its browser in a bare afterAll fails
 * here, with the command that bounds it.
 */
describe("a test file's teardown has a minute to close its browsers", () => {
  test("every afterAll that closes something in app/ and extension/ tests gives BROWSER_TEARDOWN_MS", () => {
    const files = testFiles();
    expect(files.length).toBeGreaterThan(300);
    const left = files.filter(
      (file) => unbounded(readFileSync(join(ROOT, file), "utf8"), file).length,
    );
    expect(left).toEqual([]);
  });

  test("a minute, well past what a loaded runner takes to close WebKit", () => {
    expect(BROWSER_TEARDOWN_MS).toBeGreaterThanOrEqual(30_000);
  });

  test("a bare afterAll that closes a browser is found, and bounded with the shared timeout", () => {
    const bare = [
      'import { afterAll } from "bun:test";',
      'import type { Browser } from "playwright-core";',
      "",
      "let browser: Browser;",
      "afterAll(async () => {",
      "  await browser.close();",
      "});",
      "afterAll(() => browser.close());",
      "afterAll(async () => {",
      "  await browser.close();",
      "}, 30_000);",
      "afterAll(() => console.log('done'));",
      "",
    ].join("\n");
    expect(unbounded(bare)).toHaveLength(2);
    const fixed = bounded(bare, "a.test.ts", "./browser-teardown");
    expect(unbounded(fixed)).toEqual([]);
    expect(fixed).toContain(
      'import { BROWSER_TEARDOWN_MS } from "./browser-teardown";',
    );
    expect(fixed).toContain("}, BROWSER_TEARDOWN_MS);");
    expect(fixed).toContain(
      "afterAll(() => browser.close(), BROWSER_TEARDOWN_MS);",
    );
    // A hook that closes nothing, or already has a time of its own, is left as it was.
    expect(fixed).toContain("}, 30_000);");
    expect(fixed).toContain("afterAll(() => console.log('done'));");
  });
});
