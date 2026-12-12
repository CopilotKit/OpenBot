/**
 * Stop a run (.github/workflows/stop-run.yml) cancels a pull request's run once the job that failed
 * in it has ended, so that job is recorded as failed, with its failing test in its log, and the
 * run's other jobs stop. The failing job used to cancel its own run, which recorded it as cancelled:
 * a reader of the run saw no failed test and re-ran the whole suite. GitHub has no call that cancels
 * one job, so the run is cancelled from outside it, after the failed job.
 *
 * Its real script runs against a fake `gh` that cancels as GitHub does (scripts/fake-gh-runs.ts).
 */
import { afterAll, describe, expect, test, setDefaultTimeout } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type FakeRun,
  fakeGitHub,
  OWN,
  ownRun,
  recordedRun,
  type Step,
  stepEnv,
} from "./fake-gh-runs";

// It starts real processes (scripts/test-timeouts.ts): 5x its slowest test (253 ms on a laptop), at least 15 s, not bun's default 5 s.
setDefaultTimeout(15_000);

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
  one.run?.includes("/actions/runs/$RUN_ID/cancel"),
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

  // CI's run on a pull request whose test shard failed on purpose (scripts/stop-on-failure.fixtures),
  // replayed from the moment the shard's test step failed. A failed leg used to be recorded as
  // cancelled, since its own stop cancelled the run. With Stop a run it stays failed.
  test("a matrix leg that failed, in a recorded CI run, ends as failed and the other legs as cancelled", () => {
    const recorded = JSON.parse(
      readFileSync(
        join(
          ROOT,
          "scripts/stop-on-failure.fixtures/shard-failed-rest-stopped.json",
        ),
        "utf8",
      ),
    );
    const leg = recordedRun(fake, "ci.yml", recorded);
    const after = stopRun(String(OWN), [leg.run]);
    expect(after.cancelled).toEqual([String(OWN)]);
    const jobs = after.runs[0].jobs ?? [];
    expect(jobs.find((one) => one.name === leg.name)?.conclusion).toBe(
      "failure",
    );
    const others = jobs.filter((one) => one.name !== leg.name);
    // Every leg it stopped is cancelled with no failed step, and every leg that had passed passed.
    for (const one of others) {
      expect(["cancelled", "success", "skipped"]).toContain(
        one.conclusion ?? "",
      );
      if (one.conclusion === "cancelled")
        expect(one.steps.map((s) => s.conclusion)).not.toContain("failure");
    }
    expect(others.some((one) => one.conclusion === "cancelled")).toBe(true);
  });

  test("a push to main, the nightly run or the release is never cancelled", () => {
    for (const event of ["push", "workflow_dispatch", "schedule"])
      expect(
        stopRun(String(OWN), [
          { ...ownRun(fake, "ci.yml"), event, head_branch: "main" },
        ]).cancelled,
      ).toEqual([]);
  });

  // 12 Dec 2026: about thirty stops in ten minutes on another repository's pull requests raised the
  // question whether a stop could cancel a healthy run. Each of those runs had a failed job, but
  // nothing in the stop checked: it cancelled whatever run it was given. Now it cancels only a run
  // in which a job really failed.
  test("a run in which no job has failed is never cancelled, whatever asked", () => {
    const healthy = fake.run(OWN, "ci.yml", {
      jobs: [
        fake.job("test (3)", null, ["success", null], { ends_at_look: 1000 }),
        fake.job("test (4)", "success", ["success", "success"]),
        fake.job("plan", "success", ["success"]),
      ],
    });
    const after = stopRun(String(OWN), [healthy]);
    expect(after.cancelled).toEqual([]);
    // It read the jobs once and stopped there: nothing to wait for.
    expect(after.calls.filter((call) => call.includes("/jobs"))).toHaveLength(
      1,
    );
    expect(after.calls.some((call) => call.includes("/cancel"))).toBe(false);
  });

  // 12 Dec 2026: every failing leg of a run dispatches a stop, and about 100 stops in an hour, each
  // looking every 3 seconds up to 100 times, made Stop a run a repository's biggest API spender. The
  // run's concurrency group runs one stop at a time and keeps only the newest waiting; a stop that
  // finds its run already over costs one request and cancels nothing.
  test("a second stop for a run already over costs one request and cancels nothing", () => {
    const over = {
      ...ownRun(fake, "ci.yml"),
      status: "completed",
      conclusion: "cancelled",
    };
    const after = stopRun(String(OWN), [over]);
    expect(after.calls).toHaveLength(1);
    expect(after.cancelled).toEqual([]);
  });

  test("a stop reads and cancels only the run it was given, never another", () => {
    const other = { ...ownRun(fake, "ci.yml"), id: OWN + 1 };
    const after = stopRun(String(OWN), [ownRun(fake, "ci.yml", 3), other]);
    expect(after.cancelled).toEqual([String(OWN)]);
    for (const call of after.calls.filter((one) =>
      one.includes("/actions/runs"),
    ))
      expect(call).toContain(`/actions/runs/${OWN}`);
    expect(
      after.calls.some((call) => call.includes(`/actions/runs/${OWN + 1}`)),
    ).toBe(false);
  });

  test("a job that ended failed, or timed out, with no failed step, still counts as failed", () => {
    for (const conclusion of ["failure", "timed_out"]) {
      const run = fake.run(OWN, "ci.yml", {
        jobs: [
          fake.job("test (3)", conclusion, ["success", "cancelled"]),
          fake.job("test (4)", null, ["success", null], { ends_at_look: 1000 }),
        ],
      });
      expect(stopRun(String(OWN), [run]).cancelled).toEqual([String(OWN)]);
    }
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

  // 11 Dec 2026: it looked at the run's jobs every 3 seconds, up to 100 times, each look a request
  // against the token's hour. Now the looks back off to a cap, and there are at most LOOKS.
  test("a failed job that never ends costs at most its budget of looks, further apart each time, then the cancel", () => {
    const after = stopRun(String(OWN), [ownRun(fake, "ci.yml", 1000)]);
    const budget = (
      JSON.parse(
        readFileSync(join(ROOT, ".github/api-budgets.json"), "utf8"),
      ) as Record<string, { rest: number }>
    )["stop-run per stop, looks at most"];
    const env = step?.env ?? {};
    expect(Number(env.LOOKS)).toBe(budget?.rest);
    expect(after.looks[OWN]).toBe(budget?.rest);
    // The run once, the jobs once a look, then the cancel.
    expect(after.calls.filter((call) => call.includes("/jobs"))).toHaveLength(
      budget?.rest ?? -1,
    );
    expect(after.calls).toHaveLength((budget?.rest ?? 0) + 2);
    expect(after.calls.at(-1)).toBe(
      `api -X POST repos/${REPOSITORY}/actions/runs/${OWN}/cancel --silent`,
    );
    expect(after.cancelled).toEqual([String(OWN)]);
    // Backs off to at least 30 seconds between looks.
    expect(Number(env.MAX_EVERY)).toBeGreaterThanOrEqual(30);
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
