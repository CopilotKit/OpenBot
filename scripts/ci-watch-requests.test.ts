import { afterAll, describe, expect, test } from "bun:test";
import {
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fold, type Ledger, type Recorded, writeLedger } from "./ci-budget";

/**
 * CI watch runs after every run of CI, and the Actions token it uses has 1,000 API requests an
 * hour for the whole repository, shared with every other workflow. So each run of it makes a few
 * requests, whatever the history: it reads the run it watches, and keeps the last runs' times in
 * the record issue rather than reading those runs again. And when GitHub refuses (a rate limit), it
 * warns and stops green rather than failing for GitHub's sake.
 *
 * scripts/ci-watch.ts runs here as it runs in CI, against a stand-in for `gh api`
 * (ci-watch.fixtures/fake-gh.ts) that answers from real runs of this repository's CI and counts
 * every request.
 */

const ROOT = join(import.meta.dir, "..");
const REPOSITORY = "CopilotKit/OpenBot";
const runs = (file: string) =>
  JSON.parse(
    readFileSync(join(import.meta.dir, "ci-budget.fixtures", file), "utf8"),
  ) as Recorded[];
const mergeQueue = runs("merge-queue-runs.json");
const pullRequests = runs("pull-request-runs.json");

const dir = mkdtempSync(join(tmpdir(), "ci-watch-requests-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
writeFileSync(
  join(dir, "gh"),
  `#!/bin/sh\nexec bun "${join(import.meta.dir, "ci-watch.fixtures", "fake-gh.ts")}" "$@"\n`,
);
chmodSync(join(dir, "gh"), 0o755);

type Issue = {
  number: number;
  title: string;
  state: string;
  body?: string;
  labels: string[];
};

/** Runs CI watch on one run, as the workflow_run event hands it over; its requests and its exit. */
function watch(
  watched: Recorded,
  world: { issues?: Issue[]; fail?: boolean; earlier?: Recorded[] } = {},
  args: string[] = [],
) {
  const name = `${watched.run.id}-${Math.random().toString(36).slice(2)}`;
  const worldFile = join(dir, `${name}.world.json`);
  const log = join(dir, `${name}.log`);
  const event = join(dir, `${name}.event.json`);
  writeFileSync(
    worldFile,
    JSON.stringify({
      runs: [watched, ...(world.earlier ?? [])],
      issues: world.issues ?? [],
      fail: world.fail,
    }),
  );
  writeFileSync(log, "");
  writeFileSync(event, JSON.stringify({ workflow_run: watched.run }));
  const result = Bun.spawnSync(["bun", "scripts/ci-watch.ts", ...args], {
    cwd: ROOT,
    env: {
      ...process.env,
      PATH: `${dir}:${process.env.PATH}`,
      GITHUB_REPOSITORY: REPOSITORY,
      GITHUB_EVENT_PATH: event,
      GITHUB_STEP_SUMMARY: "",
      FAKE_GH_WORLD: worldFile,
      FAKE_GH_LOG: log,
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const requests = readFileSync(log, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as string[]);
  return {
    exit: result.exitCode,
    out: result.stdout.toString(),
    err: result.stderr.toString(),
    requests,
  };
}

const [newest, ...older] = mergeQueue as [Recorded, ...Recorded[]];
const ledger: Ledger = [...older]
  .reverse()
  .reduce<Ledger>((so, { run, jobs }) => fold(so, run, jobs), { jobs: {} });
const record: Issue = {
  number: 3001,
  title: "CI budget record: CI",
  state: "open",
  body: `The record.\n\n${writeLedger(ledger)}`,
  labels: ["ci-budget"],
};
const webkit: Issue = {
  number: 2790,
  title: "CI over budget: CI / app (real browser, WebKit) (shard N of N)",
  state: "open",
  labels: ["ci-budget"],
};
const setupWindow: Issue = {
  number: 2643,
  title: "CI over budget: CI / app (real browser, desktop setup window)",
  state: "open",
  labels: ["ci-budget"],
};

/** The issues of the jobs these runs have over budget, already open. */
const overIssues: Issue[] = [
  webkit,
  setupWindow,
  {
    number: 3002,
    title: "CI over budget: CI / (whole run in the merge queue)",
    state: "open",
    labels: ["ci-budget"],
  },
];

describe("a run in the merge queue", () => {
  test("is measured from the record, in four requests, however many runs the medians span", () => {
    // Every earlier run is there to be read, as on GitHub; CI watch must not need to.
    const { exit, requests, out, err } = watch(newest, {
      issues: [record, ...overIssues],
      earlier: older,
    });
    // The run's jobs, an earlier failed run of its commit (for flakes), the open ci-budget issues,
    // and the record's update. No other run's jobs.
    expect(requests).toHaveLength(4);
    expect(err).not.toContain("gh:");
    expect(
      requests.filter((r) => r.some((a) => /\/runs\/\d+\/jobs/.test(a))),
    ).toHaveLength(1);
    const update = requests.find((r) =>
      r.includes(`repos/${REPOSITORY}/issues/3001`),
    );
    const body = update?.find((a) => a.startsWith("body=")) ?? "";
    // The record now holds this run's time first.
    expect(body).toContain(`"run":${newest.run.id}`);
    // Over budget, its issues already open: CI watch says so without a request more, as a warning
    // and the issue, and stays green. A red CI watch marks main not green, and Staging deploys only
    // a green commit of main (backend's scripts/staging-green.ts reads this repository too).
    expect(out).toContain("still over, #2790");
    expect(out).toContain("::warning title=CI over budget::");
    expect(exit).toBe(0);
  });

  test("with no record yet, starts one, and closes nothing it has not measured", () => {
    const { requests } = watch(newest, { issues: [webkit] });
    expect(requests).toHaveLength(4);
    const created = requests.find((r) =>
      r.includes("title=CI budget record: CI"),
    );
    expect(created).toBeDefined();
    expect(requests.some((r) => r.includes("state=closed"))).toBe(false);
  });

  test("closes at most five stale issues in one run", () => {
    const stale = Array.from({ length: 12 }, (_, i) => ({
      number: 4000 + i,
      title: `CI over budget: CI / a pull request's own job ${i}`,
      state: "open",
      labels: ["ci-budget"],
    }));
    const { requests } = watch(newest, {
      issues: [record, ...overIssues, ...stale],
    });
    const closed = requests.filter((r) => r.includes("state=closed"));
    expect(closed).toHaveLength(5);
    // Four, then a comment and a close for each of the five: 14, never two per stale issue.
    expect(requests).toHaveLength(4 + 2 * 5);
  });

  test("a job newly over budget costs three requests, once: its issue is opened", () => {
    const { requests } = watch(newest, { issues: [record] });
    // Three jobs newly over: for each, the ci-budget issues (to reopen one closed), the new issue,
    // and the check for one opened at the same moment.
    expect(requests).toHaveLength(4 + 3 * 3);
  });
});

test("a pull request's run reads its own jobs and nothing more", () => {
  const [run] = pullRequests as [Recorded];
  const { exit, requests } = watch(run);
  expect(requests.length).toBeLessThanOrEqual(2);
  expect(exit).toBe(0);
});

test("a pull request from a branch older than the budget's limits is not counted, and does not crash", () => {
  // In openbot-backend, run 47517953953 crashed CI watch: the pull request's own
  // .github/ci-budgets.json, from a branch cut before the limits (#2988 here), had none ("undefined
  // is not an object (evaluating 'file.limits[key]')"). This is this repository's file as it was
  // then, with this repository's workflows beside it.
  const [run] = pullRequests as [Recorded];
  const tree = mkdtempSync(join(dir, "old-branch-"));
  mkdirSync(join(tree, ".github"), { recursive: true });
  cpSync(
    join(ROOT, ".github", "workflows"),
    join(tree, ".github", "workflows"),
    {
      recursive: true,
    },
  );
  writeFileSync(
    join(tree, ".github", "ci-budgets.json"),
    readFileSync(
      join(import.meta.dir, "ci-budget.fixtures", "budgets-before-limits.json"),
      "utf8",
    ),
  );
  const { exit, out, err } = watch(run, {}, ["--tree", tree]);
  expect(err).not.toContain("TypeError");
  expect(exit).toBe(0);
  expect(out).toContain("predates them");
});

test("when GitHub refuses (a rate limit), CI watch warns and stops green", () => {
  const { exit, out, requests } = watch(newest, { fail: true });
  expect(exit).toBe(0);
  expect(out).toContain("::warning title=CI watch stopped::");
  expect(out).toContain("rate limit");
  expect(requests).toHaveLength(1);
});
