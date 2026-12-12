import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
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
  fold,
  type Ledger,
  type Recorded,
  readTree,
  writeLedger,
} from "./ci-budget";
import {
  type Annotation,
  due,
  FIRST_WINDOW_MINUTES,
  holdsOf,
  noteFor,
  type SweptRun,
  sweptTo,
  watchFor,
  windowOf,
} from "./ci-sweep";

// It starts real processes (scripts/test-timeouts.ts): 5x its slowest test (448 ms on a laptop), at least 15 s, not bun's default 5 s.
setDefaultTimeout(15_000);

/**
 * The CI sweep (scripts/ci-sweep.ts, .github/workflows/ci-sweep.yml) replaces a run of CI watch and
 * of Flaky tests per run of CI and Desktop. What must not change: every completed run is read, and
 * read once (a flaky-test comment per flake, never two; a run counted once towards a test's 60
 * clean runs), and a run over its run-level budget still turns something red.
 *
 * The runs here are real, as the Actions API listed them on 10 December 2026: CI's and Desktop's
 * completed runs, and the ticks of the merge queue's sweep, a scheduled workflow like this one
 * (ci-sweep.fixtures, trimmed to the fields read). The script runs as in CI, against a stand-in for
 * GitHub's API that answers from them and records each request.
 */

const ROOT = join(import.meta.dir, "..");
const REPOSITORY = "CopilotKit/OpenBot";
const FIXTURES = join(import.meta.dir, "ci-sweep.fixtures");
const fixture = <T>(file: string) =>
  JSON.parse(readFileSync(join(FIXTURES, file), "utf8")) as T;
type Listed = { workflow_runs: SweptRun[] };
const ciRuns = fixture<Listed>("ci-runs.json").workflow_runs;
const desktopRuns = fixture<Listed>("desktop-runs.json").workflow_runs;
const ticks = fixture<Listed>("sweep-runs.json").workflow_runs;
const tickJobs = fixture<{ jobs: { id: number }[] }>("sweep-jobs.json");
/** A real annotation, as the check run annotations API gives one. */
const [realNote] =
  fixture<(Annotation & Record<string, unknown>)[]>("annotations.json");
const all = [...ciRuns, ...desktopRuns];

/** A tick's notice, as GitHub keeps it: what the tick printed, in a real annotation's shape. */
const noticeOf = (to: string): Annotation => {
  const [, title, message] = /^::notice title=(.+?)::(.*)$/.exec(
    noteFor(to),
  ) as RegExpExecArray;
  return { ...realNote, title: title as string, message: message as string };
};

// Ticks, newest first: 23:57:01, 23:47:14, 23:38:35, 23:30:26.
const [t4, t3, t2, t1] = ticks as [SweptRun, SweptRun, SweptRun, SweptRun];
const started = (tick: SweptRun) => tick.run_started_at as string;

describe("the window", () => {
  test("starts where the tick before said it stopped, and ends when this one started", () => {
    const previous = sweptTo([realNote as Annotation, noticeOf(started(t3))]);
    expect(previous).toBe(started(t3));
    expect(windowOf(started(t4), previous)).toEqual({
      from: started(t3),
      to: started(t4),
    });
  });

  test("with no earlier notice, is the last half hour", () => {
    expect(sweptTo([realNote as Annotation])).toBeUndefined();
    const { from, to } = windowOf(started(t4));
    expect(Date.parse(to) - Date.parse(from)).toBe(
      FIRST_WINDOW_MINUTES * 60_000,
    );
  });

  test("ticks one after another read every completed run once", () => {
    const windows = [
      windowOf(started(t2), started(t1)),
      windowOf(started(t3), started(t2)),
      windowOf(started(t4), started(t3)),
    ];
    const read = windows.flatMap((w) =>
      due(all, w).map((r) => `${r.id}/${r.run_attempt}`),
    );
    expect(new Set(read).size).toBe(read.length);
    const whole = due(all, { from: started(t1), to: started(t4) }).map(
      (r) => `${r.id}/${r.run_attempt}`,
    );
    expect(read.sort()).toEqual(whole.sort());
    expect(whole.length).toBeGreaterThan(5);
  });

  test("a re-run's new attempt is read again, in the window it completed in", () => {
    // Run 48676573420's second attempt completed at 00:09:01, after these ticks: a later window.
    const rerun = ciRuns.find((r) => r.id === 48676573420) as SweptRun;
    expect(rerun.run_attempt).toBe(2);
    expect(due(all, { from: started(t1), to: started(t4) })).not.toContainEqual(
      rerun,
    );
    expect(
      due(all, { from: started(t4), to: "2026-12-11T00:10:00Z" }),
    ).toContainEqual(rerun);
  });

  test("a run listed twice (pages shifting under new runs) is read once, oldest completion first", () => {
    const window = windowOf(started(t4), started(t1));
    const once = due(all, window);
    expect(due([...all, ...all], window)).toEqual(once);
    const times = once.map((r) => Date.parse(r.updated_at));
    expect(times).toEqual([...times].sort((a, b) => a - b));
  });
});

// ---------------------------------------------------------------------------------------------
// Through the script.

const work = mkdtempSync(join(tmpdir(), "ci-sweep-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));
const bin = join(work, "bin");
mkdirSync(bin);
writeFileSync(
  join(bin, "gh"),
  `#!/bin/sh\nexec bun "${join(import.meta.dir, "ci-watch.fixtures", "fake-gh.ts")}" "$@"\n`,
);
chmodSync(join(bin, "gh"), 0o755);
// The repository CI watch holds runs to: this one's budgets and workflows, as main's one commit in
// a repository of its own with no remote, so no other commit's .github is fetched from anywhere.
const ciRoot = join(work, "root");
mkdirSync(ciRoot);
cpSync(join(ROOT, ".github"), join(ciRoot, ".github"), { recursive: true });
const git = (...args: string[]) =>
  Bun.spawnSync(
    [
      "git",
      "-C",
      ciRoot,
      "-c",
      "user.name=CI",
      "-c",
      "user.email=ci@example.com",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ],
    { stdout: "pipe", stderr: "pipe" },
  );
git("init", "-q");
git("add", ".github");
git("commit", "-q", "--no-verify", "-m", "main");
/** Main's commit there, which a run on main is of. */
const mainSha = git("rev-parse", "HEAD").stdout.toString().trim();

type World = {
  /** Runs listed for ci.yml and desktop.yml. */
  ci: SweptRun[];
  desktop: SweptRun[];
  /** Each tick's notice, by tick id. */
  notices: Record<number, string>;
  remaining: number;
  /** Paths answered as GitHub answers a spent token: 403, its message, remaining 0. */
  refuse?: RegExp;
};

/** The Actions API, for the sweep and Flaky tests: answers from the world, records each path. */
function serve(world: World) {
  const seen: string[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const url = new URL(request.url);
      const path = url.pathname.replace(/^\//, "");
      seen.push(`${path}${url.search}`);
      const page = Number(url.searchParams.get("page") ?? "1");
      // Every answer carries the token's count, as GitHub's do
      // (https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api#checking-the-status-of-your-rate-limit).
      const reset = Math.floor(Date.now() / 1000) + 1800;
      const ok = (body: unknown) =>
        Response.json(body, {
          headers: {
            "x-ratelimit-limit": "1000",
            "x-ratelimit-remaining": String(world.remaining),
            "x-ratelimit-reset": String(reset),
            "x-ratelimit-resource": "core",
          },
        });
      if (world.refuse?.test(path))
        return Response.json(
          {
            message:
              "API rate limit exceeded for installation ID 12345678. If you reach out to GitHub Support for help, please include the request ID 0000:0000:0000:0000:00000000.",
            documentation_url:
              "https://docs.github.com/rest/overview/rate-limits-for-the-rest-api",
            status: "403",
          },
          {
            status: 403,
            headers: {
              "x-ratelimit-limit": "1000",
              "x-ratelimit-remaining": "0",
              "x-ratelimit-used": "1000",
              "x-ratelimit-reset": String(reset),
              "x-ratelimit-resource": "core",
            },
          },
        );
      // `rate_limit` is free: it is not counted against the limit.
      if (path === "rate_limit")
        return ok({
          resources: {
            core: {
              limit: 1000,
              used: 1000 - world.remaining,
              remaining: world.remaining,
              reset,
            },
            graphql: { limit: 1000, used: 0, remaining: 1000, reset },
          },
        });
      if (path.endsWith("/actions/workflows/ci-sweep.yml/runs"))
        return ok({ total_count: ticks.length, workflow_runs: ticks });
      for (const [file, runs] of [
        ["ci.yml", world.ci],
        ["desktop.yml", world.desktop],
      ] as const)
        if (path.endsWith(`/actions/workflows/${file}/runs`))
          return ok({
            total_count: runs.length,
            workflow_runs: page === 1 ? runs : [],
          });
      // "List workflow runs for a repository": every run, of every workflow (the spend report).
      if (path.endsWith("/actions/runs")) {
        const all = [...world.ci, ...world.desktop];
        return ok({
          total_count: all.length,
          workflow_runs: page === 1 ? all : [],
        });
      }
      const jobs = /actions\/runs\/(\d+)\/jobs$/.exec(path);
      if (jobs)
        return ok({
          ...tickJobs,
          jobs: tickJobs.jobs.map((j) => ({ ...j, id: Number(jobs[1]) + 1 })),
        });
      const notes = /check-runs\/(\d+)\/annotations$/.exec(path);
      if (notes) {
        const to = world.notices[Number(notes[1]) - 1];
        return ok(to ? [realNote, noticeOf(to)] : [realNote]);
      }
      if (/check-suites\/\d+\/check-runs$/.test(path))
        return ok({ total_count: 0, check_runs: [] });
      // Flaky tests' issues and the owners of a new test's file: none yet; a new issue's number.
      if (path.endsWith("/issues"))
        return request.method === "POST" ? ok({ number: 7001 }) : ok([]);
      if (path.endsWith("/commits")) return ok([]);
      return new Response("Not Found", { status: 404 });
    },
  });
  return { server, seen };
}

/** One tick of the sweep: what it printed, its exit, and every request it and CI watch made. */
async function tick(
  own: SweptRun,
  world: World,
  ghWorld: { runs: Recorded[]; issues: unknown[] } = { runs: [], issues: [] },
  /** Filled with CI watch's `gh api` requests, each as its arguments. */
  ghRequests: string[][] = [],
) {
  const { server, seen } = serve(world);
  const name = `${own.id}-${Math.random().toString(36).slice(2)}`;
  const ghLog = join(work, `${name}.gh.log`);
  const ghWorldFile = join(work, `${name}.world.json`);
  writeFileSync(ghLog, "");
  writeFileSync(ghWorldFile, JSON.stringify(ghWorld));
  try {
    // Spawned, not run synchronously: the stand-in answers from this process.
    const child = Bun.spawn(["bun", "scripts/ci-sweep.ts"], {
      cwd: ROOT,
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        GITHUB_REPOSITORY: REPOSITORY,
        GITHUB_RUN_ID: String(own.id),
        GITHUB_API_URL: server.url.href.replace(/\/$/, ""),
        GH_TOKEN: "test-token",
        CI_ROOT: ciRoot,
        GITHUB_STEP_SUMMARY: "",
        GITHUB_OUTPUT: "",
        FAKE_GH_WORLD: ghWorldFile,
        FAKE_GH_LOG: ghLog,
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [out, err, exit] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    const requests = readFileSync(ghLog, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as string[]);
    ghRequests.push(...requests);
    const gh = requests.map((r) => r.join(" "));
    return {
      exit,
      out,
      err,
      /** The runs CI watch read (its first request: the run's jobs). */
      watched: gh.flatMap((r) => {
        const id = /actions\/runs\/(\d+)\/jobs/.exec(r)?.[1];
        return id ? [Number(id)] : [];
      }),
      /** The runs Flaky tests read, by check suite. */
      flaky: seen.flatMap((p) => {
        const id = /check-suites\/(\d+)\/check-runs/.exec(p)?.[1];
        return id ? [Number(id)] : [];
      }),
      seen,
    };
  } finally {
    server.stop(true);
  }
}

const world = (more: Partial<World> = {}): World => ({
  ci: ciRuns,
  desktop: desktopRuns,
  notices: { [t2.id]: started(t2) },
  remaining: 900,
  ...more,
});

/**
 * What CI watch can find in a run, restated over the listing: a flake (green, and a re-run or after a
 * failed run of its workflow on its commit), or a budget (a run on main; a pull request's run, since
 * CI holds pull requests to a budget and Desktop's job count is known only once it starts).
 */
const canShow = (run: SweptRun, listed: SweptRun[]) =>
  (run.head_repository?.full_name ?? REPOSITORY) === REPOSITORY &&
  ((run.conclusion === "success" &&
    (run.run_attempt > 1 ||
      listed.some(
        (r) =>
          r.id !== run.id &&
          r.workflow_id === run.workflow_id &&
          r.head_sha === run.head_sha &&
          r.conclusion === "failure" &&
          r.created_at < run.created_at,
      ))) ||
    ((run.event === "push" || run.event === "schedule") &&
      run.head_branch === "main") ||
    run.event === "pull_request");

describe("which runs CI watch reads", () => {
  test("this repository's budgets: CI holds pull requests to one, and Desktop's job count is known only once it starts", () => {
    const holds = holdsOf(ROOT);
    expect(holds.pullRequests.has("CI")).toBe(true);
    expect(holds.pullRequests.has("Desktop")).toBe(false);
    // Desktop calls desktop-build.yml, whose matrix of platforms is an input.
    expect(holds.varying.has("desktop-build.yml")).toBe(true);
    expect(holds.varying.has("desktop.yml")).toBe(true);
  });

  test("decided from the listing alone: a flake, a run on main, or a pull request's run that is held", () => {
    const holds = holdsOf(ROOT);
    const base = ciRuns.find(
      (r) => r.event === "merge_group" && r.conclusion === "success",
    ) as SweptRun;
    const failed = {
      ...base,
      id: 1,
      conclusion: "failure",
      created_at: "2026-12-10T20:00:00Z",
    };
    const cases: [string, SweptRun, SweptRun[], ReturnType<typeof watchFor>][] =
      [
        ["a merge group's green run, first try", base, [], undefined],
        ["the same, re-run", { ...base, run_attempt: 2 }, [], "flake"],
        ["the same, after a failed run on its commit", base, [failed], "flake"],
        [
          "a failed run on a merge group",
          { ...base, conclusion: "failure" },
          [],
          undefined,
        ],
        [
          "a dispatch on main",
          { ...base, event: "workflow_dispatch", head_branch: "main" },
          [],
          undefined,
        ],
        [
          "a push to main",
          {
            ...base,
            event: "push",
            head_branch: "main",
            conclusion: "failure",
          },
          [],
          "budget",
        ],
        [
          "the nightly run",
          { ...base, event: "schedule", head_branch: "main" },
          [],
          "budget",
        ],
        [
          "a pull request's run of CI, cancelled",
          { ...base, event: "pull_request", conclusion: "cancelled" },
          [],
          "budget",
        ],
        [
          "a pull request's run of a workflow with no budget and no run-time matrix",
          {
            ...base,
            event: "pull_request",
            name: "Release note",
            path: ".github/workflows/release-note.yml",
          },
          [],
          undefined,
        ],
        [
          "a pull request's run of Desktop",
          {
            ...base,
            event: "pull_request",
            name: "Desktop",
            path: ".github/workflows/desktop.yml",
          },
          [],
          "budget",
        ],
        [
          "a fork's pull request, re-run green",
          {
            ...base,
            event: "pull_request",
            run_attempt: 2,
            head_repository: { full_name: "someone/fork" },
          },
          [],
          undefined,
        ],
      ];
    for (const [what, run, listed, why] of cases)
      expect(watchFor(run, listed, holds, REPOSITORY), what).toBe(why);
  });
});

describe("each tick", () => {
  setDefaultTimeout(60_000);

  // 11 Dec 2026: every completed run went to CI watch, a few requests each against the token's
  // 1,000 an hour, though most could show it neither a flake nor a budget breach.
  test("a tick over a real listing hands CI watch only the runs that can show it something, and says so", async () => {
    const window = { from: started(t3), to: started(t4) };
    const inWindow = "2026-12-10T23:50:00Z";
    const base = ciRuns.find(
      (r) => r.event === "merge_group" && r.conclusion === "success",
    ) as SweptRun;
    const more: SweptRun[] = [
      // A merge group's green run after a failed one on its commit: a flake.
      { ...base, id: 9001, head_sha: "f".repeat(40), updated_at: inWindow },
      {
        ...base,
        id: 9000,
        head_sha: "f".repeat(40),
        conclusion: "failure",
        created_at: "2026-12-10T20:00:00Z",
        updated_at: "2026-12-10T21:00:00Z",
      },
      // A dispatch on main, green on its first try: nothing to find.
      {
        ...base,
        id: 9002,
        event: "workflow_dispatch",
        head_branch: "main",
        updated_at: inWindow,
      },
      // A fork's pull request: left alone.
      {
        ...base,
        id: 9003,
        event: "pull_request",
        head_repository: { full_name: "someone/fork" },
        updated_at: inWindow,
      },
    ];
    const listing = [...more, ...ciRuns];
    const ghLogs: string[][] = [];
    const result = await tick(
      t4,
      world({ ci: listing, notices: { [t3.id]: started(t3) } }),
      { runs: [], issues: [] },
      ghLogs,
    );
    expect(result.exit).toBe(0);
    const due_ = due([...listing, ...desktopRuns], window);
    const handed = due_.filter((r) => canShow(r, [...listing, ...desktopRuns]));
    const left = due_.filter((r) => !handed.includes(r));
    expect(left.length).toBeGreaterThan(0);
    expect(handed.map((r) => r.id)).toContain(9001);
    expect(result.watched.sort()).toEqual(handed.map((r) => r.id).sort());
    // CI watch asked about no run it was not handed.
    const asked = new Set(
      ghLogs.flat().flatMap((a) => {
        const id = /\/runs\/(\d+)\//.exec(a)?.[1];
        return id ? [Number(id)] : [];
      }),
    );
    for (const run of left)
      expect(asked.has(run.id), String(run.id)).toBe(false);
    expect(result.out).toContain(
      `CI watch read ${handed.length} run(s); ${left.length} could show neither a flake nor a budget breach, so were left.`,
    );
    // The token's counts, as the tick starts and as it ends.
    for (const when of ["starts", "ends"])
      expect(result.out).toMatch(
        new RegExp(
          `GitHub API as this tick ${when}: REST \\d+ used of 1000, \\d+ left, resets \\S+; GraphQL 0 used of 1000, 1000 left, resets \\S+\\.`,
        ),
      );
  });
  test("hands CI watch every run since the last tick that can show it something, once each, and Flaky tests each push's", async () => {
    // Tick t3 reads from t2's notice; tick t4 from the notice t3 left.
    const first = await tick(t3, world());
    expect(first.exit).toBe(0);
    const left = /::notice title=CI sweep window::Swept to ([^\s;]+?)[.;]/.exec(
      first.out,
    )?.[1];
    expect(left).toBe(started(t3));
    const second = await tick(
      t4,
      world({ notices: { [t3.id]: left as string } }),
    );
    expect(second.exit).toBe(0);

    const expected = due(all, { from: started(t2), to: started(t4) });
    const watched = [...first.watched, ...second.watched];
    // Every run that can show CI watch something once, and none read by both ticks.
    expect(watched.sort()).toEqual(
      expected
        .filter((r) => canShow(r, all))
        .map((r) => r.id)
        .sort(),
    );
    expect(first.watched.some((id) => second.watched.includes(id))).toBe(false);
    // Flaky tests: the push runs among them (main's), and no pull request's.
    const pushes = expected
      .filter((r) => r.event === "push")
      .map((r) => r.check_suite_id);
    expect(pushes.length).toBeGreaterThan(0);
    expect([...first.flaky, ...second.flaky].sort()).toEqual(pushes.sort());
  });

  // 10 Dec 2026: the sweeps and CI watch spent the token's 1,000 requests an hour. A tick costs a
  // few requests to find its window, one listing page for each workflow it watches, and CI watch's
  // requests for each run, with the failed runs of its commit handed over rather than listed again
  // (.github/api-budgets.json).
  test("a tick stays within its request budget: its window, a listing per workflow, and each run's watch", async () => {
    const budgets = JSON.parse(
      readFileSync(join(ROOT, ".github/api-budgets.json"), "utf8"),
    ) as Record<string, { rest: number }>;
    // One run CI watch can read whole (a push to main, recorded), among the window's others.
    const recorded = JSON.parse(
      readFileSync(
        join(import.meta.dir, "ci-budget.fixtures", "merge-queue-runs.json"),
        "utf8",
      ),
    ) as Recorded[];
    const [newest] = recorded.map(({ run, jobs }) => ({
      run: { ...run, event: "push", head_branch: "main" },
      jobs,
    })) as [Recorded];
    const listed = {
      ...newest.run,
      status: "completed",
      updated_at: "2026-12-10T23:50:00Z",
      check_suite_id: 1,
    } as unknown as SweptRun;
    const ghLogs: string[][] = [];
    const result = await tick(
      t4,
      world({ ci: [listed, ...ciRuns], notices: { [t3.id]: started(t3) } }),
      { runs: [newest], issues: [] },
      ghLogs,
    );
    // CI watch read the recorded run whole (its own count is held in ci-watch-requests.test.ts).
    expect(
      ghLogs.some((r) =>
        r.some((a) => a.includes(`/runs/${newest.run.id}/jobs`)),
      ),
    ).toBe(true);
    const sweep = result.seen.filter(
      (p) =>
        p !== "rate_limit" &&
        !/check-suites|check-runs\/\d+\/annotations\?per_page=100/.test(p),
    );
    const listings = sweep.filter((p) =>
      /\/actions\/workflows\/(ci|desktop)\.yml\/runs/.test(p),
    );
    // The spend report's one listing of every run created since the tick before (one page here).
    const report = sweep.filter((p) => /\/actions\/runs\?created=/.test(p));
    expect(report.length).toBeLessThanOrEqual(
      budgets["ci-sweep per tick, the spend report, per 100 runs created"]
        ?.rest ?? -1,
    );
    expect(sweep.length - listings.length - report.length).toBeLessThanOrEqual(
      budgets["ci-sweep per tick, finding its window"]?.rest ?? -1,
    );
    expect(listings.length).toBeLessThanOrEqual(
      2 * (budgets["ci-sweep per tick, per workflow listed"]?.rest ?? -1),
    );
    expect(result.watched.length).toBeGreaterThan(0);
    // The tick says what the hour went on, and carries the token's count to the next tick.
    expect(result.out).toContain("::notice title=API spend::");
    expect(result.out).toMatch(
      /::notice title=CI sweep window::Swept to \S+; REST used \d+, resets \d+\./,
    );
    // CI watch from the sweep never lists the commit's failed runs.
    expect(ghLogs.flat().some((r) => r.includes("status=failure"))).toBe(false);
  });

  // 12 Dec 2026: a tick of the backend's sweep read 138 runs at about 3.3 REST requests each, and
  // Flaky tests 13 more for each run of main (its check runs, then each test job's notes), and the
  // token's 5,000 an hour ran out twice. A tick now reads every run's jobs and notes up front in
  // GraphQL (scripts/ci-tick.ts), and REST only for what GraphQL cannot carry: a green run's jobs,
  // whose `created_at` takes the wait for a runner out of the whole run's time.
  test("a tick reads its runs' jobs and notes in GraphQL, and REST only where a whole run's time is taken", async () => {
    const budgets = JSON.parse(
      readFileSync(join(ROOT, ".github/api-budgets.json"), "utf8"),
    ) as Record<string, { rest: number; graphql: number }>;
    const recorded = (file: string) =>
      JSON.parse(
        readFileSync(join(import.meta.dir, "ci-budget.fixtures", file), "utf8"),
      ) as Recorded[];
    // Main's runs (five green, a failure, two cancelled), and pull requests' (two green, one
    // cancelled), each with its check suite's GraphQL id, as the Actions listing gives it.
    const note = {
      title: "Flaky tests",
      message:
        "Failed, then passed on its retry: a test > works (in scripts/a.test.ts)",
    };
    // Each run of a commit of its own, as main's runs are, each commit's .github main's.
    const commit = () => {
      git("commit", "-q", "--no-verify", "--allow-empty", "-m", "a commit");
      return git("rev-parse", "HEAD").stdout.toString().trim();
    };
    const runs: Recorded[] = [
      ...recorded("merge-queue-runs-with-queue.json").map(
        ({ run, jobs }, i) => ({
          run: {
            ...run,
            event: "push",
            head_branch: "main",
            head_sha: commit(),
            head_repository: { full_name: REPOSITORY },
          },
          // The newest run's first test shard left a note.
          jobs: jobs.map((job) =>
            i === 0 && job.name.startsWith("tests (shard 1 ")
              ? { ...job, annotations: [note] }
              : job,
          ),
        }),
      ),
      ...recorded("pull-request-runs.json").map(({ run, jobs }) => ({
        run: { ...run, head_sha: commit() },
        jobs,
      })),
    ].map(({ run, jobs }) => ({
      run: { ...run, check_suite_node_id: `CS_${run.id}` } as Recorded["run"],
      jobs,
    }));
    const listed = runs.map(({ run }, i) =>
      listedAt({ run, jobs: [] }, `2026-12-10T23:50:${String(10 + i)}Z`),
    );
    const ghLogs: string[][] = [];
    const result = await tick(
      t4,
      world({ ci: listed, desktop: [], notices: { [t3.id]: started(t3) } }),
      {
        runs,
        issues: [
          {
            number: 3001,
            title: "CI budget record: CI",
            state: "open",
            body: "The record.",
            labels: ["ci-budget"],
          },
        ],
      },
      ghLogs,
    );
    expect(result.exit).toBe(0);
    // REST, but not `rate_limit`, which scripts/gh.sh reads for the reserve and which costs none.
    const restOf = ghLogs.filter(
      (r) => r[0] !== "graphql" && r[0] !== "rate_limit",
    );
    const graphql = ghLogs.filter((r) => r[0] === "graphql");
    // Two queries: every run's jobs, and the notes of main's runs.
    expect(graphql).toHaveLength(2);
    // REST jobs only for the green runs, whose whole-run time is taken; none for the others.
    const green = runs.filter(({ run }) => run.conclusion === "success");
    const jobReads = restOf.filter((r) =>
      r.some((a) => /\/runs\/\d+\/jobs/.test(a)),
    );
    expect(
      jobReads.map((r) => /\/runs\/(\d+)\/jobs/.exec(r.join(" "))?.[1]).sort(),
    ).toEqual(green.map(({ run }) => String(run.id)).sort());
    // Flaky tests read no check run and no note by REST: the note came from the query.
    // (The window's own read of the tick before's notice is a tick's job, never a run's.)
    const tickJob = new Set(ticks.map((t) => String(t.id + 1)));
    expect(
      result.seen.filter(
        (p) =>
          p.includes("check-suites") ||
          (/check-runs\/(\d+)\/annotations/.test(p) &&
            !tickJob.has(/check-runs\/(\d+)\//.exec(p)?.[1] ?? "")),
      ),
    ).toEqual([]);
    expect(result.out).toMatch(/left [1-9]\d* note\(s\)/);
    // Each label's issues listed once, the CI record written once, at the tick's end.
    const lists = restOf.filter((r) =>
      r.some((a) => a.includes("issues?labels=")),
    );
    expect(new Set(lists.map((r) => r.join(" "))).size).toBe(lists.length);
    const writes = restOf.filter(
      (r) => r.includes("PATCH") || r.includes("POST"),
    );
    const record = writes.filter((r) =>
      r.some((a) => a.startsWith("body=") && a.includes("ci-budget-ledger")),
    );
    expect(record).toHaveLength(1);
    // What the tick spent of CI watch's REST beyond the green runs' jobs and the issues it opened.
    const opened = writes.filter(
      (r) => r.includes(`repos/${REPOSITORY}/issues`) && r.includes("POST"),
    );
    expect(restOf.length - jobReads.length - opened.length).toBeLessThanOrEqual(
      budgets["ci-watch per tick, the issue lists and each workflow's record"]
        ?.rest ?? -1,
    );
  });

  test("refused for GitHub's rate limit, a tick stops green at once and the next starts where this one would have", async () => {
    const refused = await tick(
      t4,
      world({
        notices: { [t3.id]: started(t3) },
        refuse: /\/actions\/workflows\/ci\.yml\/runs/,
      }),
    );
    expect(refused.exit).toBe(0);
    expect(refused.watched).toEqual([]);
    expect(refused.out).toContain("::warning title=CI sweep stopped::");
    expect(refused.out).toContain("HTTP 403");
    // No notice: the next tick reads this one's start from the tick before.
    expect(refused.out).not.toContain("::notice title=CI sweep window::");
    // Asked once, never waited on: the sweep gives the hour back to the checks people wait on.
    // A wait would be for the reset, half an hour away (or the 900 s cap), so it meets this test's
    // own 15 s timeout rather than a bound on the real clock (scripts/real-clock-bounds.ts).
    expect(
      refused.seen.filter((p) => p.includes("/actions/workflows/ci.yml/runs")),
    ).toHaveLength(1);
  });

  test("when the token's hour runs low, reads nothing more and the next tick starts where it stopped", async () => {
    const low = await tick(
      t4,
      world({ notices: { [t3.id]: started(t3) }, remaining: 100 }),
    );
    expect(low.exit).toBe(0);
    expect(low.watched).toEqual([]);
    const [firstDue] = due(all, { from: started(t3), to: started(t4) });
    expect(low.out).toContain(
      `::notice title=CI sweep window::Swept to ${firstDue?.updated_at};`,
    );
    expect(low.out).toContain("::warning title=CI sweep::");
  });

  test("fails, after reading every run, when a run's workflow is over its run-level budget", async () => {
    const { newest, record } = overOnMain();
    const listed = listedAt(newest, "2026-12-10T23:50:00Z");
    const result = await tick(
      t4,
      world({ ci: [listed, ...ciRuns], notices: { [t3.id]: started(t3) } }),
      { runs: [newest], issues: [record] },
    );
    expect(result.exit).toBe(1);
    expect(result.out).toContain(
      "::error title=CI over budget::CI over budget: whole run on main median 14.9 over 5 runs, budget 12",
    );
    // Every run in the window that can show CI watch something was read first, and the tick still
    // says where it stopped.
    expect(result.watched).toHaveLength(
      due([listed, ...all], { from: started(t3), to: started(t4) }).filter(
        (r) => canShow(r, [listed, ...all]),
      ).length,
    );
    expect(result.out).toContain(
      `::notice title=CI sweep window::Swept to ${started(t4)};`,
    );
  });

  test("takes the newest run's word: runs read later that bring the median back under pass the tick", async () => {
    // As the tick of 11 December 2026 at 20:00 read them: a run over budget first, then runs that
    // brought the median back under and closed the issue. The tick failed on the first run's word.
    const { newest, record } = overOnMain();
    const fast = [1, 2, 3].map((n) => faster(newest, n));
    const listed = [
      listedAt(newest, "2026-12-10T23:50:00Z"),
      ...fast.map((r, i) => listedAt(r, `2026-12-10T23:5${i + 1}:00Z`)),
    ];
    const result = await tick(
      t4,
      world({ ci: listed, notices: { [t3.id]: started(t3) } }),
      { runs: [newest, ...fast], issues: [record] },
    );
    // The first run was over, as before; the last one within budget is what the tick ends on.
    expect(result.out).toContain(
      "CI over budget: whole run on main median 14.9 over 5 runs, budget 12",
    );
    expect(result.out).not.toContain("::error title=CI over budget::");
    expect(result.exit).toBe(0);
  });
});

/**
 * Main's last five green runs of CI took a median of 14.9 minutes from first job to last, over CI's
 * run budget of 12 (the merge queue's runs of 5 December, as main runs them now): the newest, and
 * the record of the four before it.
 */
function overOnMain() {
  const recorded = JSON.parse(
    readFileSync(
      join(import.meta.dir, "ci-budget.fixtures", "merge-queue-runs.json"),
      "utf8",
    ),
  ) as Recorded[];
  // Each run of main's commit, whose .github the sweep reads to say what it was held to.
  const main = recorded.map(({ run, jobs }) => ({
    run: {
      ...run,
      event: "push",
      head_branch: "main",
      head_sha: mainSha,
      head_repository: { full_name: REPOSITORY },
    },
    jobs,
  }));
  const [newest, ...older] = main as [Recorded, ...Recorded[]];
  const tree = readTree(ciRoot);
  const ledger = [...older]
    .reverse()
    .reduce<Ledger>((so, { run, jobs }) => fold(so, run, jobs, tree, tree), {
      jobs: {},
    });
  const record = {
    number: 3001,
    title: "CI budget record: CI",
    state: "open",
    body: `The record.\n\n${writeLedger(ledger)}`,
    labels: ["ci-budget"],
  };
  return { newest, record };
}

/** A run as the Actions API lists it once completed, inside the window. */
function listedAt(recorded: Recorded, updatedAt: string): SweptRun {
  return {
    ...recorded.run,
    status: "completed",
    updated_at: updatedAt,
    check_suite_id: recorded.run.id,
  } as unknown as SweptRun;
}

/** The same run of main, `n` hours later and every job a third as long: well within budget. */
function faster(recorded: Recorded, n: number): Recorded {
  const base = Date.parse(recorded.run.created_at);
  const at = (t: string | null | undefined) =>
    t
      ? new Date(
          base + n * 3_600_000 + (Date.parse(t) - base) / 3,
        ).toISOString()
      : t;
  return {
    run: {
      ...recorded.run,
      id: recorded.run.id + n,
      created_at: at(recorded.run.created_at) as string,
    },
    jobs: recorded.jobs.map((job) => ({
      ...job,
      created_at: at(job.created_at),
      started_at: at(job.started_at),
      completed_at: at(job.completed_at),
    })),
  } as Recorded;
}
