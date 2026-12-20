import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type Commit,
  decide,
  elsewhereCandidates,
  type FileAnnotation,
  failedJobs,
  failingFiles,
  findCulprit,
  issueBody,
  issueKey,
  type Job,
  landedAt,
  marker,
  type Run,
  redElsewhere,
  revertBody,
} from "./main-red-revert";

// Each test starts processes (scripts/test-timeouts.test.ts): a loaded runner's spawns take longer than bun's 5 s.
setDefaultTimeout(30_000);

// Runs, commits and jobs read from the GitHub API on 11 December 2026 (scripts/fixtures/main-red-revert):
// CI's push runs on main, the commits between v1.2.16's green run (21537cc7c) and the first red one
// (c1c2776f1), and that red run's jobs.
const ROOT = join(import.meta.dir, "..");
const FIX = join(import.meta.dir, "fixtures/main-red-revert");
const read = <T>(name: string) =>
  JSON.parse(readFileSync(join(FIX, name), "utf8")) as T;
const runs = read<{ workflow_runs: Run[] }>("runs.json").workflow_runs;
const commits = read<Commit[]>("compare.json");
const jobs = read<{ jobs: Job[] }>("jobs.json").jobs;
const byId = (id: number) => {
  const run = runs.find((r) => r.id === id);
  if (!run) throw new Error(`no run ${id} in the fixture`);
  return run;
};

const RED = byId(48715192171); // c1c2776f1, failed on its first attempt
const FLAKE = byId(48658904649); // 556d7771f failed; 806c83716 passed after it

describe("decide, on CI's real runs on main", () => {
  test("a red first attempt reruns its failed jobs once", () => {
    expect(decide(RED, runs).action).toBe("rerun");
  });
  test("red again on the rerun acts", () => {
    expect(decide({ ...RED, run_attempt: 2 }, runs).action).toBe("act");
  });
  test("a red run that a newer push run passed after is left alone: main is green again", () => {
    expect(decide({ ...FLAKE, run_attempt: 2 }, runs).action).toBe("ignore");
  });
  test("cancelled, superseded and passing runs, and runs off main, are left alone", () => {
    expect(decide({ ...RED, conclusion: "cancelled" }, runs).action).toBe(
      "ignore",
    );
    expect(decide({ ...RED, conclusion: "success" }, runs).action).toBe(
      "ignore",
    );
    expect(
      decide({ ...RED, event: "pull_request", run_attempt: 2 }, runs).action,
    ).toBe("ignore");
    expect(
      decide({ ...RED, head_branch: "release/1.2", run_attempt: 2 }, runs)
        .action,
    ).toBe("ignore");
  });
});

describe("findCulprit, on CI's real runs on main", () => {
  test("one commit between the last green run and the red one is the culprit", () => {
    expect(findCulprit(RED, runs, commits)).toEqual({
      kind: "pinned",
      sha: RED.head_sha,
      green: byId(48713509434).head_sha,
      firstRed: RED.head_sha,
    });
  });
  test("a commit whose run was cancelled before it is a suspect too: nothing is pinned", () => {
    const parent = { sha: "0".repeat(40), parents: [] };
    const culprit = findCulprit(
      RED,
      [
        ...runs,
        {
          ...RED,
          id: 1,
          head_sha: parent.sha,
          conclusion: "cancelled",
          created_at: "2026-12-11T04:40:00Z",
        },
      ],
      [parent, ...commits],
    );
    expect(culprit.kind).toBe("suspects");
    if (culprit.kind === "suspects")
      expect(culprit.suspects).toEqual([parent.sha, RED.head_sha]);
  });
});

describe("a red batch names every commit in it", () => {
  // Main's real-browser jobs run in batches (scripts/ci-settle.ts, mainBatch): the commits before
  // the batch's own stood down, their runs cancelled. The red batch run's culprit is any of them.
  test("two commits that stood down and the batch's own: all three are suspects, oldest first", () => {
    const first = { sha: "1".repeat(40), parents: [] };
    const second = { sha: "2".repeat(40), parents: [{ sha: first.sha }] };
    const stoodDown = (commit: { sha: string }, id: number, at: string) => ({
      ...RED,
      id,
      head_sha: commit.sha,
      conclusion: "cancelled",
      created_at: at,
    });
    const culprit = findCulprit(
      RED,
      [
        ...runs,
        stoodDown(first, 1, "2026-12-11T04:38:00Z"),
        stoodDown(second, 2, "2026-12-11T04:40:00Z"),
      ],
      [first, second, ...commits],
    );
    expect(culprit).toEqual({
      kind: "suspects",
      suspects: [first.sha, second.sha, RED.head_sha],
      green: byId(48713509434).head_sha,
      firstRed: RED.head_sha,
    });
  });
});

describe("what the revert and the issue say", () => {
  const failed = jobs.filter((job) => job.conclusion === "failure");
  test("the revert names every failed job with its log, and carries its marker", () => {
    const body = revertBody({
      run: RED,
      jobs,
      culpritSha: RED.head_sha,
      pr: { number: 3468, title: "Release 1.2.16" },
      green: byId(48713509434).head_sha,
    });
    expect(failed.length).toBeGreaterThan(0);
    for (const job of failed) expect(body).toContain(job.html_url);
    expect(body).toContain(RED.html_url);
    expect(body).toContain(marker(RED.workflow_id, RED.head_sha));
  });
  test("the issue for a pinned culprit names its pull request and the revert", () => {
    const body = issueBody({
      run: RED,
      jobs,
      culprit: findCulprit(RED, runs, commits),
      prs: [{ sha: RED.head_sha, number: 3468, author: "someone" }],
      revertUrl: "https://github.com/o/r/pull/1",
    });
    expect(body).toContain("#3468");
    expect(body).toContain("https://github.com/o/r/pull/1");
    expect(body).toContain(marker(RED.workflow_id, RED.head_sha));
  });
});

// FOUND 17 DECEMBER 2026: a Go toolchain download failed scripts/flaky-tests-runners.test.ts on pull
// request after pull request. CI's push run of #4258 (649a3e841) was the first on main to meet it,
// failed again on its rerun, and the revert bot opened #4264 against #4258, which was innocent. Read
// from the GitHub API that day (scripts/fixtures/main-red-revert-4264): CI's push runs on main, the
// commits between the green 74da9f5b0 and 649a3e841, the pull request runs that failed in the 12 hours
// before 649a3e841 landed, and the jobs and annotations of the red run and the newest of those.
describe("red without the culprit too: no revert (#4264)", () => {
  const DAY = join(import.meta.dir, "fixtures/main-red-revert-4264");
  const day = <T>(name: string) =>
    JSON.parse(readFileSync(join(DAY, name), "utf8")) as T;
  const mainRuns = day<{ workflow_runs: Run[] }>("runs.json").workflow_runs;
  const dayCommits = day<Commit[]>("compare.json");
  const pullRuns = day<{ workflow_runs: Run[] }>(
    "pull-runs.json",
  ).workflow_runs;
  const jobsBy = day<Record<string, Job[]>>("jobs.json");
  const annotationsBy =
    day<Record<string, FileAnnotation[]>>("annotations.json");
  const read = {
    jobs: (run: Run) => {
      const jobs = jobsBy[run.id];
      if (!jobs) throw new Error(`run ${run.id} not recorded`);
      return jobs;
    },
    annotations: (job: Job) => {
      const annotations = annotationsBy[job.id];
      if (!annotations) throw new Error(`job ${job.id} not recorded`);
      return annotations;
    },
  };
  const red = mainRuns.find((run) => run.id === 50121085172) as Run;
  const CULPRIT = "649a3e841cc7ca362fb6624bcd70746901584ca4";
  const files = [
    ...new Set(
      failedJobs(read.jobs(red)).flatMap((job) =>
        failingFiles(read.annotations(job)),
      ),
    ),
  ].sort();
  const landed = landedAt(CULPRIT, dayCommits, mainRuns, red);

  test("the culprit search alone pins #4258 and reverts it, as it did", () => {
    expect(decide(red, mainRuns).action).toBe("act");
    expect(findCulprit(red, mainRuns, dayCommits)).toMatchObject({
      kind: "pinned",
      sha: CULPRIT,
    });
  });

  test("the red run's failing test is named from its annotations, and the culprit's landing from its commit", () => {
    expect(files).toEqual(["scripts/flaky-tests-runners.test.ts"]);
    expect(landed).toBe("2026-12-17T18:02:34.000Z");
  });

  test("the same test failed on #4261's guards run, started before #4258 landed: red elsewhere, so no revert", () => {
    const candidates = elsewhereCandidates(pullRuns, {
      sha: CULPRIT,
      landed,
      pull: 4258,
    });
    const elsewhere = redElsewhere(files, candidates, read);
    expect(elsewhere?.run.id).toBe(50120110088);
    expect(elsewhere?.run.pull_requests?.map((p) => p.number)).toEqual([4261]);
    expect(elsewhere?.files).toEqual(["scripts/flaky-tests-runners.test.ts"]);
    if (!elsewhere) return;
    const culprit = findCulprit(red, mainRuns, dayCommits);
    const body = issueBody({
      run: red,
      jobs: read.jobs(red),
      culprit,
      prs: [{ sha: CULPRIT, number: 4258, author: "someone" }],
      elsewhere,
    });
    expect(body).toContain(elsewhere.job.html_url);
    expect(body).not.toContain("Culprit:");
    expect(body).not.toContain("Revert:");
    expect(body).toContain(
      marker(red.workflow_id, "elsewhere:scripts/flaky-tests-runners.test.ts"),
    );
    expect(issueKey(red, culprit, elsewhere)).toBe(
      "elsewhere:scripts/flaky-tests-runners.test.ts",
    );
  });

  test("the culprit's own pull request's runs, and runs that started after it landed, prove nothing", () => {
    const own = pullRuns.map((run) => ({
      ...run,
      pull_requests: [{ number: 4258 }],
    }));
    expect(
      elsewhereCandidates(own, { sha: CULPRIT, landed, pull: 4258 }),
    ).toEqual([]);
    const later = pullRuns.map((run) => ({
      ...run,
      created_at: "2026-12-17T18:05:00Z",
    }));
    expect(
      elsewhereCandidates(later, { sha: CULPRIT, landed, pull: 4258 }),
    ).toEqual([]);
    // A fork's run lists no pull request: its branch is the culprit's.
    const fork = pullRuns.map((run) => ({
      ...run,
      pull_requests: [],
      head_branch: "the-culprits-branch",
    }));
    expect(
      elsewhereCandidates(fork, {
        sha: CULPRIT,
        landed,
        pull: 4258,
        branch: "the-culprits-branch",
      }),
    ).toEqual([]);
  });

  test("a red whose failures are not red elsewhere still reverts: a real culprit is still blamed", () => {
    const candidates = elsewhereCandidates(pullRuns, {
      sha: CULPRIT,
      landed,
      pull: 4258,
    });
    // A test file nobody else failed (Dec 11's real culprit broke its own tests).
    expect(
      redElsewhere(["app/tests/only-the-culprit.test.ts"], candidates, {
        ...read,
        // Runs past the recorded ones failed in no test file.
        jobs: (run) => jobsBy[run.id] ?? [],
      }),
    ).toBeUndefined();
    // A failure that names no test file (a build step) is never matched.
    expect(redElsewhere([], candidates, read)).toBeUndefined();
  });

  test("a step's exit code and a summary on .github name no test", () => {
    expect(
      failingFiles([
        { path: ".github", annotation_level: "failure", message: "exit 1" },
        { path: ".github/workflows/ci.yml", annotation_level: "failure" },
        { path: "scripts/a.test.ts", annotation_level: "notice" },
        { path: "scripts/b.test.ts", annotation_level: "failure" },
        { path: "scripts/b.test.ts", annotation_level: "failure" },
      ]),
    ).toEqual(["scripts/b.test.ts"]);
  });
});

// CI of CI: the workflow is wired to main's CI, with the least it needs.
type Step = { run?: string; env?: Record<string, string> };
type Job_ = {
  "runs-on": string;
  if?: string;
  permissions?: Record<string, string>;
  steps: Step[];
};
const workflow = Bun.YAML.parse(
  readFileSync(join(ROOT, ".github/workflows/main-red-revert.yml"), "utf8"),
) as {
  on: {
    workflow_run: { workflows: string[]; types: string[]; branches: string[] };
  };
  permissions: Record<string, string>;
  env: Record<string, string>;
  jobs: Record<string, Job_>;
};

describe("main-red-revert.yml", () => {
  test("runs when a workflow that runs on every push to main completes there", () => {
    const pushed = readdirSync(join(ROOT, ".github/workflows"))
      .filter((file) => file.endsWith(".yml"))
      .map(
        (file) =>
          Bun.YAML.parse(
            readFileSync(join(ROOT, ".github/workflows", file), "utf8"),
          ) as { name: string; on: Record<string, { branches?: string[] }> },
      )
      .filter((w) => w.on?.push?.branches?.includes("main"))
      .map((w) => w.name);
    expect(workflow.on.workflow_run.types).toEqual(["completed"]);
    expect(workflow.on.workflow_run.branches).toEqual(["main"]);
    expect(workflow.on.workflow_run.workflows).toEqual(["CI", "Desktop"]);
    for (const name of workflow.on.workflow_run.workflows)
      expect(pushed).toContain(name);
  });
  test("acts only on a red push run of this repository, never on a cancelled one", () => {
    for (const job of Object.values(workflow.jobs)) {
      expect(job.if).toContain("github.event.workflow_run.event == 'push'");
      expect(job.if).toContain(
        "github.event.workflow_run.head_repository.full_name == github.repository",
      );
      expect(job.if).not.toContain("cancelled");
      expect(job.if).toContain("'failure'");
    }
  });
  test("least permissions: none by default; write only in the job that needs it", () => {
    expect(workflow.permissions).toEqual({});
    const { rerun, revert } = workflow.jobs;
    expect(rerun?.permissions).toEqual({
      contents: "read",
      actions: "write",
      "pull-requests": "read",
      issues: "write",
      // The failed jobs' annotations: which tests failed, and whether they fail elsewhere too.
      checks: "read",
    });
    expect(revert?.permissions).toEqual({
      contents: "write",
      // Only reads: the revert's checks start from the CI App's push (scripts/bot-prs.test.ts).
      actions: "read",
      "pull-requests": "write",
      issues: "write",
      checks: "read",
    });
  });
  test("the revert is not merged unless AUTO_MERGE is switched on", () => {
    expect(workflow.env.AUTO_MERGE).toBe("false");
  });
  // Depot's smallest runner: each job calls the API for seconds (scripts/runner-class.test.ts).
  test("every job takes Depot's 2-core runner, by its label", () => {
    for (const job of Object.values(workflow.jobs)) {
      expect(job["runs-on"]).toBe("depot-ubuntu-24.04");
      expect(job["runs-on"]).not.toMatch(/vars\.|openbot-/);
    }
  });
});
