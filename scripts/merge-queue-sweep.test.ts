import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { abandoned, type Run } from "./merge-queue-sweep";

// On 2 December 2026, 59 merge_group CI runs sat queued for groups the queue had dropped, each a
// full CI run waiting for the 16-core runners. These are runs and refs of that morning.
const LIVE = new Set([
  "gh-readonly-queue/main/pr-2646-8fd5d984f91c83f239b6848c881c2295687e6539",
  "gh-readonly-queue/main/pr-2664-bf7f5a4ccc92ca096b2074f03b5d640e6ac02a74",
]);
const run = (overrides: Partial<Run>): Run => ({
  id: 46790283132,
  name: "CI",
  event: "merge_group",
  status: "queued",
  head_branch:
    "gh-readonly-queue/main/pr-2646-8fd5d984f91c83f239b6848c881c2295687e6539",
  ...overrides,
});

describe("the merge queue's abandoned runs are cancelled, and nothing else", () => {
  test("a queued or running merge_group run on a ref the queue dropped is abandoned", () => {
    const dropped = run({
      id: 46789271478,
      head_branch:
        "gh-readonly-queue/main/pr-2646-374f19287ee1ac21d02a94db2eac9a1d1b2c3d4e",
    });
    const running = run({
      id: 46782404875,
      status: "in_progress",
      head_branch:
        "gh-readonly-queue/main/pr-2661-dffed59242859510f841c7c4e99101a2b3c4d5e6",
    });
    expect(abandoned([dropped, running], LIVE)).toEqual([dropped, running]);
  });

  test("a run on a live group, a finished run, and any other event are left alone", () => {
    const live = run({});
    const done = run({
      id: 1,
      status: "completed",
      head_branch:
        "gh-readonly-queue/main/pr-1-0000000000000000000000000000000000000000",
    });
    const pr = run({ id: 2, event: "pull_request", head_branch: "fix/thing" });
    const push = run({ id: 3, event: "push", head_branch: "main" });
    expect(abandoned([live, done, pr, push], LIVE)).toEqual([]);
  });

  test("the sweep runs on a standard runner, on a schedule, with only what it needs", () => {
    const workflow = Bun.YAML.parse(
      readFileSync(
        join(import.meta.dir, "../.github/workflows/merge-queue-sweep.yml"),
        "utf8",
      ),
    ) as {
      on: Record<string, unknown>;
      permissions: Record<string, string>;
      jobs: Record<
        string,
        { "runs-on": string; permissions: Record<string, string> }
      >;
    };
    expect(Object.keys(workflow.on).sort()).toEqual([
      "schedule",
      "workflow_dispatch",
    ]);
    expect(workflow.permissions).toEqual({ contents: "read" });
    expect(workflow.jobs.sweep["runs-on"]).toBe("ubuntu-latest");
    expect(workflow.jobs.sweep.permissions).toEqual({
      contents: "read",
      actions: "write",
    });
  });
});
