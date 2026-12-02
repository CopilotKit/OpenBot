import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// The few-second jobs a run waits on to start, or to report, never queue behind the 16-core pool's
// backlog. On it, a pull request's cancelled run kept its `verify` (if: always()) queued for a
// runner, and that run held its concurrency group, so the pull request's newer run sat pending
// behind a run nobody wanted.

const ROOT = join(import.meta.dir, "..");
type Job = {
  "runs-on"?: string;
  if?: string;
  needs?: string[];
};
const jobs = (file: string) =>
  (
    Bun.YAML.parse(
      readFileSync(join(ROOT, ".github/workflows", file), "utf8"),
    ) as { jobs: Record<string, Job> }
  ).jobs;

const STANDARD: Record<string, string[]> = {
  "ci.yml": ["changes", "test-total", "verify"],
  "desktop.yml": ["changes"],
  "contributor-ci.yml": ["yield"],
};

describe("the jobs a run waits on to start or report run on a standard runner", () => {
  for (const [file, ids] of Object.entries(STANDARD))
    for (const id of ids)
      test(`${file}: ${id}`, () => {
        expect(jobs(file)[id]?.["runs-on"]).toBe("ubuntu-latest");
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
});
