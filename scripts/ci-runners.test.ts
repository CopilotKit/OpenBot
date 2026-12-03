import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// The 16-core pool (openbot-ubuntu-16core) is for the checks that need it. Everything else runs on
// a standard runner, which starts in seconds.
//
// - The few-second jobs a run waits on to start, or to report. On the pool, a pull request's
//   cancelled run kept its `verify` (if: always()) queued for a runner, and that run held its
//   concurrency group, so the pull request's newer run sat pending behind a run nobody wanted.
// - The light checks, which took as long on a fork's standard runner as on 16 cores (24 hours of
//   runs, 1 December 2026: format, lint, types 1.2 vs 1.1 minutes; API spec 1.6 vs 1.7; each python
//   harness 0.9 vs 0.9, fifteen a run; native types, compose config and the TypeScript engine
//   under a minute on either; Desktop core 1.3 vs 1.2).
// - The browser jobs, the test shards and the build stay on the pool.

const ROOT = join(import.meta.dir, "..");
type Job = {
  "runs-on"?: string;
  if?: string;
  needs?: string[];
  strategy?: { matrix?: Record<string, unknown> };
};
const jobs = (file: string) =>
  (
    Bun.YAML.parse(
      readFileSync(join(ROOT, ".github/workflows", file), "utf8"),
    ) as { jobs: Record<string, Job> }
  ).jobs;

const STANDARD: Record<string, string[]> = {
  "ci.yml": [
    "changes",
    "test-total",
    "verify",
    "static",
    "api",
    "mobile",
    "changed-tests",
    "langgraph-ts",
    "python-harness",
    "python-harness-compose",
  ],
  "desktop.yml": ["changes", "core"],
  "contributor-ci.yml": ["yield"],
};

const LARGER: Record<string, string[]> = {
  "ci.yml": [
    "app-browser",
    "app-browser-webkit",
    "app-browser-desktop",
    "test",
    "build",
  ],
  "desktop.yml": ["live"],
};

describe("only the checks that need 16 cores run on the larger runners", () => {
  for (const [file, ids] of Object.entries(STANDARD))
    for (const id of ids)
      test(`${file}: ${id} runs on a standard runner`, () => {
        expect(jobs(file)[id]?.["runs-on"]).toBe("ubuntu-latest");
      });

  for (const [file, ids] of Object.entries(LARGER))
    for (const id of ids)
      test(`${file}: ${id} stays on the larger runners`, () => {
        expect(jobs(file)[id]?.["runs-on"]).toContain("openbot-ubuntu-16core");
      });

  test("ci.yml: verify still runs on a cancelled run and waits on every other job", () => {
    const all = jobs("ci.yml");
    expect(all.verify.if).toBe("always()");
    expect([...(all.verify.needs ?? [])].sort()).toEqual(
      Object.keys(all)
        .filter((id) => id !== "verify")
        .sort(),
    );
  });

  // About two macOS runners serve the organization, and every merge group waited on one.
  test("ci.yml: a merge group runs startup on Windows only; a pull request and main run macOS too", () => {
    const matrix = jobs("ci.yml").startup.strategy?.matrix;
    expect(matrix?.os).toEqual(["macos-latest", "windows-latest"]);
    expect(matrix?.exclude).toEqual([
      {
        os: `\${{ github.event_name == 'merge_group' && 'macos-latest' || 'none' }}`,
      },
    ]);
  });
});
