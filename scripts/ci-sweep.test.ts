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
  noteFor,
  type SweptRun,
  sweptTo,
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
      const ok = (body: unknown) => Response.json(body);
      if (path === "rate_limit")
        return ok({ resources: { core: { remaining: world.remaining } } });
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
    const gh = readFileSync(ghLog, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => (JSON.parse(line) as string[]).join(" "));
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

describe("each tick", () => {
  setDefaultTimeout(60_000);
  test("hands CI watch every run completed since the last tick, once each, and Flaky tests each push's", async () => {
    // Tick t3 reads from t2's notice; tick t4 from the notice t3 left.
    const first = await tick(t3, world());
    expect(first.exit).toBe(0);
    const left = /::notice title=CI sweep window::Swept to (\S+?)\./.exec(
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
    // Every run once: as many reads as runs, and none read by both ticks.
    expect(watched.sort()).toEqual(expected.map((r) => r.id).sort());
    expect(first.watched.some((id) => second.watched.includes(id))).toBe(false);
    // Flaky tests: the push runs among them (main's), and no pull request's.
    const pushes = expected
      .filter((r) => r.event === "push")
      .map((r) => r.check_suite_id);
    expect(pushes.length).toBeGreaterThan(0);
    expect([...first.flaky, ...second.flaky].sort()).toEqual(pushes.sort());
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
      `::notice title=CI sweep window::Swept to ${firstDue?.updated_at}.`,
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
    // Every run in the window was read first, and the tick still says where it stopped.
    expect(result.watched).toHaveLength(
      due([listed, ...all], { from: started(t3), to: started(t4) }).length,
    );
    expect(result.out).toContain(
      `::notice title=CI sweep window::Swept to ${started(t4)}.`,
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
