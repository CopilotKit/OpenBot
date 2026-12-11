/**
 * Nothing ships from a commit whose CI is not green (scripts/main-green.ts). The runs are real
 * answers of the Actions API (scripts/main-green.fixtures, read by workflow as the script reads
 * them): a main commit whose CI passed, one whose CI failed, and v1.2.15's release commit.
 */
import { describe, expect, test, setDefaultTimeout } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type Job, type Run, verdict } from "./main-green";

// It starts real processes (scripts/test-timeouts.ts): 5x its slowest test (0 ms on a laptop), at least 15 s, not bun's default 5 s.
setDefaultTimeout(15_000);

const fixture = <T>(name: string): T =>
  JSON.parse(
    readFileSync(join(import.meta.dir, "main-green.fixtures", name), "utf8"),
  ) as T;
const runs = (name: string) =>
  fixture<{ workflow_runs: Run[] }>(`${name}-runs.json`).workflow_runs;
const jobs = (name: string) => fixture<{ jobs: Job[] }>(name).jobs;
const shaOf = (list: Run[]) => list[0]?.head_sha ?? "";

describe("a publish, signing, release or deploy goes only from a green commit", () => {
  test("main's CI passed at the commit: green", () => {
    const list = runs("main-green");
    expect(verdict(shaOf(list), list, () => []).state).toBe("green");
  });

  test("v1.2.15's release commit, which main's CI passed: green", () => {
    const list = runs("release");
    expect(
      verdict(shaOf(list), list, () => jobs("release-publish-jobs.json")).state,
    ).toBe("green");
  });

  test("main's CI failed at the commit: red, though Publish release's run there passed", () => {
    const list = runs("main-red");
    const result = verdict(shaOf(list), list, () =>
      jobs("main-red-publish-jobs.json"),
    );
    expect(result.state).toBe("red");
    expect(result.why).toContain(
      list.find((r) => r.path.endsWith("ci.yml"))?.html_url ?? "?",
    );
  });

  test("main's CI still running: wait", () => {
    const list = runs("main-green").map((run) =>
      run.path.endsWith("ci.yml") && run.event === "push"
        ? { ...run, status: "in_progress", conclusion: null }
        : run,
    );
    expect(verdict(shaOf(list), list, () => []).state).toBe("pending");
  });

  test("a merge-group run alone is not main's CI: there is no merge queue", () => {
    const list = runs("main-green").filter((run) => run.event !== "push");
    expect(list.length).toBeGreaterThan(0);
    expect(verdict(shaOf(list), list, () => []).state).toBe("red");
  });

  test("another commit's green run never counts", () => {
    const list = runs("main-green");
    expect(verdict("0".repeat(40), list, () => []).state).toBe("red");
  });

  test("a release branch's commit is green only once Publish release passed its own gate", () => {
    // v1.2.15's Publish release run alone, as one from a release branch, where main's CI does not
    // run: it passed its gate and tagged the release.
    const publish = runs("release").filter((run) =>
      run.path.endsWith("publish-release.yml"),
    );
    const sha = shaOf(publish);
    const real = jobs("release-publish-jobs.json");
    expect(verdict(sha, publish, () => real).state).toBe("green");
    // A Publish release run that was no release skips every job past `classify`: not green.
    expect(
      verdict(sha, publish, () => jobs("main-red-publish-jobs.json")).state,
    ).toBe("red");
    // Its call of CI's checks passing counts too; GitHub names a called job `<caller> / <job>`, as
    // the real run's `images / components` shows.
    expect(real.some((job) => job.name === "images / components")).toBe(true);
    const checksOnly = [
      { name: "checks / verify", status: "completed", conclusion: "success" },
    ];
    expect(verdict(sha, publish, () => checksOnly).state).toBe("green");
  });
});
