/**
 * Stop a run (.github/workflows/stop-run.yml) cancels a pull request's run once the job that failed
 * in it has ended, so that job is recorded as failed, with its failing test in its log, and the
 * run's other jobs stop. The failing job used to cancel its own run, which recorded it as cancelled:
 * a reader of the run saw no failed test and re-ran the whole suite. GitHub has no call that cancels
 * one job, so the run is cancelled from outside it, after the failed job.
 *
 * Its real script runs against a fake `gh` that cancels as GitHub does (scripts/fake-gh-runs.ts).
 */
import { afterAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type FakeRun,
  fakeGitHub,
  OWN,
  ownRun,
  type Step,
  stepEnv,
} from "./fake-gh-runs";

const ROOT = join(import.meta.dir, "..");
const REPOSITORY = "CopilotKit/OpenBot";
const yaml = <T>(path: string) =>
  Bun.YAML.parse(readFileSync(join(ROOT, path), "utf8")) as T;
const workflow = yaml<{
  on: Record<string, unknown>;
  concurrency: { group: string; "cancel-in-progress": boolean };
  jobs: { stop: { steps: Step[]; permissions: Record<string, string> } };
}>(".github/workflows/stop-run.yml");
const step = workflow.jobs.stop.steps.find((one) =>
  one.run?.includes("gh run cancel"),
);

const fake = fakeGitHub(REPOSITORY);
afterAll(fake.cleanup);

function stopRun(runId: string, runs: FakeRun[]) {
  const env = stepEnv(step, {
    "github.token": "token",
    "github.repository": REPOSITORY,
    "inputs.run_id": runId,
    "inputs.job": "test (3)",
  });
  return fake.bash(step?.run ?? "", { ...env, EVERY: "0" }, runs);
}

describe("Stop a run cancels the run once the failed job has ended, recorded as failed", () => {
  test("the failed job ends as failed, the others as cancelled, and nothing cancelled is a failure", () => {
    const after = stopRun(String(OWN), [ownRun(fake, "ci.yml", 3)]);
    expect(after.cancelled).toEqual([String(OWN)]);
    // It waited for the failed job to end before cancelling: three looks.
    expect(after.looks[OWN]).toBe(3);
    const jobs = after.runs[0].jobs ?? [];
    expect(
      Object.fromEntries(jobs.map((one) => [one.name, one.conclusion])),
    ).toEqual({
      "test (3)": "failure",
      "test (4)": "cancelled",
      "journeys (chat)": "cancelled",
      plan: "success",
    });
    // No cancelled job has a failed step, so nothing reads the cancel as a test failure.
    for (const one of jobs.filter((job) => job.conclusion === "cancelled"))
      expect(one.steps.map((s) => s.conclusion)).not.toContain("failure");
  });

  test("a push to main, a merge group, the nightly run or the release is never cancelled", () => {
    for (const event of [
      "push",
      "merge_group",
      "workflow_dispatch",
      "schedule",
    ])
      expect(
        stopRun(String(OWN), [
          { ...ownRun(fake, "ci.yml"), event, head_branch: "main" },
        ]).cancelled,
      ).toEqual([]);
  });

  test("a fork's run, or one already over, is left alone", () => {
    expect(
      stopRun(String(OWN), [
        {
          ...ownRun(fake, "ci.yml"),
          head_repository: { full_name: "someone/fork" },
        },
      ]).cancelled,
    ).toEqual([]);
    expect(
      stopRun(String(OWN), [{ ...ownRun(fake, "ci.yml"), status: "completed" }])
        .cancelled,
    ).toEqual([]);
  });

  test("it starts only by dispatch or a call, one at a time per run, and holds only what it needs", () => {
    // A call is another repository's own stop-run.yml, which takes the dispatch and runs this file
    // (scripts/shared-ci.test.ts holds the two to the same inputs).
    expect(Object.keys(workflow.on).sort()).toEqual([
      "workflow_call",
      "workflow_dispatch",
    ]);
    expect(workflow.concurrency.group).toContain("inputs.run_id");
    expect(workflow.concurrency["cancel-in-progress"]).toBe(false);
    expect(workflow.jobs.stop.permissions).toEqual({ actions: "write" });
  });
});
