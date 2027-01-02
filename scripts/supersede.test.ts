/**
 * Supersede (.github/workflows/supersede.yml) ends a pull request's older heads' runs when a newer
 * run is requested, always() jobs included, and touches nothing else.
 *
 * WHY (10 Dec 2026). A newer push's concurrency group cancelled the older head's CI run, but that
 * run's always() jobs (`tests`, `verify`) still waited for a standard runner, 15 and 10 minutes, and
 * the group stayed held: the new head's CI sat pending for 24 minutes. Nothing in the pending new
 * run can run to clear it.
 *
 * Its real script runs against a fake `gh` that lists and force-cancels as GitHub's API does
 * (scripts/fake-gh-runs.ts); the job's own `if` is evaluated with GitHub's expression evaluator.
 */
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { data, Evaluator, Lexer, Parser } from "@actions/expressions";
import {
  type FakePull,
  type FakeRun,
  fakeGitHub,
  ours,
  SHA,
  type Step,
  stepEnv,
} from "./fake-gh-runs";

// It starts real processes (scripts/test-timeouts.ts): 5x its slowest test (162 ms on a laptop), at least 15 s, not bun's default 5 s.
setDefaultTimeout(15_000);

const ROOT = join(import.meta.dir, "..");
const REPOSITORY = "CopilotKit/OpenBot";
type Job = { if?: string; steps: Step[]; permissions?: Record<string, string> };
const workflow = Bun.YAML.parse(
  readFileSync(join(ROOT, ".github/workflows/supersede.yml"), "utf8"),
) as {
  on: { workflow_run: { workflows: string[]; types: string[] } };
  jobs: { supersede: Job };
};
const job = workflow.jobs.supersede;
const step = job.steps.find((one) => one.run?.includes("force-cancel"));

const fake = fakeGitHub(REPOSITORY);
afterAll(fake.cleanup);
const { run } = fake;

/** The run that started Supersede: the newer head's, requested just now. */
const TRIGGER = 5000;
const NEWER = "9".repeat(40);

const pull = (sha = NEWER, number = 101): FakePull => ({
  number,
  state: "open",
  created_at: "2026-12-30T00:00:00Z",
  base: { ref: "main", sha: "a".repeat(40), repo: { full_name: REPOSITORY } },
  head: { sha, ref: ours.head_branch, repo: { full_name: REPOSITORY } },
});

function supersede(
  runs: FakeRun[],
  head: {
    sha?: string;
    branch?: string;
    trigger?: Partial<FakeRun>;
    retry?: boolean;
  } = {},
  pulls: FakePull[][] = [[pull()]],
) {
  const env = stepEnv(step, {
    "github.token": "token",
    "github.repository": REPOSITORY,
    "github.event.workflow_run.id": String(TRIGGER),
    "github.event.workflow_run.head_sha": head.sha ?? NEWER,
    "github.event.workflow_run.head_branch": head.branch ?? ours.head_branch,
  });
  return fake.bash(
    step?.run ?? "",
    { ...env, GH_ATTEMPTS: "2", GH_FIRST_DELAY: "0" },
    [
      ...(runs.some((one) => one.id === TRIGGER)
        ? []
        : [run(TRIGGER, "ci.yml", { head_sha: NEWER })]),
      ...runs,
    ].map((one) => ({
      pull_requests: [{ number: 101 }],
      created_at:
        one.id >= TRIGGER ? "2026-12-31T00:10:00Z" : "2026-12-31T00:05:00Z",
      run_attempt: 1,
      ...one,
      ...(one.id === TRIGGER
        ? {
            jobs: [fake.job("changes", null, [null], { ends_at_look: 1000 })],
            ...head.trigger,
          }
        : {}),
    })),
    {},
    pulls,
    head.retry,
  );
}

/** A run of an older head that was cancelled but whose always() jobs still wait for a runner. */
const stale = (id: number, file: string) =>
  run(id, file, {
    status: "in_progress",
    jobs: [
      fake.job("tests (shard 1 of 5)", "cancelled", ["success", "cancelled"]),
      fake.job("verify", null, [null], { ends_at_look: 1000 }),
    ],
  });

describe("a newer head's run ends the older heads' runs", () => {
  test("an older head's run whose always() jobs still wait is force-cancelled; the newer head's and everyone else's are not", () => {
    const after = supersede([
      stale(100, "ci.yml"),
      run(101, "desktop.yml", { status: "queued" }),
      // The newer head's own runs, the one that started this among them.
      run(TRIGGER, "ci.yml", { head_sha: NEWER, status: "pending" }),
      run(TRIGGER + 1, "desktop.yml", { head_sha: NEWER }),
      // Created after the trigger: never an older head's, whatever its commit.
      run(TRIGGER + 2, "ci.yml", { head_sha: SHA, status: "queued" }),
      // Already over.
      run(102, "ci.yml", { status: "completed" }),
      // Another pull request's, and a fork's of the same branch name.
      run(103, "ci.yml", { head_branch: "fix/theirs" }),
      run(104, "ci.yml", { repo: "someone/OpenBot" }),
    ]);
    expect(after.forceCancelled).toEqual(["100", "101"]);
    expect(after.cancelled).toEqual([]);
    const ended = after.runs.find((one) => one.id === 100);
    expect(ended?.status).toBe("completed");
    // The always() job that was waiting never runs.
    expect(ended?.jobs?.find((one) => one.name === "verify")?.conclusion).toBe(
      "cancelled",
    );
  });

  test("a branch name or commit that could break out of the run filter is refused, and nothing is listed or cancelled", () => {
    // A branch name may hold a quote (git check-ref-format allows it); it goes into the jq filter.
    for (const head of [
      { branch: 'x" or true or "' },
      { branch: "x\\" },
      { sha: '" or true or "' },
    ]) {
      const after = supersede([stale(100, "ci.yml")], head);
      expect(after.lists).toBe(0);
      expect(after.forceCancelled).toEqual([]);
    }
  });

  test("with no older head's run left, it does nothing", () => {
    const after = supersede([
      run(TRIGGER, "ci.yml", { head_sha: NEWER, status: "pending" }),
    ]);
    expect(after.forceCancelled).toEqual([]);
  });
});

describe("it runs no pull request's code, and only for this repository's pull requests", () => {
  const evaluate = (expression: string, event: Record<string, unknown>) => {
    const body = expression.replace(/\s+/g, " ").trim();
    const tree = new Parser(
      new Lexer(body).lex().tokens,
      ["github"],
      [],
    ).parse();
    const value = new Evaluator(
      tree,
      JSON.parse(
        JSON.stringify({
          github: {
            event_name: "workflow_run",
            repository: REPOSITORY,
            event: { workflow_run: event },
          },
        }),
        data.reviver,
      ) as data.Dictionary,
      new Map(),
    ).evaluate();
    return (value as data.BooleanData).value;
  };

  test("a pull request of this repository: yes; a fork's, the merge queue's, main's: no", () => {
    const run = (event: string, repo: string) =>
      evaluate(job.if ?? "", {
        event,
        head_repository: { full_name: repo },
      });
    expect(run("pull_request", REPOSITORY)).toBe(true);
    expect(run("pull_request", "someone/OpenBot")).toBe(false);
    expect(run("merge_group", REPOSITORY)).toBe(false);
    expect(run("push", REPOSITORY)).toBe(false);
  });

  test("on a requested run only, with no checkout and only the permissions to cancel and read PR identity", () => {
    expect(workflow.on.workflow_run.types).toEqual(["requested"]);
    expect(workflow.on.workflow_run.workflows).toContain("CI");
    expect(
      job.steps.some((one) =>
        (one as { uses?: string }).uses?.startsWith("actions/checkout"),
      ),
    ).toBe(false);
    expect(job.steps).toHaveLength(1);
    expect(job.permissions).toEqual({
      actions: "write",
      "pull-requests": "read",
    });
  });
});

describe("live PR identity bounds supersession", () => {
  test("a delayed older trigger cannot cancel the current head, even with a smaller run id", () => {
    const after = supersede([stale(100, "ci.yml")], {}, [[pull(SHA)]]);
    expect(after.forceCancelled).toEqual([]);
  });

  test("an ambiguous branch or a closed PR cannot authorize cancellation", () => {
    for (const pulls of [
      [],
      [pull(), pull(NEWER, 102)],
      [{ ...pull(), state: "closed" }],
    ]) {
      expect(
        supersede([stale(100, "ci.yml")], {}, [pulls]).forceCancelled,
      ).toEqual([]);
    }
  });

  test("another PR is preserved; an empty association uses unique lifetime branch history", () => {
    const after = supersede([
      { ...stale(100, "ci.yml"), pull_requests: [{ number: 102 }] },
      { ...stale(101, "ci.yml"), pull_requests: [] },
      stale(102, "ci.yml"),
    ]);
    expect(after.forceCancelled).toEqual(["101", "102"]);
  });

  test("a force push back during cancellation preserves the newly current head", () => {
    const after = supersede(
      [stale(100, "ci.yml"), stale(101, "desktop.yml")],
      {},
      [[pull()], [pull()], [pull(SHA)]],
    );
    expect(after.forceCancelled).toEqual(["100"]);
  });

  test("same-head ready, draft, edits and retargets keep their validation", () => {
    expect(
      supersede([run(100, "ci.yml", { head_sha: NEWER })]).forceCancelled,
    ).toEqual([]);
  });

  test("one cancellation declares its actual API calls; more targets add three each", () => {
    const budget = JSON.parse(
      readFileSync(join(ROOT, ".github/api-budgets.json"), "utf8"),
    );
    const after = supersede([stale(100, "ci.yml")]);
    expect(after.calls.length).toBe(7);
    expect(after.calls.length).toBe(
      budget["supersede before cancels"].rest +
        budget["supersede per cancel including run and PR rechecks"].rest,
    );
    expect(budget["per run"]["supersede.yml"].rest).toBe(after.calls.length);
    expect(
      supersede([stale(100, "ci.yml"), stale(101, "desktop.yml")]).calls.length,
    ).toBe(10);
  });
});

test("all current PR workflows and their matrix jobs are covered, but other triggers and unknown workflows are isolated", () => {
  const files = readdirSync(join(ROOT, ".github/workflows"))
    .filter((file) => {
      const w = Bun.YAML.parse(
        readFileSync(join(ROOT, ".github/workflows", file), "utf8"),
      ) as { on: Record<string, unknown> };
      return Object.hasOwn(w.on, "pull_request");
    })
    .sort();
  expect(files).toHaveLength(12);
  const after = supersede([
    ...files.map((file, i) => stale(100 + i, file)),
    ...[
      "push",
      "workflow_dispatch",
      "schedule",
      "merge_group",
      "workflow_run",
    ].map((event, i) => run(200 + i, "ci.yml", { event })),
    stale(300, "future-cleanup.yml"),
  ]);
  expect(after.forceCancelled).toEqual(files.map((_, i) => String(100 + i)));
  for (const id of after.forceCancelled) {
    const ended = after.runs.find((one) => String(one.id) === id);
    expect(ended?.conclusion).toBe("cancelled");
    expect(ended?.jobs?.every((job) => job.conclusion === "cancelled")).toBe(
      true,
    );
  }
  expect(after.calls.length).toBe(4 + 3 * files.length + 1); // one read rejects the unknown path
});

test("a missing live recheck stops before cancelling anything", () => {
  const after = supersede([stale(100, "ci.yml")], {}, [[pull()], []]);
  expect(after.forceCancelled).toEqual([]);
  expect(after.out).toContain("stopping cancellation");
});

test("trigger identity and first attempt must match the event", () => {
  for (const trigger of [
    { event: "push" },
    { head_sha: SHA },
    { head_branch: "other" },
    { head_repository: { full_name: "someone/OpenBot" } },
    { pull_requests: [{ number: 102 }] },
    { run_attempt: 2 },
  ])
    expect(
      supersede([stale(100, "ci.yml")], { trigger }).forceCancelled,
    ).toEqual([]);
});

test("a retarget or base update during cancellation stops the helper", () => {
  for (const base of [
    { ...pull().base, ref: "release/next" },
    { ...pull().base, sha: "b".repeat(40) },
    { ...pull().base, repo: { full_name: "someone/OpenBot" } },
  ])
    expect(
      supersede([stale(100, "ci.yml")], {}, [[pull()], [{ ...pull(), base }]])
        .forceCancelled,
    ).toEqual([]);
});

test("empty associations never infer a reused branch or a run from before the PR opened", () => {
  const target = { ...stale(100, "ci.yml"), pull_requests: [] };
  expect(
    supersede([target], {}, [
      [pull(), { ...pull(NEWER, 102), state: "closed" }],
    ]).forceCancelled,
  ).toEqual([]);
  expect(
    supersede([{ ...target, created_at: "2026-12-29T00:00:00Z" }])
      .forceCancelled,
  ).toEqual([]);
});

test("recorded cancellation 52887628034 still ends the obsolete CI run with empty associations", () => {
  const recorded = JSON.parse(
    readFileSync(
      join(ROOT, "scripts/fixtures/supersede/empty-associations.json"),
      "utf8",
    ),
  );
  const env = stepEnv(step, {
    "github.token": "token",
    "github.repository": REPOSITORY,
    "github.event.workflow_run.id": String(recorded.trigger.id),
    "github.event.workflow_run.head_sha": recorded.trigger.head_sha,
    "github.event.workflow_run.head_branch": recorded.trigger.head_branch,
  });
  const live = {
    ...pull(recorded.trigger.head_sha, recorded.pull.number),
    created_at: recorded.pull.created_at,
    head: {
      ...pull().head,
      sha: recorded.trigger.head_sha,
      ref: recorded.pull.head.ref,
    },
    base: { ...pull().base, ref: recorded.pull.base.ref },
  };
  const trigger = {
    ...run(recorded.trigger.id, "desktop.yml"),
    ...recorded.trigger,
    jobs: [fake.job("changes", null, [null], { ends_at_look: 1000 })],
  };
  const target = { ...stale(recorded.target.id, "ci.yml"), ...recorded.target };
  const after = fake.bash(step?.run ?? "", env, [trigger, target], {}, [
    [live],
  ]);
  expect(after.forceCancelled).toEqual([String(recorded.target.id)]);
  expect(after.out).toContain("verified its unique branch history");
  expect(after.runs.find((r) => r.id === target.id)?.conclusion).toBe(
    "cancelled",
  );
});

test("a fresh candidate read refuses changed identity, completed work or the current head", () => {
  for (const on_read of [
    { head_sha: NEWER },
    { status: "completed" },
    { event: "push" },
    { head_branch: "another" },
  ])
    expect(
      supersede([{ ...stale(100, "ci.yml"), on_read }]).forceCancelled,
    ).toEqual([]);
});

test("shell-looking branch text stays data in API arguments", () => {
  const branch = "fix/$(false);literal";
  const live = { ...pull(), head: { ...pull().head, ref: branch } };
  const after = supersede(
    [{ ...stale(100, "ci.yml"), head_branch: branch }],
    { branch, trigger: { head_branch: branch } },
    [[live]],
  );
  expect(after.forceCancelled).toEqual(["100"]);
  expect(
    after.calls.some((call) => call.includes(`head=CopilotKit:${branch}`)),
  ).toBe(true);
});

test("a cancellation retry rechecks the head after backoff", () => {
  const target = { ...stale(100, "ci.yml"), force_errors: 1 };
  const changed = supersede([target], { retry: true }, [
    [pull()],
    [pull()],
    [pull(SHA)],
  ]);
  expect(changed.forceCancelled).toEqual([]);
  expect(
    changed.calls.filter((call) => call.includes("/force-cancel")),
  ).toHaveLength(1);
  const unchanged = supersede([target], { retry: true });
  expect(unchanged.forceCancelled).toEqual(["100"]);
  expect(
    unchanged.calls.filter((call) => call.includes("/force-cancel")),
  ).toHaveLength(2);
  expect(unchanged.calls.length).toBe(10); // first attempt 6, then two reads and the retried POST
});

test("a reused branch keeps ordinary supersession when runs explicitly name the open PR", () => {
  const after = supersede([stale(100, "ci.yml")], {}, [
    [pull(), { ...pull(SHA, 102), state: "closed" }],
  ]);
  expect(after.forceCancelled).toEqual(["100"]);
});

test("a requested run with skipped or unavailable planning leaves older heads alone", () => {
  for (const jobs of [
    [],
    [fake.job("changes", "skipped", []), fake.job("verify", null, [null])],
  ]) {
    const after = supersede([stale(100, "ci.yml")], { trigger: { jobs } });
    expect(after.forceCancelled).toEqual([]);
    expect(after.lists).toBe(0);
    expect(after.calls.at(-1)).toContain(`/runs/${TRIGGER}/attempts/1/jobs`);
  }
});
