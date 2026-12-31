import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type Commit,
  comparedCommits,
  decide,
  findCulprit,
  type Job,
  type Run,
  issueBody,
  marker,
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

/** The compare's one commit, landed on `parent`. */
const onto = (parent: string): Commit[] =>
  commits.map((commit) => ({ ...commit, parents: [{ sha: parent }] }));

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
      [parent, ...onto(parent.sha)],
    );
    expect(culprit.kind).toBe("suspects");
    if (culprit.kind === "suspects")
      expect(culprit.suspects).toEqual([parent.sha, RED.head_sha]);
  });
});

describe("a pull request merged with its branch's own commits", () => {
  // Merge commits only since 24 Dec 2026: GitHub's compare lists the branch's commits, oldest first,
  // before the merge, and pages them. None of them has a run on main.
  const green = byId(48713509434).head_sha;
  const branch: Commit[] = Array.from({ length: 243 }, (_, n) => ({
    sha: String(n + 1).padStart(40, "b"),
    parents: [{ sha: n ? String(n).padStart(40, "b") : "a".repeat(40) }],
  }));
  const merge: Commit = {
    sha: RED.head_sha,
    parents: [{ sha: green }, { sha: branch.at(-1)?.sha ?? "" }],
  };
  const all = [...branch, merge];
  const github = (path: string) => {
    const query = new URL(path, "https://api.github.com").searchParams;
    const from = (Number(query.get("page")) - 1) * 100;
    return { ahead_by: all.length, commits: all.slice(from, from + 100) };
  };

  test("the merge is the culprit, read past the compare's first page", () => {
    const compared = comparedCommits(github, "repos/o/r/compare/a...b");
    expect(compared).toHaveLength(244);
    expect(findCulprit(RED, runs, compared)).toMatchObject({
      kind: "pinned",
      sha: RED.head_sha,
      green,
    });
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
      [first, second, ...onto(second.sha)],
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
      // The culprit's warning is `gh pr comment`: GraphQL's addComment needs pull-requests write.
      "pull-requests": "write",
    });
    expect(revert?.permissions).toEqual({
      contents: "write",
      // Only reads: the revert's checks start from the CI App's push (scripts/bot-prs.test.ts).
      actions: "read",
      "pull-requests": "write",
      issues: "write",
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
