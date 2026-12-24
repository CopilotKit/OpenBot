import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readableBunEnv } from "./flaky-tests";

/**
 * After a run of many files bun lists its failed and skipped tests once more at the end ("1 tests
 * failed:", "1 tests skipped:"). scripts/flaky-tests.ts read that list as more results, named the
 * one failing test twice against bun's count of one, and failed the step on the mismatch whether
 * or not the test was set aside (CI run 48646095832, WebKit shard 2). Through a real `bun test` of
 * enough files for bun to print that list.
 */

const ROOT = join(import.meta.dir, "..");
let dir: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "flaky-tests-recap-"));
  writeFileSync(
    join(dir, "a.test.ts"),
    'import { expect, test } from "bun:test";\ntest("a group > always fails", () => { expect(1).toBe(2); });\n',
  );
  writeFileSync(
    join(dir, "b.test.ts"),
    'import { test } from "bun:test";\ntest.skip("skipped one", () => {});\n',
  );
  for (let i = 1; i <= 28; i++) {
    writeFileSync(
      join(dir, `p${i}.test.ts`),
      `import { test } from "bun:test";\ntest("passes ${i}", () => {});\n`,
    );
  }
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

async function wrapped(setAside: string[]) {
  const list = join(dir, `list-${crypto.randomUUID()}.json`);
  writeFileSync(
    list,
    JSON.stringify({
      tests: Object.fromEntries(
        setAside.map((name) => [
          name,
          // As the quarantine step writes a test that also passes.
          { number: 1, url: "https://example.com/1", dry: 0 },
        ]),
      ),
    }),
  );
  const env: Record<string, string | undefined> = {
    ...readableBunEnv(),
    FLAKY_TESTS_QUARANTINE: list,
    NO_COLOR: "1",
  };
  delete env.GITHUB_STEP_SUMMARY;
  const proc = Bun.spawn(
    [
      "bun",
      join(ROOT, "scripts/flaky-tests.ts"),
      "run",
      "--",
      "bun",
      "test",
      "--retry=1",
    ],
    { cwd: dir, env, stdout: "pipe", stderr: "pipe" },
  );
  const [stdout, stderr] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  return { exitCode: await proc.exited, stdout, stderr };
}

describe("bun's closing list of failed and skipped tests", () => {
  test("is printed by bun for a run this size, so the test below holds bun to it", async () => {
    const run = await wrapped([]);
    expect(run.stderr).toContain("1 tests failed:");
  }, 60_000);

  test("is not more failures: a test that fails both goes is one failure, named once", async () => {
    const run = await wrapped([]);
    expect(run.exitCode).not.toBe(0);
    expect(run.stdout).toContain("1 failing test(s) are not set aside");
    expect(run.stdout).not.toContain("named 2");
  }, 60_000);

  test("and a test set aside that fails both goes does not fail the step", async () => {
    const run = await wrapped(["a group > always fails"]);
    expect(run.stdout).not.toContain("named 2");
    expect(run.exitCode).toBe(0);
  }, 60_000);
});
