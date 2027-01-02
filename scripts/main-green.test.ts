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

  // A stood-down run's jobs, as the jobs API lists them (scripts/main-batch.ts): `settle` marked,
  // naming the batch's run, and cancelled; its real-browser jobs cancelled before they started.
  const markFor = (batch: number): Job[] => [
    {
      name: "settle",
      status: "completed",
      conclusion: "cancelled",
      steps: [
        { name: "Wait for main's batch", conclusion: "success" },
        {
          name: `Stood down for main's batch: run ${batch}`,
          conclusion: "success",
        },
        {
          name: "Cancel this run's real-browser jobs",
          conclusion: "cancelled",
        },
      ],
    },
    {
      name: "app (real browser, WebKit) (shard 1 of 8)",
      status: "completed",
      conclusion: "cancelled",
      steps: [],
    },
  ];
  /** The fixture's run stood down for the run `minutes` later; `runs` are what reading by ID finds. */
  const handedTo = (minutes: number, ...runs: Run[]) => ({
    jobsOf: (run: Run): Job[] =>
      run.id === stoodDown.id ? markFor(stoodDown.id + minutes) : [],
    runOf: (id: number) => runs.find((run) => run.id === id),
  });

  test("the fixture's run has the time it was created", () => {
    expect(stoodDown.created_at).toBeTruthy();
  });

  // Codex's review of this change: a later commit in the batch can fix or revert a break in this
  // one, so the batch's pass says nothing about this commit's own tree.
  test("the batch run passed: not green, naming the batch's commit to ship", () => {
    const batch = later(3, {});
    const { jobsOf, runOf } = handedTo(3, batch);
    const result = verdict(shaOf(list), list, jobsOf, runOf);
    expect(result).toMatchObject({ state: "red", batch: "passed" });
    expect(result.why).toContain(batch.head_sha);
    expect(result.why).toContain(batch.html_url);
  });

  test("the batch run still going: not green, with nothing to wait for; a release cut goes on", () => {
    const { jobsOf, runOf } = handedTo(
      3,
      later(3, { status: "in_progress", conclusion: null }),
    );
    expect(verdict(shaOf(list), list, jobsOf, runOf)).toMatchObject({
      state: "red",
      batch: "running",
    });
    expect(cutVerdict(shaOf(list), list, jobsOf, runOf).go).toBe(true);
  });

  // Independent review of this change: A and B handed over to C, which failed; while B still
  // waited, the next run after A was B, in progress, and the cut went on though C was red. The mark
  // now names C, read by its ID.
  test("the run it names failed, though the run right after it is still going: red, and a release cut stops", () => {
    const b = later(1, { status: "in_progress", conclusion: null });
    const c = later(4, { conclusion: "failure" });
    const { jobsOf, runOf } = handedTo(4, b, c);
    const result = verdict(shaOf(list), list, jobsOf, runOf);
    expect(result).toMatchObject({ state: "red", batch: "failed" });
    expect(result.why).toContain(c.html_url);
    expect(cutVerdict(shaOf(list), list, jobsOf, runOf).go).toBe(false);
  });

  // Independent review of this change: B tested A and A stood down; then B was run again in full,
  // and that attempt stood down for C. The guards read B as it stands, cancelled, and block.
  test("the run it names was run again and stood down itself: a batch that did not pass, and a cut stops, though the next one passed", () => {
    const rerunB = later(3, {
      conclusion: "cancelled",
      run_attempt: 2,
    } as Partial<Run>);
    const c = later(6, {});
    const { jobsOf, runOf } = handedTo(3, rerunB, c);
    const result = verdict(shaOf(list), list, jobsOf, runOf);
    expect(result).toMatchObject({ state: "red", batch: "failed" });
    expect(result.why).toContain(rerunB.html_url);
    expect(cutVerdict(shaOf(list), list, jobsOf, runOf).go).toBe(false);
  });

  test("a batch run created the same second as another is read by its ID, not by time", () => {
    const same = later(0, { id: stoodDown.id + 7, conclusion: "success" });
    const { jobsOf, runOf } = handedTo(7, same);
    expect(verdict(shaOf(list), list, jobsOf, runOf)).toMatchObject({
      state: "red",
      batch: "passed",
    });
  });

  test.each([
    ["cannot be read", () => undefined],
    ["is an earlier run", () => later(-3, { id: stoodDown.id - 3 })],
    ["is not a push run on main", () => later(3, { event: "pull_request" })],
  ] as [string, () => Run | undefined][])(
    "the run it names %s: red, and a release cut stops",
    (_why, named) => {
      const jobsOf = (run: Run) =>
        run.id === stoodDown.id ? markFor(stoodDown.id + 3) : [];
      const runOf = () => named();
      const result = verdict(shaOf(list), list, jobsOf, runOf);
      expect(result.state).toBe("red");
      expect("batch" in result).toBe(false);
      expect(cutVerdict(shaOf(list), list, jobsOf, runOf).go).toBe(false);
    },
  );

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
    const runOf = () => later(3, {});
    const result = verdict(shaOf(list), list, timedOut, runOf);
    expect(result.state).toBe("red");
    expect("batch" in result).toBe(false);
    expect(cutVerdict(shaOf(list), list, timedOut, runOf).go).toBe(false);
  });

  test.each([
    [
      "its cancel failed, so settle passed and its browser jobs went ahead, then one hit its time limit",
      [
        { ...markFor(0)[0], conclusion: "success" },
        {
          name: "app (real browser, Chromium) (shard 3 of 8)",
          status: "completed",
          conclusion: "cancelled",
          steps: [{ name: "Run the tests", conclusion: "cancelled" }],
        },
      ],
    ],
    [
      "a browser job of it started, though settle was cancelled",
      [
        markFor(0)[0],
        {
          name: "app (real browser)",
          status: "completed",
          conclusion: "cancelled",
          steps: [{ name: "Set up job", conclusion: "success" }],
        },
      ],
    ],
    [
      "the mark names no run",
      [
        {
          ...markFor(0)[0],
          steps: [
            {
              name: "Stood down for main's batch: run ",
              conclusion: "success",
            },
          ],
        },
      ],
    ],
  ] as [string, Job[]][])(
    "a mark with no stand-down after it (%s): red, and stops a release cut",
    (_why, jobsOfIt) => {
      const jobsOf = (run: Run) => (run.id === stoodDown.id ? jobsOfIt : []);
      const runOf = () => later(3, {});
      const result = verdict(shaOf(list), list, jobsOf, runOf);
      expect(result.state).toBe("red");
      expect("batch" in result).toBe(false);
      expect(cutVerdict(shaOf(list), list, jobsOf, runOf).go).toBe(false);
    },
  );

  test("a release cut goes on once the batch passed, and stops once it failed", () => {
    const passed = handedTo(3, later(3, {}));
    expect(cutVerdict(shaOf(list), list, passed.jobsOf, passed.runOf).go).toBe(
      true,
    );
    const failed = handedTo(3, later(3, { conclusion: "failure" }));
    expect(cutVerdict(shaOf(list), list, failed.jobsOf, failed.runOf).go).toBe(
      false,
    );
  });

  test("the mark the guards read is the name ci.yml gives the step", () => {
    const ci = Bun.YAML.parse(
      readFileSync(
        join(import.meta.dir, "..", ".github", "workflows", "ci.yml"),
        "utf8",
      ),
    ) as { jobs: { settle: { steps: { name?: string }[] } } };
    expect(ci.jobs.settle.steps.map((step) => step.name)).toContain(
      `Stood down for main's batch: run ${"$"}{{ steps.wait.outputs.batch }}`,
    );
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

describe("every job that waits for main-green has time for the whole wait", () => {
  // Review of this change: main's browser jobs run in batches (scripts/ci-settle.ts), up to 20
  // minutes after a push and then their own time, so a dispatch right after a push waits longer
  // for CI than the 15 and 20 minutes security-floor, mobile-build and mobile-update gave the job.
  // A job that ships only a release tag finds CI's answer there already (Publish release's own
  // gate), and waits for nothing.
  const RELEASE_TAG_ONLY: Record<string, string> = {
    "desktop-shell-updates.yml release-tag":
      "dispatched from a release tag only",
    "desktop-signing.yml publish": "a release tag's dispatch only",
    "publish-release.yml signed-installers":
      "Publish release's release commit, after its own call of CI passed there",
    "release-signing.yml attach-native": "a release tag's dispatch only",
    "desktop-macos-signing.yml publish":
      "a pushed release tag or a release tag's dispatch only",
  };
  type Step = { uses?: string; with?: Record<string, string> };
  type WorkflowJob = { "timeout-minutes"?: number | string; steps?: Step[] };
  const dir = join(import.meta.dir, "..", ".github", "workflows");
  const waiting = readdirSync(dir)
    .filter((file) => file.endsWith(".yml"))
    .flatMap((file) =>
      Object.entries(
        (
          Bun.YAML.parse(readFileSync(join(dir, file), "utf8")) as {
            jobs?: Record<string, WorkflowJob>;
          }
        ).jobs ?? {},
      ).flatMap(([id, job]) =>
        (job.steps ?? [])
          .filter(
            (step) =>
              step.uses === "$/.github/actions/main-green" &&
              (step.with?.mode ?? "wait") === "wait",
          )
          .map((step) => ({
            key: `${file} ${id}`,
            timeout: Number(job["timeout-minutes"]),
            wait: Number(step.with?.["wait-minutes"] ?? 60),
          })),
      ),
    );

  test("the workflows that dispatch from main are among them", () => {
    const keys = waiting.map((one) => one.key);
    for (const key of [
      "security-floor.yml sign",
      "mobile-build.yml build",
      "mobile-update.yml update",
    ])
      expect(keys).toContain(key);
  });

  // A main commit's longest path to a verdict, from ci.yml's own limits: its window (20 minutes),
  // a handoff (15, ending in its own browser jobs), the slowest real-browser job's limit on main's
  // push, then verify's, and 5 minutes for runners to start. A target, not a promise: a runner's
  // queue has no limit, and past the wait main-green fails, so nothing ships unchecked.
  const ciJobs = (
    Bun.YAML.parse(readFileSync(join(dir, "ci.yml"), "utf8")) as {
      jobs: Record<
        string,
        { name?: string; "timeout-minutes"?: number | string }
      >;
    }
  ).jobs;
  // On main's push, an expression's last number (`... && 60 || 30`): the same-repository limit.
  const minutesOf = (limit: number | string | undefined) =>
    Number(String(limit ?? "").match(/(\d+)\D*$/)?.[1] ?? Number.NaN);
  const slowestBrowser = Math.max(
    ...Object.values(ciJobs)
      .filter((one) => (one.name ?? "").startsWith("app (real browser"))
      .map((one) => minutesOf(one["timeout-minutes"])),
  );
  const LONGEST_PATH =
    20 +
    15 +
    slowestBrowser +
    minutesOf(ciJobs.verify?.["timeout-minutes"]) +
    5;

  test("the longest path is read from ci.yml", () => {
    expect(slowestBrowser).toBe(30);
    expect(LONGEST_PATH).toBe(85);
  });

  test.each(waiting.map((one) => [one.key, one] as const))("%s", (key, one) => {
    if (RELEASE_TAG_ONLY[key]) return;
    expect({
      key,
      waitsLongEnough: one.wait >= LONGEST_PATH,
      hasTimeForItsWork: one.timeout >= one.wait + 15,
    }).toEqual({ key, waitsLongEnough: true, hasTimeForItsWork: true });
  });
});
