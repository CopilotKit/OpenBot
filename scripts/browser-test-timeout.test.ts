import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { BROWSER_TEST_TIMEOUT_MS } from "./browser-test-timeout";

const ROOT = join(import.meta.dir, "..");

/**
 * Every real-browser test run gives a test BROWSER_TEST_TIMEOUT_MS by default, and the unit suite keeps
 * bun's own 5 s. At 5 s a loaded runner failed browser tests that set no time of their own (nine in
 * `app (real browser)` on run 48683829562); a browser job added without the time fails here.
 */
describe("a browser test's default time", () => {
  type Job = {
    env?: Record<string, string>;
    steps?: { run?: string }[];
  };
  const ci = Bun.YAML.parse(
    readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8"),
  ) as { jobs: Record<string, Job> };

  test("is above the browser tests' measured p95, and is not the unit tests' 5 s", () => {
    expect(BROWSER_TEST_TIMEOUT_MS).toBeGreaterThanOrEqual(12_000);
    expect(BROWSER_TEST_TIMEOUT_MS).toBeLessThanOrEqual(30_000);
  });

  test("every real-browser job gives it to every bun test it runs", () => {
    const browserJobs = Object.entries(ci.jobs).filter(([, job]) =>
      (job.steps ?? []).some((step) =>
        /OPENBOT_APP_BROWSER=1/.test(step.run ?? ""),
      ),
    );
    expect(browserJobs.map(([id]) => id).sort()).toEqual([
      "app-browser",
      "app-browser-desktop",
      "app-browser-soak",
      "app-browser-webkit",
    ]);
    for (const [id, job] of browserJobs) {
      expect({ id, timeout: job.env?.TEST_TIMEOUT_MS }).toEqual({
        id,
        timeout: String(BROWSER_TEST_TIMEOUT_MS),
      });
      const commands = (job.steps ?? [])
        .flatMap((step) => (step.run ?? "").split("\n"))
        .filter((line) => /^\s*bun test\b/.test(line));
      expect(commands.length).toBeGreaterThan(0);
      for (const command of commands)
        expect({
          id,
          command: command.includes('--timeout="$TEST_TIMEOUT_MS"'),
        }).toEqual({
          id,
          command: true,
        });
    }
  });

  test("the unit suite's shards keep bun's default", () => {
    const shard = ci.jobs.test;
    expect(shard?.env?.TEST_TIMEOUT_MS).toBeUndefined();
  });
});
