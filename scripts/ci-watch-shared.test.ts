/**
 * CI watch and the CI budget, kept once here for every repository that runs this CI process
 * (.github/shared-ci.json), with the behaviours each repository needs behind its own
 * .github/ci-budgets.json rather than in a copy of the scripts:
 * - `release legs`: a matrix with one leg per release in a support window is held to the releases
 *   the run's own window job printed, up to a ceiling under GitHub's 256, so a new release never puts
 *   a run over and a plan that starts more legs than there are releases does;
 * - `job count over budget`: `fail` (the default) fails CI watch's run; `report` warns and says so on
 *   the pull request, for a repository whose CI watch result shows on main's newest commit;
 * - both scripts read the repository they run in (CI_ROOT), never their own.
 *
 * Synthetic workflows and budgets throughout: the rules, not any one repository's numbers.
 */
import { afterAll, describe, expect, test, setDefaultTimeout } from "bun:test";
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
import {
  type BudgetFile,
  check,
  pullRequestJobs,
  type Recorded,
  readWindow,
  total,
} from "./ci-budget";
import { aggregate } from "./ci-watch";

// It starts real processes (scripts/test-timeouts.ts): 5x its slowest test (643 ms on a laptop), at least 15 s, not bun's default 5 s.
setDefaultTimeout(15_000);

const ROOT = join(import.meta.dir, "..");
const work = mkdtempSync(join(tmpdir(), "ci-watch-shared-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

/** A repository of its own: these workflow files and this budget file, nothing else. */
function repository(
  name: string,
  workflows: Record<string, string>,
  budgets: BudgetFile,
): string {
  const root = join(work, name);
  mkdirSync(join(root, ".github/workflows"), { recursive: true });
  for (const [file, text] of Object.entries(workflows))
    writeFileSync(join(root, ".github/workflows", file), text);
  writeFileSync(
    join(root, ".github/ci-budgets.json"),
    JSON.stringify(budgets, null, 2),
  );
  return root;
}

const RELEASES = `name: Releases
on: pull_request
jobs:
  window:
    name: release window
    runs-on: ubuntu-latest
    timeout-minutes: 5
    steps: [{ run: "echo" }]
  each:
    needs: window
    runs-on: ubuntu-latest
    timeout-minutes: 10
    strategy:
      matrix:
        release: \${{ fromJSON(needs.window.outputs.specs) }}
    steps: [{ run: "echo" }]
`;

const budgets = (limits: Partial<BudgetFile["limits"]> = {}): BudgetFile =>
  ({
    limits: {
      "pull request jobs": 100,
      "time limit": 30,
      "slowest job": 10,
      run: 15,
      "matrix legs": { "releases.yml/each": 20 },
      "release legs": {
        why: "one leg per release in the support window",
        "window job": "release window",
        ceiling: 40,
        matrices: { "releases.yml/each": "specs" },
      },
      ...limits,
    },
    workflows: {
      Releases: {
        run: 12,
        jobs: { "release window": 2, each: 8 },
      },
    },
  }) as unknown as BudgetFile;

describe("a release matrix is held to the run's own window", () => {
  const root = repository("releases", { "releases.yml": RELEASES }, budgets());
  const dir = join(root, ".github/workflows");
  const most = (window?: Record<string, number>) =>
    total(pullRequestJobs(dir, "example/repo", budgets(), window), "Releases");

  test("its window job's printed list is read from the log", () => {
    const log = [
      '2026-12-10T10:00:00.0000000Z specs: [{"release":"v2"},{"release":"v1"}]',
      "2026-12-10T10:00:01.0000000Z upgrades: not a list",
    ].join("\n");
    expect(readWindow(log, ["specs", "upgrades"])).toEqual({ specs: 2 });
  });

  test("the file check counts what is written down; a run counts its window, never past the ceiling", () => {
    // The window job and 20 legs, as written under `matrix legs`.
    expect(most()).toBe(21);
    // A run whose window had 7 releases: 7 legs are what its plan may start.
    expect(most({ specs: 7 })).toBe(8);
    // A window longer than the ceiling is held to the ceiling.
    expect(most({ specs: 300 })).toBe(41);
  });

  test("the budget file is held to its own rules", () => {
    expect(check(dir, "example/repo", budgets())).toEqual([]);
    const bad = budgets({
      "matrix legs": { "releases.yml/each": 50 },
      "release legs": {
        why: "",
        "window job": "release window",
        ceiling: 300,
        matrices: { "releases.yml/each": "specs", "releases.yml/gone": "x" },
      },
      "job count over budget": "shrug" as "fail",
    });
    expect(check(dir, "example/repo", bad)).toEqual(
      expect.arrayContaining([
        `"release legs" does not say why.`,
        `"release legs": a ceiling of 300, not under GitHub's 256 jobs a matrix.`,
        `releases.yml/gone: a release matrix with no number under "matrix legs" for the file check to count.`,
        `"job count over budget" is "shrug": it is "fail" or "report".`,
      ]),
    );
  });
});

describe("a pull request's run over its job count", () => {
  const [run] = JSON.parse(
    readFileSync(
      join(import.meta.dir, "ci-budget.fixtures", "pull-request-runs.json"),
      "utf8",
    ),
  ) as [Recorded];
  // The pull request's own files allow one job in its workflow; its run started many.
  const tree = repository(
    "tree",
    {
      "ci.yml": `name: ${run.run.name}\non: pull_request\njobs:\n  one:\n    runs-on: ubuntu-latest\n    timeout-minutes: 5\n    steps: [{ run: "echo" }]\n`,
    },
    budgets(),
  );
  const bin = join(work, "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(
    join(bin, "gh"),
    `#!/bin/sh\nexec bun "${join(import.meta.dir, "ci-watch.fixtures", "fake-gh.ts")}" "$@"\n`,
  );
  chmodSync(join(bin, "gh"), 0o755);

  /** CI watch, from this repository's copy, for a repository whose default branch says `mode`. */
  function watch(mode: "fail" | "report" | undefined) {
    const root = join(work, `root-${mode ?? "default"}`);
    mkdirSync(join(root, ".github"), { recursive: true });
    cpSync(join(ROOT, ".github/workflows"), join(root, ".github/workflows"), {
      recursive: true,
    });
    const file = JSON.parse(
      readFileSync(join(ROOT, ".github/ci-budgets.json"), "utf8"),
    ) as BudgetFile;
    if (mode) file.limits["job count over budget"] = mode;
    writeFileSync(join(root, ".github/ci-budgets.json"), JSON.stringify(file));
    const world = join(work, `${mode}.world.json`);
    const log = join(work, `${mode}.log`);
    const event = join(work, `${mode}.event.json`);
    writeFileSync(
      world,
      JSON.stringify({ runs: [run], issues: [], pulls: [{ number: 41 }] }),
    );
    writeFileSync(log, "");
    writeFileSync(event, JSON.stringify({ workflow_run: run.run }));
    const result = Bun.spawnSync(
      ["bun", join(ROOT, "scripts/ci-watch.ts"), "--tree", tree],
      {
        // Not this repository: the watch reads CI_ROOT's budgets, never its own folder's.
        cwd: work,
        env: {
          ...process.env,
          CI_ROOT: root,
          PATH: `${bin}:${process.env.PATH}`,
          GITHUB_REPOSITORY: "example/repo",
          GITHUB_EVENT_PATH: event,
          GITHUB_STEP_SUMMARY: "",
          GITHUB_OUTPUT: "",
          FAKE_GH_WORLD: world,
          FAKE_GH_LOG: log,
        },
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    const requests = readFileSync(log, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as string[]);
    return { exit: result.exitCode, out: result.stdout.toString(), requests };
  }
  const commented = (requests: string[][]) =>
    requests.some(
      (r) =>
        r.includes("repos/example/repo/issues/41/comments") &&
        r.includes("POST"),
    );

  test("fails CI watch by default, with its issue, and comments on nothing", () => {
    for (const mode of [undefined, "fail"] as const) {
      const { exit, requests } = watch(mode);
      expect({ mode, exit }).toEqual({ mode, exit: 1 });
      expect(
        requests.some(
          (r) => r.includes("repos/example/repo/issues") && r.includes("POST"),
        ),
      ).toBe(true);
      expect(commented(requests)).toBe(false);
    }
  });

  test("`report` keeps CI watch green, warns, and says so on the pull request", () => {
    const { exit, out, requests } = watch("report");
    expect(exit).toBe(0);
    expect(out).toContain("::warning title=CI job count over budget::");
    expect(commented(requests)).toBe(true);
  });

  // 12 Dec 2026: the backend's sweep commented on its End to end count issue six times in one tick,
  // and on each run's pull request, two or three requests a run. In a sweep's tick
  // (scripts/ci-tick.ts) the tick's runs go on the issue as one comment, and each pull request's
  // comment is written once, with its newest run's count, as the tick ends.
  test("in a sweep's tick, `report` writes one comment on the issue and one on the pull request, however many runs", () => {
    watch("report");
    const root = join(work, "root-report");
    const tick = mkdtempSync(join(work, "tick-"));
    const world = join(work, "tick.world.json");
    const second = {
      ...run,
      run: { ...run.run, id: run.run.id + 1, pull_requests: [{ number: 41 }] },
    };
    const first = {
      ...run,
      run: { ...run.run, pull_requests: [{ number: 41 }] },
    };
    writeFileSync(
      world,
      JSON.stringify({ runs: [first, second], issues: [], pulls: [] }),
    );
    const step = (args: string[], event?: string) => {
      const log = join(work, `tick-${Math.random().toString(36).slice(2)}.log`);
      writeFileSync(log, "");
      const result = Bun.spawnSync(
        ["bun", join(ROOT, "scripts/ci-watch.ts"), ...args],
        {
          cwd: work,
          env: {
            ...process.env,
            CI_ROOT: root,
            PATH: `${bin}:${process.env.PATH}`,
            GITHUB_REPOSITORY: "example/repo",
            GITHUB_EVENT_PATH: event ?? "",
            GITHUB_STEP_SUMMARY: "",
            GITHUB_OUTPUT: "",
            FAKE_GH_WORLD: world,
            FAKE_GH_LOG: log,
            CI_WATCH_TICK: tick,
          },
          stdout: "pipe",
          stderr: "pipe",
        },
      );
      expect(result.exitCode).toBe(0);
      return readFileSync(log, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as string[]);
    };
    const watched = [first, second].flatMap((one) => {
      const event = join(work, `tick-${one.run.id}.event.json`);
      writeFileSync(
        event,
        JSON.stringify({ workflow_run: one.run, earlier_failed_runs: [] }),
      );
      return step(["--tree", tree], event);
    });
    // Nothing said on the pull request, nor a second comment on the issue, until the tick's end.
    expect(watched.some((r) => r.some((a) => a.includes("issues/41")))).toBe(
      false,
    );
    expect(
      watched.filter((r) => r.some((a) => /\/issues\/\d+\/comments$/.test(a))),
    ).toEqual([]);
    const flushed = step(["--flush"]);
    const onIssue = flushed.filter(
      (r) =>
        r.some((a) => /issues\/9\d{4}\/comments$/.test(a)) &&
        r.includes("POST"),
    );
    expect(onIssue).toHaveLength(1);
    expect(onIssue[0]?.find((a) => a.startsWith("body="))).toContain(
      String(second.run.id),
    );
    // The pull request's comment: its comments read once, and written once.
    expect(
      flushed.filter((r) => r.some((a) => a.includes("issues/41/comments"))),
    ).toHaveLength(2);
    expect(commented(flushed)).toBe(true);
  });
});

describe("a release matrix's window job log is read only when it could change the verdict", () => {
  // Three jobs every push starts, the window job, and one leg per release.
  const root = repository(
    "window",
    {
      "releases.yml": `${RELEASES}${["a", "b", "c"]
        .map(
          (id) =>
            `  ${id}:\n    runs-on: ubuntu-latest\n    timeout-minutes: 5\n    steps: [{ run: "echo" }]\n`,
        )
        .join("")}`,
    },
    budgets(),
  );
  const bin = join(work, "bin-window");
  mkdirSync(bin, { recursive: true });
  writeFileSync(
    join(bin, "gh"),
    `#!/bin/sh\nexec bun "${join(import.meta.dir, "ci-watch.fixtures", "fake-gh.ts")}" "$@"\n`,
  );
  chmodSync(join(bin, "gh"), 0o755);

  /** A pull request's run of Releases that started these jobs; the log reads it made. */
  async function watchRun(names: string[]) {
    const job = (id: number, name: string) => ({
      id,
      name,
      run_attempt: 1,
      conclusion: "success",
      created_at: "2026-12-12T03:00:00Z",
      started_at: "2026-12-12T03:00:05Z",
      completed_at: "2026-12-12T03:01:00Z",
    });
    const recorded = {
      run: {
        id: 5000 + names.length,
        name: "Releases",
        workflow_id: 7,
        run_attempt: 1,
        conclusion: "success",
        head_sha: "a".repeat(40),
        head_branch: "feature",
        event: "pull_request",
        html_url: "https://github.com/example/repo/actions/runs/5000",
        created_at: "2026-12-12T03:00:00Z",
        head_repository: { full_name: "example/repo" },
        pull_requests: [{ number: 41 }],
      },
      jobs: names.map((name, i) => job(9000 + i, name)),
    };
    const logs: string[] = [];
    // The job log endpoint (fetched, not `gh api`), answering as the window job printed it.
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        logs.push(new URL(request.url).pathname);
        return new Response(
          `2026-12-12T03:00:10.0000000Z specs: ${JSON.stringify(
            Array.from({ length: 7 }, (_, i) => ({ release: `v${i}` })),
          )}\n`,
        );
      },
    });
    try {
      const world = join(work, `window-${names.length}.world.json`);
      const log = join(work, `window-${names.length}.log`);
      const event = join(work, `window-${names.length}.event.json`);
      writeFileSync(world, JSON.stringify({ runs: [recorded], issues: [] }));
      writeFileSync(log, "");
      writeFileSync(
        event,
        JSON.stringify({ workflow_run: recorded.run, earlier_failed_runs: [] }),
      );
      const child = Bun.spawn(
        ["bun", join(ROOT, "scripts/ci-watch.ts"), "--tree", root],
        {
          cwd: work,
          env: {
            ...process.env,
            CI_ROOT: root,
            PATH: `${bin}:${process.env.PATH}`,
            GITHUB_REPOSITORY: "example/repo",
            GITHUB_EVENT_PATH: event,
            GITHUB_API_URL: server.url.href.replace(/\/$/, ""),
            GH_TOKEN: "test-token",
            GITHUB_STEP_SUMMARY: "",
            GITHUB_OUTPUT: "",
            FAKE_GH_WORLD: world,
            FAKE_GH_LOG: log,
          },
          stdout: "pipe",
          stderr: "pipe",
        },
      );
      const [out, exit] = await Promise.all([
        new Response(child.stdout).text(),
        child.exited,
      ]);
      return { exit, out, logs };
    } finally {
      server.stop(true);
    }
  }

  test("a run that started no more jobs than its files allow with no release leg reads no log", async () => {
    // 4 jobs, and the files allow 4 with no release at all (a, b, c and the window job).
    const { exit, out, logs } = await watchRun([
      "release window",
      "a",
      "b",
      "c",
    ]);
    expect(exit).toBe(0);
    expect(logs).toEqual([]);
    expect(out).toContain("4 jobs started, within the 24");
  });

  test("a run with release legs reads its window, and is held to it", async () => {
    const { exit, out, logs } = await watchRun([
      "release window",
      "a",
      "b",
      "c",
      ...Array.from({ length: 7 }, (_, i) => `each (v${i})`),
    ]);
    expect(exit).toBe(0);
    expect(logs).toEqual(["/repos/example/repo/actions/jobs/9000/logs"]);
    expect(out).toContain("Held to its own window: 7 specs.");
    expect(out).toContain("11 jobs started, within the 11");
  });
});

test("a check that only adds up the others is never filed as a flaky job", () => {
  for (const name of [
    "verify",
    "tests",
    "checks / verify",
    "checks / tests",
    "verify (end to end)",
    "checks / verify (API)",
  ])
    expect({ name, aggregate: aggregate(name) }).toEqual({
      name,
      aggregate: true,
    });
  for (const name of ["tests (shard 1 of 5)", "verify failures", "lint"])
    expect({ name, aggregate: aggregate(name) }).toEqual({
      name,
      aggregate: false,
    });
});

describe("the budget check reads the repository it runs in, never its own", () => {
  test("from another folder, CI_ROOT's files are the ones checked", () => {
    const root = repository(
      "other",
      { "releases.yml": RELEASES },
      budgets({ "pull request jobs": 3 }),
    );
    const result = Bun.spawnSync(["bun", join(ROOT, "scripts/ci-budget.ts")], {
      cwd: work,
      env: { ...process.env, CI_ROOT: root, GITHUB_REPOSITORY: "example/repo" },
      stdout: "pipe",
      stderr: "pipe",
    });
    const out = result.stdout.toString();
    expect(out).toContain("can start 21 jobs (budget 3)");
    expect(out).toContain("over the budget of 3");
    expect(result.exitCode).toBe(1);
  });
});
