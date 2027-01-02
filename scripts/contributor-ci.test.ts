import { describe, expect, test, setDefaultTimeout } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type Facts,
  type Job,
  OWN_WORKFLOW,
  POLL_SECONDS,
  type Pull,
  plan,
  planWatching,
  type Review,
  type Run,
  teamMayWaitSoon,
  WAIT_MINUTES,
} from "./contributor-ci";

// It starts real processes (scripts/test-timeouts.ts): 5x its slowest test (0 ms on a laptop), at least 15 s, not bun's default 5 s.
setDefaultTimeout(15_000);

const REPO = "CopilotKit/OpenBot";
const NOW = Date.parse("2026-11-20T03:30:00Z");
const minutesAgo = (minutes: number) =>
  new Date(NOW - minutes * 60_000).toISOString();

const run = (overrides: Partial<Run>): Run => ({
  id: 1,
  path: ".github/workflows/ci.yml",
  event: "pull_request",
  status: "in_progress",
  conclusion: null,
  head_sha: "aaa",
  created_at: minutesAgo(1),
  head_repository: { full_name: REPO },
  pull_requests: [{ number: 10, base: { ref: "main" } }],
  ...overrides,
});

/**
 * A contributor's run: a pull request from a fork. As GitHub lists it, with no pull request: it
 * names only pull requests whose head is in this repository (fixtures/contributor-ci/fork-run.json).
 */
const fork = (overrides: Partial<Run>) =>
  run({
    head_repository: {
      full_name: "someone/OpenBot",
      owner: { login: "someone" },
    },
    head_sha: "fff",
    head_branch: "a-branch",
    pull_requests: [],
    ...overrides,
  });

/** GitHub's `GET /pulls?state=open&head={owner}:{branch}`, over a list of pull requests. */
const byHead = (pulls: Pull[]) => (r: Run) =>
  pulls.filter(
    (pull) =>
      pull.state === "open" &&
      pull.head.ref === r.head_branch &&
      (pull.head.repo?.full_name.split("/")[0] ?? "").toLowerCase() ===
        (r.head_repository?.owner?.login ?? "").toLowerCase(),
  );

/** Someone's fork pull request at commit fff, not a draft, by someone with no write access. */
const someonesPull = (overrides: Partial<Pull> = {}): Pull => ({
  number: 10,
  state: "open",
  draft: false,
  user: { login: "someone" },
  base: { ref: "main" },
  head: {
    sha: "fff",
    ref: "a-branch",
    repo: { full_name: "someone/OpenBot" },
  },
  ...overrides,
});

const marker = (number: number, kind = "ready", target = "main"): Job => ({
  name: `Validation event: ${kind} ${kind === "metadata" ? "edited" : "synchronize"} PR ${number} at 2026-11-20T03:29:00Z into ${target} base ${"a".repeat(40)}`,
  status: "completed",
  conclusion: "skipped",
  created_at: minutesAgo(1),
});
const facts = (overrides: Partial<Facts> = {}): Facts => {
  const pullsFor = overrides.pullsFor ?? byHead([someonesPull()]);
  return {
    repository: REPO,
    now: NOW,
    active: [],
    cancelled: [],
    pullsFor,
    reviewsOf: () => [],
    permissionOf: () => "read",
    runsAt: () => [],
    ...overrides,
    jobsOf: (run) => {
      const jobs = overrides.jobsOf?.(run) ?? [];
      if (
        run.event !== "pull_request" ||
        jobs.some((job) => job.name?.startsWith("Validation event: "))
      )
        return jobs;
      const pull = pullsFor(run).find(
        (candidate) => candidate.head.sha === run.head_sha,
      );
      const number = run.pull_requests?.[0]?.number ?? pull?.number;
      return number ? [...jobs, marker(number)] : jobs;
    },
  };
};

test("ordinary metadata neither pauses a ready fork run nor suppresses its resume", () => {
  const team = run({ id: 22, status: "queued" });
  const contributor = fork({ id: 23 });
  const cancelled = {
    ...contributor,
    status: "completed",
    conclusion: "cancelled",
  };
  const metadata = {
    ...contributor,
    id: 24,
    status: "completed",
    conclusion: "failure",
  };
  const jobsOf = (item: Run) =>
    item.id === team.id
      ? [
          marker(10, "metadata"),
          { name: "verify", status: "queued", created_at: minutesAgo(4) },
        ]
      : item.id === metadata.id
        ? [marker(10, "metadata")]
        : [];
  expect(plan(facts({ active: [team, contributor], jobsOf })).cancel).toEqual(
    [],
  );
  expect(
    plan(
      facts({
        active: [team],
        cancelled: [cancelled],
        jobsOf,
        runsAt: () => [metadata],
      }),
    ).rerun,
  ).toEqual([cancelled]);
  const other = { ...contributor, id: 25 };
  const readyTeam = (item: Run) =>
    item.id === team.id
      ? [
          marker(10),
          { name: "tests", status: "queued", created_at: minutesAgo(4) },
        ]
      : item.id === other.id
        ? [marker(10, "ready", "another-target")]
        : [];
  expect(
    plan(facts({ active: [team, contributor, other], jobsOf: readyTeam }))
      .cancel,
  ).toEqual([contributor]);
});

describe("contributor CI makes way for CopilotKit's", () => {
  test("a team job waiting over the limit pauses every contributor run", () => {
    const team = run({ id: 2, event: "push", status: "in_progress" });
    const contributor = fork({ id: 3, status: "in_progress" });
    const queuedContributor = fork({ id: 4, status: "queued" });
    const result = plan(
      facts({
        active: [team, contributor, queuedContributor],
        jobsOf: (r) =>
          r.id === 2
            ? [{ status: "queued", created_at: minutesAgo(WAIT_MINUTES + 1) }]
            : [],
      }),
    );
    expect(result.cancel.map((r) => r.id)).toEqual([3, 4]);
    expect(result.rerun).toEqual([]);
  });

  test("a whole team run still queued counts by its queued jobs, a team PR branch's too", () => {
    const result = plan(
      facts({
        active: [
          run({
            id: 2,
            status: "queued",
            created_at: minutesAgo(WAIT_MINUTES + 2),
          }),
          fork({ id: 3 }),
        ],
        jobsOf: (r) =>
          r.id === 2
            ? [{ status: "queued", created_at: minutesAgo(WAIT_MINUTES + 2) }]
            : [],
      }),
    );
    expect(result.cancel.map((r) => r.id)).toEqual([3]);
  });

  // Run 43097645146: Desktop macOS signing on a team branch, `queued` since 11 November with no
  // jobs, which GitHub would not cancel. It paused every fork run every five minutes.
  test("a run stuck in queued for days with no jobs is not the team waiting", () => {
    const ghost = run({
      id: 43097645146,
      path: ".github/workflows/desktop-macos-signing.yml",
      event: "pull_request",
      status: "queued",
      conclusion: null,
      created_at: "2026-11-11T20:42:40Z",
      head_repository: { full_name: REPO },
      pull_requests: [],
    });
    const contributor = fork({ id: 3, status: "in_progress" });
    const result = plan(
      facts({ active: [ghost, contributor], jobsOf: () => [] }),
    );
    expect(result.cancel).toEqual([]);
    // Nor when the API does list a queued job for it: it is days old.
    const stale = plan(
      facts({
        active: [ghost, contributor],
        jobsOf: () => [
          { status: "queued", created_at: "2026-11-11T20:42:41Z" },
        ],
      }),
    );
    expect(stale.cancel).toEqual([]);
  });

  test("a queued team run with no jobs yet pauses nothing", () => {
    const result = plan(
      facts({
        active: [
          run({ id: 2, status: "queued", created_at: minutesAgo(20) }),
          fork({ id: 3 }),
        ],
        jobsOf: () => [],
      }),
    );
    expect(result.cancel).toEqual([]);
  });

  test("a team job that has only just queued pauses nothing", () => {
    const result = plan(
      facts({
        active: [run({ id: 2, event: "push" }), fork({ id: 3 })],
        jobsOf: () => [{ status: "queued", created_at: minutesAgo(1) }],
      }),
    );
    expect(result.cancel).toEqual([]);
  });

  test("a contributor's own waiting run never counts as the team waiting", () => {
    const result = plan(
      facts({
        active: [fork({ id: 3, status: "queued", created_at: minutesAgo(30) })],
      }),
    );
    expect(result.cancel).toEqual([]);
  });
});

describe("contributor CI resumes when the runners are free", () => {
  test("the oldest run cancelled on its pull request's current commit is re-run, one per workflow", () => {
    const result = plan(
      facts({
        cancelled: [
          fork({
            id: 5,
            status: "completed",
            conclusion: "cancelled",
            head_sha: "fff",
            created_at: minutesAgo(10),
            pull_requests: [],
          }),
          fork({
            id: 6,
            status: "completed",
            conclusion: "cancelled",
            head_sha: "fff",
            created_at: minutesAgo(40),
            pull_requests: [],
          }),
        ],
      }),
    );
    expect(result.rerun.map((r) => r.id)).toEqual([6]);
  });

  test("not while a contributor run of that workflow is active, or a team job waits", () => {
    const cancelled = [
      fork({
        id: 5,
        status: "completed",
        conclusion: "cancelled",
        head_sha: "fff",
      }),
    ];
    expect(
      plan(
        facts({ cancelled, active: [fork({ id: 7, status: "in_progress" })] }),
      ).rerun,
    ).toEqual([]);
    expect(
      plan(
        facts({
          cancelled,
          active: [
            run({ id: 2, status: "queued", created_at: minutesAgo(10) }),
          ],
          jobsOf: () => [{ status: "queued", created_at: minutesAgo(10) }],
        }),
      ).rerun,
    ).toEqual([]);
  });

  test("not a commit the pull request has moved past, or one that ran again since", () => {
    const old = fork({
      id: 5,
      status: "completed",
      conclusion: "cancelled",
      head_sha: "old",
    });
    expect(plan(facts({ cancelled: [old] })).rerun).toEqual([]);
    const current = fork({
      id: 5,
      status: "completed",
      conclusion: "cancelled",
      head_sha: "fff",
    });
    expect(
      plan(
        facts({
          cancelled: [current],
          runsAt: () => [
            current,
            fork({
              id: 8,
              status: "completed",
              conclusion: "success",
              head_sha: "fff",
            }),
          ],
        }),
      ).rerun,
    ).toEqual([]);
  });

  test("not a closed pull request, nor one cancelled over a day ago", () => {
    const cancelled = fork({
      id: 5,
      status: "completed",
      conclusion: "cancelled",
      head_sha: "fff",
    });
    expect(
      plan(facts({ cancelled: [cancelled], pullsFor: () => [] })).rerun,
    ).toEqual([]);
    expect(
      plan(
        facts({
          cancelled: [{ ...cancelled, created_at: minutesAgo(25 * 60) }],
        }),
      ).rerun,
    ).toEqual([]);
  });
});

/**
 * FOUND ON CI (16 Dec 2026, #4071): a maintainer's pull request from his own fork was paused three
 * times and never re-run. GitHub lists no pull request on a fork's run, so the re-run looked each
 * cancelled run up by `pull_requests[0]`, found nothing and skipped it, every tick. The tests above
 * gave fork runs a pull request GitHub never gives them. These read GitHub's own answers, recorded
 * from that pull request and from #4009 (a contributor's fork, approved by a maintainer).
 */
describe("a fork's pull request CopilotKit vouches for is never starved", () => {
  const fixture = <T>(name: string): T =>
    JSON.parse(
      readFileSync(
        join(import.meta.dir, "fixtures/contributor-ci", name),
        "utf8",
      ),
    ) as T;
  const forkRun = fixture<Run>("fork-run.json");
  const pullsAsRecorded = fixture<Pull[]>("pulls-by-head.json");
  const dismissed = fixture<Review[]>("reviews-dismissed.json");
  const approvedReviews = fixture<Review[]>("reviews-approved.json");
  const permissions =
    fixture<Record<string, { permission: string }>>("permissions.json");
  const permissionOf = (login: string) =>
    permissions[login]?.permission ?? "read";
  /** #4071 at the commit its cancelled run was on, as when the sweep cancelled it. */
  const mark = pullsAsRecorded.map((pull) => ({
    ...pull,
    base: pull.base ?? { ref: "main" },
    draft: pull.draft ?? false,
    head: { ...pull.head, sha: forkRun.head_sha },
  }));
  const NOW_4071 = Date.parse("2026-12-16T22:37:47Z");
  const teamWaiting = run({
    id: 49919088967,
    event: "pull_request",
    status: "queued",
    created_at: new Date(NOW_4071 - 10 * 60_000).toISOString(),
  });
  const waitingJobs = (r: Run) =>
    r.id === teamWaiting.id
      ? [
          {
            status: "queued",
            created_at: new Date(NOW_4071 - 6 * 60_000).toISOString(),
          },
        ]
      : [];
  const real = (overrides: Partial<Facts>): Facts =>
    facts({
      now: NOW_4071,
      pullsFor: byHead(mark),
      reviewsOf: () => dismissed,
      permissionOf,
      ...overrides,
    });
  /** Someone else's fork run, unvouched: a contributor with read access and no review. */
  const other = fork({
    id: 77,
    status: "in_progress",
    created_at: new Date(NOW_4071 - 20 * 60_000).toISOString(),
  });

  test("the fork's run, as GitHub lists it, names no pull request", () => {
    expect(forkRun.pull_requests).toEqual([]);
    expect(forkRun.head_repository?.full_name).toBe("contextablemark/OpenBot");
  });

  test("its cancelled run is found by the fork's owner and branch, and re-run", () => {
    const result = plan(real({ cancelled: [forkRun] }));
    expect(result.rerun.map((r) => r.id)).toEqual([forkRun.id]);
  });

  test("a maintainer's fork keeps its runner while a team job waits; others make way", () => {
    const running = { ...forkRun, status: "in_progress", conclusion: null };
    const result = plan(
      real({
        active: [teamWaiting, running, other],
        jobsOf: waitingJobs,
        pullsFor: byHead([...mark, someonesPull()]),
      }),
    );
    expect(result.cancel.map((r) => r.id)).toEqual([other.id]);
  });

  test("a maintainer's cancelled run goes again first, even while a team job waits", () => {
    const older = fork({
      id: 66,
      status: "completed",
      conclusion: "cancelled",
      head_sha: "fff",
      created_at: new Date(NOW_4071 - 60 * 60_000).toISOString(),
    });
    const pulls = byHead([...mark, someonesPull()]);
    // Nothing waiting: the vouched run before the older one.
    expect(
      plan(real({ cancelled: [older, forkRun], pullsFor: pulls })).rerun.map(
        (r) => r.id,
      ),
    ).toEqual([forkRun.id]);
    // A team job waiting: the vouched run only.
    const waiting = real({
      active: [teamWaiting],
      jobsOf: waitingJobs,
      cancelled: [older, forkRun],
      pullsFor: pulls,
    });
    expect(plan(waiting).rerun.map((r) => r.id)).toEqual([forkRun.id]);
    expect(
      plan({ ...waiting, cancelled: [older] }).rerun.map((r) => r.id),
    ).toEqual([]);
  });

  test("a contributor's fork approved by a maintainer counts; a dismissed approval, a draft or a reader's approval does not", () => {
    // #4009: by a contributor with read access, approved by a maintainer.
    const contributors = [someonesPull({ user: { login: "jerelvelarde" } })];
    const running = fork({ id: 88, status: "in_progress" });
    const cancelledWith = (reviews: Review[], pulls: Pull[] = contributors) =>
      plan(
        real({
          active: [teamWaiting, running],
          jobsOf: waitingJobs,
          pullsFor: byHead(pulls),
          reviewsOf: () => reviews,
        }),
      ).cancel.map((r) => r.id);
    expect(cancelledWith(approvedReviews)).toEqual([]);
    expect(cancelledWith(dismissed)).toEqual([88]);
    expect(
      cancelledWith(approvedReviews, [
        someonesPull({ user: { login: "jerelvelarde" }, draft: true }),
      ]),
    ).toEqual([]);
    // An approval from someone without write access.
    expect(
      cancelledWith(
        approvedReviews.map((review) => ({
          ...review,
          user: { login: "octocat" },
        })),
      ),
    ).toEqual([88]);
    // A maintainer asking for changes after the approval.
    expect(
      cancelledWith([
        ...approvedReviews,
        {
          user: { login: "davidmckayv" },
          state: "CHANGES_REQUESTED",
          submitted_at: "2026-12-15T01:00:00Z",
        },
      ]),
    ).toEqual([88]);
    // A comment after the approval changes nothing.
    expect(
      cancelledWith([
        ...approvedReviews,
        {
          user: { login: "samjulien" },
          state: "COMMENTED",
          submitted_at: "2026-12-15T01:00:00Z",
        },
      ]),
    ).toEqual([]);
  });

  test("not when the pull request has moved past the cancelled commit (as recorded: #4071 was pushed again)", () => {
    expect(
      plan(real({ cancelled: [forkRun], pullsFor: byHead(pullsAsRecorded) }))
        .rerun,
    ).toEqual([]);
  });
});

describe("contributor CI looks every tick of the CI sweep, on a small runner of its own", () => {
  type Workflow = {
    on: { workflow_run?: unknown; schedule?: { cron: string }[] };
    jobs: Record<
      string,
      { "runs-on": string; steps: { name?: string; run?: string }[] }
    >;
  };
  const ROOT = join(import.meta.dir, "..");
  const workflow = Bun.YAML.parse(
    readFileSync(join(ROOT, OWN_WORKFLOW), "utf8"),
  ) as Workflow;

  // It ran on every run of CI and Desktop requested and completed (over 5,000 runs in a week of
  // December 2026), each waiting for a runner like CI itself. Now one tick every ten minutes, off
  // the top of the hour, on Depot's smallest runner.
  test("it runs on a schedule, never per run, on the small runner", () => {
    expect(workflow.on.workflow_run).toBeUndefined();
    for (const job of Object.values(workflow.jobs))
      expect(job["runs-on"]).toBe("depot-ubuntu-24.04");
    const crons = (workflow.on.schedule ?? []).map(({ cron }) => cron);
    expect(crons).toHaveLength(1);
    const [minute, ...rest] = (crons[0] ?? "").split(" ");
    expect(rest).toEqual(["*", "*", "*", "*"]);
    const minutes = (minute ?? "").split(",").map(Number);
    expect(minutes).not.toContain(0);
    const sorted = [...minutes].sort((a, b) => a - b);
    const gaps = sorted.map((m, i) =>
      i + 1 < sorted.length
        ? (sorted[i + 1] as number) - m
        : (sorted[0] as number) + 60 - m,
    );
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(10);
    expect(Math.max(...gaps)).toBeLessThanOrEqual(10);
  });

  test("each tick watches a team job that has just queued, as a requested run did", () => {
    const step = Object.values(workflow.jobs)
      .flatMap((job) => job.steps)
      .find((s) => s.run?.includes("scripts/contributor-ci.ts"));
    expect(step?.run).toContain("--watch");
  });

  test("its own run waiting behind another is never the team waiting", () => {
    const own = run({
      id: 2,
      path: OWN_WORKFLOW,
      event: "schedule",
      status: "queued",
      created_at: minutesAgo(WAIT_MINUTES + 2),
    });
    const result = plan(
      facts({
        active: [own, fork({ id: 3 })],
        jobsOf: () => [
          { status: "queued", created_at: minutesAgo(WAIT_MINUTES + 2) },
        ],
      }),
    );
    expect(result.cancel).toEqual([]);
  });
});

describe("watching a requested team run", () => {
  /** A team job queued at `queuedAt`, with a contributor run active, seen at `now`. */
  const at = (now: number, queuedAt: number, started = false): Facts =>
    facts({
      now,
      active: [
        run({
          id: 2,
          event: "push",
          created_at: new Date(queuedAt).toISOString(),
        }),
        fork({ id: 3 }),
      ],
      jobsOf: (r) =>
        r.id === 2
          ? [
              {
                status: started ? "in_progress" : "queued",
                created_at: new Date(queuedAt).toISOString(),
              },
            ]
          : [],
    });

  test("a team job that goes on waiting pauses the contributor runs as soon as it has waited too long", () => {
    let clock = NOW;
    const slept: number[] = [];
    const result = planWatching(() => at(clock, NOW), {
      watch: true,
      sleep: (seconds) => {
        slept.push(seconds);
        clock += seconds * 1000;
      },
    });
    expect(result.cancel.map((r) => r.id)).toEqual([3]);
    // Paused within one poll of the limit, not at the next scheduled look.
    expect(clock - NOW).toBeGreaterThan(WAIT_MINUTES * 60_000);
    expect(clock - NOW).toBeLessThanOrEqual(
      WAIT_MINUTES * 60_000 + POLL_SECONDS * 1000,
    );
    expect(new Set(slept)).toEqual(new Set([POLL_SECONDS]));
  });

  test("a team job that gets a runner ends the watch with nothing paused", () => {
    let clock = NOW;
    let looks = 0;
    const result = planWatching(
      () => {
        looks++;
        return at(clock, NOW, looks > 2);
      },
      {
        watch: true,
        sleep: (seconds) => {
          clock += seconds * 1000;
        },
      },
    );
    expect(result.cancel).toEqual([]);
    expect(looks).toBe(3);
  });

  test("without --watch, or with no contributor run active, it looks once", () => {
    let looks = 0;
    const once = (f: Facts) => () => {
      looks++;
      return f;
    };
    planWatching(once(at(NOW, NOW)), { watch: false, sleep: () => {} });
    expect(looks).toBe(1);
    looks = 0;
    const noContributor = facts({
      active: [run({ id: 2, event: "push" })],
      jobsOf: () => [{ status: "queued", created_at: minutesAgo(0) }],
    });
    expect(teamMayWaitSoon(noContributor)).toBe(false);
    planWatching(once(noContributor), { watch: true, sleep: () => {} });
    expect(looks).toBe(1);
  });

  test("the watch always ends, even if the clock seems not to move", () => {
    let looks = 0;
    planWatching(
      () => {
        looks++;
        return at(NOW, NOW);
      },
      { watch: true, sleep: () => {} },
    );
    expect(looks).toBeLessThanOrEqual(
      Math.ceil(((WAIT_MINUTES + 1) * 60) / POLL_SECONDS) + 1,
    );
  });

  test("a team run just requested, its jobs not yet listed, is worth watching", () => {
    expect(
      teamMayWaitSoon(
        facts({
          active: [
            run({
              id: 2,
              event: "push",
              status: "queued",
              created_at: minutesAgo(0),
            }),
            fork({ id: 3 }),
          ],
          jobsOf: () => [],
        }),
      ),
    ).toBe(true);
  });
});
