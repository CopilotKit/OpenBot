import { expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  bunfigIgnores,
  discoverTestFiles,
  planLanes,
  runsSerially,
  SHARED_STARTERS,
  sharedChildren,
  suiteIgnores,
} from "../scripts/test-ci-lanes";

// Starts a process, git, to list the repository's files, and parses every test file that may start
// a child (scripts/test-timeouts.ts): about 1.5 s on a laptop, so 15 s rather than bun's five.
setDefaultTimeout(15_000);

/**
 * A test file that shares a child process across its tests never runs in CI's parallel lane
 * (scripts/test-ci-lanes.ts).
 *
 * Under `bun test --parallel`, a test's timeout makes Bun 1.4.3 kill every child the file started,
 * one started at its top level too (oven-sh/bun#46373): one slow test takes the browser or the server
 * every later test of the file needs, and they fail with "Target page, context or browser has been
 * closed". So scripts/test-ci.ts runs such files one at a time in a lane of plain `bun test` beside
 * the parallel one; scripts/test-ci.test.ts runs both lanes for real.
 *
 * DROP THE SERIAL LANE, and this test, when oven-sh/bun#49569 ships in a stable Bun and CI runs it.
 */

const ROOT = path.resolve(import.meta.dir, "..");
const IGNORES = suiteIgnores(ROOT);

const serial = (text: string) => runsSerially("x.test.ts", text);

test("a file sharing a child it starts while it loads, from a hook or through a launch helper runs serially", () => {
  expect(serial(`const server = Bun.spawn(["bun", "server.ts"]);`)).toBe(true);
  expect(
    serial(`
      describe("the page", () => {
        const started = chromium.launch();
        test("draws", async () => {});
      });`),
  ).toBe(true);
  expect(
    serial(`
      let browser;
      beforeAll(async () => {
        const { chromium } = await import("playwright-core");
        browser = await chromium.launch({ channel: "chromium" });
      });`),
  ).toBe(true);
  expect(
    serial(`
      const browsers = [];
      beforeAll(async () => {
        await launchBrowserEngines({ chromium, webkit }, ENGINES, browsers);
      });`),
  ).toBe(true);
});

test("a file whose children are each one test's own runs in parallel", () => {
  expect(
    serial(`
      test("draws", async () => {
        const browser = await chromium.launch();
        await browser.close();
      });
      test("runs", async () => {
        const local = Bun.spawn(["true"]);
        await local.exited;
      });
      const listed = Bun.spawnSync(["git", "ls-files"]);`),
  ).toBe(false);
  expect(serial(`test("adds", () => expect(1 + 1).toBe(2));`)).toBe(false);
});

test("every test helper that launches a browser for its caller is one the rule knows", () => {
  const text = readFileSync(
    path.join(ROOT, "app/tests/browser-engines.ts"),
    "utf8",
  );
  const exported = [...text.matchAll(/export async function (\w+)/g)].map(
    (match) => match[1] ?? "",
  );
  expect(exported.filter((name) => SHARED_STARTERS.has(name))).not.toEqual([]);
});

test("every test file sharing a child is kept out of the parallel lane", () => {
  const sharing = discoverTestFiles(ROOT, IGNORES).filter(
    (file) =>
      sharedChildren(file, readFileSync(path.join(ROOT, file), "utf8")).length >
      0,
  );
  // The browsers and servers the suite's files share: dozens, not none.
  expect(sharing.length).toBeGreaterThan(20);

  const lanes = planLanes(ROOT, IGNORES);
  const ignores = lanes.parallel.map((one) => {
    expect(one.startsWith("--path-ignore-patterns=")).toBe(true);
    return new Bun.Glob(one.slice("--path-ignore-patterns=".length));
  });
  // A pattern on the command line replaces bunfig's, so bunfig's are given again.
  for (const pattern of bunfigIgnores(ROOT))
    expect(lanes.parallel).toContain(`--path-ignore-patterns=${pattern}`);
  expect(
    sharing.filter((file) => !ignores.some((glob) => glob.match(file))),
  ).toEqual([]);
  expect(lanes.serial.map((file) => file.replace(/^\.\//, "")).sort()).toEqual(
    [...sharing].sort(),
  );
});
