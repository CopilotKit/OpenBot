/**
 * Every test file that starts real processes says how long its tests may take
 * (scripts/test-timeouts.ts): bun's default of 5 seconds a test is sized for work in one process,
 * and a busy runner tipped scripts/ci-fast-path.test.ts over it at 5,003 ms.
 */
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { allTimeoutProblems, timeoutProblems } from "./test-timeouts";

// It runs git and parses every test file in the tree (3.6 s on a laptop): its own rule applies.
setDefaultTimeout(30_000);

const dir = mkdtempSync(join(tmpdir(), "openbot-test-timeouts-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let n = 0;
/** A test file with this text, checked as the tree's are. */
const check = (text: string, helper?: string) => {
  n += 1;
  if (helper) writeFileSync(join(dir, `helper-${n}.ts`), helper);
  const path = join(dir, `case-${n}.test.ts`);
  writeFileSync(path, text.replaceAll("./helper", `./helper-${n}`));
  const problems = timeoutProblems(path);
  return problems.length ? problems.join("\n") : undefined;
};

describe("a test file that starts processes sets its tests' time", () => {
  test("this repository's test files all do", () => {
    expect(allTimeoutProblems()).toEqual([]);
  }, 60_000);

  test("one that runs git on the 5-second default fails, and names its tests", () => {
    const why = check(`import { expect, test } from "bun:test";
test("lists", () => {
  expect(Bun.spawnSync(["git", "ls-files"]).exitCode).toBe(0);
});`);
    expect(why).toContain("1 test(s) (line 2)");
    // It says exactly what to add.
    expect(why).toContain("setDefaultTimeout(15_000);");
    expect(why).toContain('import from "bun:test"');
  });

  test("setDefaultTimeout at its top, or a timeout on every test, passes", () => {
    expect(
      check(`import { execFileSync } from "node:child_process";
import { setDefaultTimeout, test } from "bun:test";
setDefaultTimeout(30_000);
test("runs", () => { execFileSync("git", ["status"]); });`),
    ).toBeUndefined();
    expect(
      check(`import { spawnSync } from "node:child_process";
import { test } from "bun:test";
test("runs", () => { spawnSync("git", ["status"]); }, 30_000);
test.each([1])("runs %d", () => { spawnSync("git", ["status"]); }, { timeout: 30_000 });`),
    ).toBeUndefined();
  });

  test("one test without a timeout among timed ones still fails", () => {
    expect(
      check(`import * as cp from "node:child_process";
import { test } from "bun:test";
test("timed", () => { cp.execSync("git status"); }, 30_000);
test("not", () => { cp.execSync("git status"); });`),
    ).toContain("1 test(s) (line 4)");
  });

  test("a process started in a helper module the test imports counts", () => {
    expect(
      check(
        `import { test } from "bun:test";
import { run } from "./helper";
test("runs", () => { run(); });`,
        `import { $ } from "bun";
export const run = () => $\`git status\`;`,
      ),
    ).toContain("starts a process");
  });

  test("a test that launches a browser counts as starting a process", () => {
    expect(
      check(`import { test } from "bun:test";
import { chromium } from "playwright";
test("opens", async () => { const b = await chromium.launch(); await b.close(); });`),
    ).toContain("1 test(s)");
    expect(
      check(`import { beforeAll, setDefaultTimeout, test } from "bun:test";
import { chromium } from "playwright";
setDefaultTimeout(60_000);
test("opens", async () => { const b = await chromium.launch(); await b.close(); });`),
    ).toBeUndefined();
  });

  test("a test that launches a browser gets at least Playwright's 30 s, however it sets it", () => {
    const launches = `import { chromium } from "playwright";
test("opens", async () => { const b = await chromium.launch(); await b.close(); }`;
    expect(
      check(`import { setDefaultTimeout, test } from "bun:test";
setDefaultTimeout(15_000);
${launches});`),
    ).toContain("Change it to setDefaultTimeout(30_000);");
    expect(
      check(`import { test } from "bun:test";
const SHORT = 10 * 1000;
${launches}, SHORT);`),
    ).toContain("less than 30000");
    expect(
      check(`import { setDefaultTimeout, test } from "bun:test";
const MINUTE = 60_000;
setDefaultTimeout(MINUTE / 2 + 0);
${launches});`),
    ).toBeUndefined();
    // Through a helper the test imports, as a page-rendering helper would launch.
    expect(
      check(
        `import { setDefaultTimeout, test } from "bun:test";
import { open } from "./helper";
setDefaultTimeout(15_000);
test("renders", async () => { await open(); });`,
        `import { chromium } from "playwright-core";
export const open = () => chromium.launch();`,
      ),
    ).toContain("launches a browser");
  });

  test("a launch given less than Playwright's own 180 s to start fails, wherever it is", () => {
    expect(
      check(
        `import { beforeAll, setDefaultTimeout, test } from "bun:test";
import { open } from "./helper";
setDefaultTimeout(60_000);
test("renders", async () => { await open(); });`,
        `import { chromium } from "playwright";
export const open = () => chromium.launch({ headless: true, timeout: 5_000 });`,
      ),
    ).toContain("given 5000 ms to start");
    expect(
      check(`import { setDefaultTimeout, test } from "bun:test";
import { chromium } from "playwright";
setDefaultTimeout(60_000);
test("opens", async () => { await chromium.launch({ timeout: 0 }); await chromium.launch({ timeout: 3 * 60_000 }); });`),
    ).toBeUndefined();
  });

  test("a regular expression's exec and a setTimeout's delay are neither a process nor a timeout", () => {
    expect(
      check(`import { expect, test } from "bun:test";
test("matches", () => { expect(/a/.exec("a")).toBeTruthy(); setTimeout(() => {}, 100); });`),
    ).toBeUndefined();
    expect(
      check(`import { test } from "bun:test";
test("runs", () => { setTimeout(() => {}, 100); Bun.spawnSync(["true"]); });`),
    ).toContain("1 test(s)");
  });

  test("skipped tests and another runner's tests are left alone", () => {
    expect(
      check(`import { test } from "bun:test";
test.skip("later", () => { Bun.spawnSync(["true"]); });`),
    ).toBeUndefined();
    expect(
      check(`import { test } from "vitest";
test("runs", () => { Bun.spawnSync(["true"]); });`),
    ).toBeUndefined();
  });
});
