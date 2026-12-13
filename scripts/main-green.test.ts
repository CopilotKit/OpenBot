/**
 * Nothing ships from a commit whose CI is not green (scripts/main-green.ts). The runs are real
 * answers of the Actions API (scripts/main-green.fixtures, read by workflow as the script reads
 * them): a main commit whose CI passed, one whose CI failed, and v1.2.15's release commit.
 */
import { describe, expect, test, setDefaultTimeout } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { cutVerdict, type Job, type Run, verdict } from "./main-green";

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

describe("a commit whose run stood down for a batch never ships on its own; its batch's commit does", () => {
  // main-green's own fixture, its CI run stood down (cancelled) as a batch's older commit does
  // (scripts/ci-settle.ts, mainBatch), with the time the API gives it, and main's later push runs.
  const list = runs("main-green").map((run) =>
    run.path.endsWith("ci.yml") && run.event === "push"
      ? { ...run, conclusion: "cancelled", created_at: "2026-12-11T00:03:10Z" }
      : run,
  );
  const stoodDown = list.find(
    (run) => run.path.endsWith("ci.yml") && run.event === "push",
  ) as Run;
  const later = (minutes: number, change: Partial<Run>): Run => ({
    ...stoodDown,
    id: stoodDown.id + minutes,
    head_sha: `${minutes}`.padStart(40, "a"),
    created_at: new Date(
      Date.parse(stoodDown.created_at ?? "") + minutes * 60_000,
    ).toISOString(),
    html_url: `https://github.com/CopilotKit/OpenBot/actions/runs/${stoodDown.id + minutes}`,
    status: "completed",
    conclusion: "success",
    ...change,
  });

  // Its `settle` job's mark, as the jobs API lists it (scripts/main-batch.ts).
  const marked = (run: Run): Job[] =>
    run.id === stoodDown.id
      ? [
          {
            name: "settle",
            status: "completed",
            conclusion: "cancelled",
            steps: [
              { name: "Wait for main's batch", conclusion: "success" },
              { name: "Stood down for main's batch", conclusion: "success" },
              {
                name: "Cancel this run's real-browser jobs",
                conclusion: "cancelled",
              },
            ],
          },
        ]
      : [];

  test("the fixture's run has the time it was created", () => {
    expect(stoodDown.created_at).toBeTruthy();
  });

  // Codex's review of this change: a later commit in the batch can fix or revert a break in this
  // one, so the batch's pass says nothing about this commit's own tree.
  test("the batch run passed: not green, naming the batch's commit to ship", () => {
    const batch = later(3, {});
    const result = verdict(shaOf(list), list, marked, () => [batch]);
    expect(result).toMatchObject({ state: "red", batch: "passed" });
    expect(result.why).toContain(batch.head_sha);
    expect(result.why).toContain(batch.html_url);
  });

  test("a newer commit that stood down too is the same batch: the run after it decides", () => {
    const result = verdict(shaOf(list), list, marked, () => [
      later(2, { conclusion: "cancelled" }),
      later(5, {}),
    ]);
    expect(result).toMatchObject({ state: "red", batch: "passed" });
    expect(result.why).toContain(later(5, {}).html_url);
  });

  test("the batch run still going, or not started: not green either, with nothing to wait for", () => {
    expect(
      verdict(shaOf(list), list, marked, () => [
        later(3, { status: "in_progress", conclusion: null }),
      ]),
    ).toMatchObject({ state: "red", batch: "running" });
    expect(verdict(shaOf(list), list, marked, () => [])).toMatchObject({
      state: "red",
      batch: "running",
    });
  });

  test("the batch run failed: red", () => {
    expect(
      verdict(shaOf(list), list, marked, () => [
        later(3, { conclusion: "failure" }),
      ]),
    ).toMatchObject({ state: "red", batch: "failed" });
  });

  // Found by review of this change: main run 48914787285, whose Chromium shard hit its time limit
  // (GitHub concludes that `cancelled`), read as a stand-down let a release cut go on.
  test("a cancelled run without the mark, a time limit's, is red, and stops a release cut", () => {
    const timedOut = (): Job[] => [
      {
        name: "app (real browser, Chromium) (shard 3 of 8)",
        status: "completed",
        conclusion: "cancelled",
      },
    ];
    const result = verdict(shaOf(list), list, timedOut, () => [later(3, {})]);
    expect(result.state).toBe("red");
    expect("batch" in result).toBe(false);
    expect(
      cutVerdict(shaOf(list), list, timedOut, () => [later(3, {})]).go,
    ).toBe(false);
  });

  test("an earlier run never covers it", () => {
    expect(
      verdict(shaOf(list), list, marked, () => [later(-3, {})]),
    ).toMatchObject({ state: "red", batch: "running" });
  });

  test("a release cut goes on while the batch runs or once it passed, and stops once it failed", () => {
    expect(cutVerdict(shaOf(list), list, marked, () => [later(3, {})]).go).toBe(
      true,
    );
    expect(
      cutVerdict(shaOf(list), list, marked, () => [
        later(3, { status: "in_progress", conclusion: null }),
      ]).go,
    ).toBe(true);
    expect(
      cutVerdict(shaOf(list), list, marked, () => [
        later(3, { conclusion: "failure" }),
      ]).go,
    ).toBe(false);
  });
});

describe("a release cut waits for nothing, and refuses a commit already red", () => {
  const running = (list: Run[]) =>
    list.map((run) =>
      run.path.endsWith("ci.yml") && run.event === "push"
        ? { ...run, status: "in_progress", conclusion: null }
        : run,
    );

  test("main's CI still running, as it is right after the release policy merges: go", () => {
    const list = running(runs("main-green"));
    expect(cutVerdict(shaOf(list), list, () => []).go).toBe(true);
  });

  test("no run of main's CI yet: go", () => {
    const list = runs("main-green");
    expect(cutVerdict("0".repeat(40), list, () => []).go).toBe(true);
  });

  test("main's CI passed: go", () => {
    const list = runs("main-green");
    expect(cutVerdict(shaOf(list), list, () => []).go).toBe(true);
  });

  test("main's CI failed at the commit: stop, naming the run", () => {
    const list = runs("main-red");
    const result = cutVerdict(shaOf(list), list, () =>
      jobs("main-red-publish-jobs.json"),
    );
    expect(result.go).toBe(false);
    expect(result.why).toContain(
      list.find((r) => r.path.endsWith("ci.yml"))?.html_url ?? "?",
    );
  });

  test("Create release PR reads main's CI in cut mode, and only there", () => {
    const root = join(import.meta.dir, "..");
    type Step = { uses?: string; with?: Record<string, string> };
    const steps = (file: string) =>
      Object.values(
        (
          Bun.YAML.parse(
            readFileSync(join(root, ".github/workflows", file), "utf8"),
          ) as { jobs: Record<string, { steps?: Step[] }> }
        ).jobs,
      ).flatMap((job) => job.steps ?? []);
    const cut = steps("release.yml").filter((s) =>
      s.uses?.endsWith("/.github/actions/main-green"),
    );
    expect(cut.map((s) => s.with?.mode)).toEqual(["cut"]);
    // Every workflow that ships keeps waiting for green CI.
    const files = readdirSync(join(root, ".github/workflows")).filter(
      (f) => /\.ya?ml$/.test(f) && f !== "release.yml",
    );
    for (const file of files)
      for (const step of steps(file).filter((s) =>
        s.uses?.endsWith("/.github/actions/main-green"),
      ))
        expect(`${file}: ${step.with?.mode ?? "wait"}`).toBe(`${file}: wait`);
    // The action hands the mode to the script.
    const action = readFileSync(
      join(root, ".github/actions/main-green/action.yml"),
      "utf8",
    );
    expect(action).toMatch(/MAIN_GREEN_MODE: \$\{\{ inputs\.mode \}\}/);
  });
});
