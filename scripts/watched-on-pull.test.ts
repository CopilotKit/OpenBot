/**
 * Every job "main is green" watches on main holds a pull request too (scripts/watched-on-pull.ts).
 *
 * FOUND 16 DECEMBER 2026: pull request 4112 merged with Desktop's `app / tests (windows, rust)` red,
 * and main went red. Desktop runs as a workflow of its own, started by its paths; `verify`, the one
 * required check of this repository's own workflows, needed only CI's jobs.
 *
 * The first part holds the rule to Desktop's run on 4112's head as GitHub listed it
 * (watched-on-pull.fixtures/, read from this repository on 16 Dec 2026). The second holds the class:
 * every workflow and commit status main-is-green.ts watches is covered by a check a pull request
 * must pass, or says here why it cannot be; a workflow added to the watched list, or a watched job a
 * pull request never runs, fails this test.
 */
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DESKTOP_CHECKS } from "./desktop-ci-jobs";
import { type Run, WATCHED, WATCHED_STATUSES } from "./main-is-green";
import {
  desktopPaths,
  type Job,
  judge,
  OWN,
  others,
  verdict,
} from "./watched-on-pull";

setDefaultTimeout(15_000);

const ROOT = join(import.meta.dir, "..");
const REPO = "CopilotKit/OpenBot";
const fixture = <T>(name: string) =>
  JSON.parse(
    readFileSync(
      join(import.meta.dir, "watched-on-pull.fixtures", name),
      "utf8",
    ),
  ) as T;

/** Desktop's run on 4112's head (27ff786f), finished red, and its jobs. */
const runs4112 = fixture<{ workflow_runs: Run[] }>(
  "pull-4112-desktop-runs.json",
).workflow_runs;
const jobs4112 = fixture<{ jobs: Job[] }>("pull-4112-desktop-jobs.json").jobs;
const HEAD = "27ff786f9e685a3deb5cb4d64d498ee0386bee2c";
const DESKTOP = WATCHED.find((w) => w.file === "desktop.yml");
if (!DESKTOP) throw new Error("main-is-green.ts no longer watches Desktop.");

/** The run as GitHub listed it while it was still going. */
const running = (run: Run): Run => ({
  ...run,
  status: "in_progress",
  conclusion: null,
});

describe("a watched workflow's run on the pull request's head", () => {
  test("4112: Desktop red on the head holds the pull request, naming the Rust tests", () => {
    const v = verdict(DESKTOP, runs4112, () => jobs4112);
    expect(v.state).toBe("fail");
    expect(v.message).toContain("app / tests (windows, rust)");
    expect(v.message).toContain(runs4112[0]?.html_url ?? "?");
    // Only what failed: not the jobs that passed, nor the stop job that ran because of it.
    expect(v.message).not.toContain("app / app (windows)");
  });

  test("a run still going is waited for; none on the head (no path of its changed) holds nothing", () => {
    expect(verdict(DESKTOP, runs4112.map(running), () => jobs4112).state).toBe(
      "wait",
    );
    expect(verdict(DESKTOP, [], () => []).state).toBe("pass");
  });

  test("passed, skipped or neutral passes; cancelled or timed out holds", () => {
    const as = (conclusion: string) =>
      verdict(
        DESKTOP,
        runs4112.map((r) => ({ ...r, conclusion })),
        () => [],
      ).state;
    expect(["success", "skipped", "neutral"].map(as)).toEqual([
      "pass",
      "pass",
      "pass",
    ]);
    expect(
      ["cancelled", "timed_out", "startup_failure", "action_required"].map(as),
    ).toEqual(["fail", "fail", "fail", "fail"]);
  });

  test("the newest run on the head decides: a re-run to green after a red one passes", () => {
    const red = { ...runs4112[0], created_at: "2026-12-16T04:29:05Z" } as Run;
    const green = {
      ...red,
      id: red.id + 1,
      conclusion: "success",
      created_at: "2026-12-16T05:00:00Z",
    };
    expect(verdict(DESKTOP, [red, green], () => jobs4112).state).toBe("pass");
  });

  test("judge waits about a minute a look while Desktop runs, then holds on its red", async () => {
    let looks = 0;
    const slept: number[] = [];
    const paths: string[] = [];
    const get = <T>(path: string): T => {
      paths.push(path);
      if (path.includes("/jobs")) return { jobs: jobs4112 } as T;
      looks++;
      return {
        workflow_runs: looks < 3 ? runs4112.map(running) : runs4112,
      } as T;
    };
    let clock = 0;
    const verdicts = await judge(REPO, HEAD, {
      get,
      now: () => clock,
      sleep: async (s) => {
        slept.push(s);
        clock += s * 1000;
      },
      say: () => {},
    });
    expect(verdicts.map((v) => v.state)).toEqual(["fail"]);
    expect(slept.length).toBe(2);
    for (const s of slept) expect(s).toBeGreaterThanOrEqual(60);
    expect(paths[0]).toBe(
      `repos/${REPO}/actions/workflows/desktop.yml/runs?head_sha=${HEAD}&event=pull_request&per_page=20`,
    );
  });

  test("its requests stay within .github/api-budgets.json: one when nothing ran, one a minute while waiting", async () => {
    const budgets = JSON.parse(
      readFileSync(join(ROOT, ".github/api-budgets.json"), "utf8"),
    ) as Record<string, { rest: number }>;
    let asked = 0;
    await judge(REPO, HEAD, {
      get: <T>() => {
        asked++;
        return { workflow_runs: [] } as T;
      },
      say: () => {},
    });
    expect(asked).toBeLessThanOrEqual(
      budgets[
        "watched-on-pull per pull request run, no watched workflow ran on its head"
      ]?.rest ?? 0,
    );
    let looks = 0;
    let clock = 0;
    await judge(REPO, HEAD, {
      minutes: 10,
      get: <T>() => {
        looks++;
        return { workflow_runs: runs4112.map(running) } as T;
      },
      now: () => clock,
      sleep: async (s) => {
        clock += s * 1000;
      },
      say: () => {},
    });
    const perMinute =
      budgets[
        "watched-on-pull per minute it waits for a watched workflow's run"
      ]?.rest ?? 0;
    expect(looks).toBeLessThanOrEqual(10 * perMinute + 1);
  });

  test("judge fails a run that has not finished by its deadline", async () => {
    let clock = 0;
    const verdicts = await judge(REPO, HEAD, {
      minutes: 2,
      get: <T>() => ({ workflow_runs: runs4112.map(running) }) as T,
      now: () => clock,
      sleep: async (s) => {
        clock += s * 1000;
      },
      say: () => {},
    });
    expect(verdicts.map((v) => v.state)).toEqual(["fail"]);
    expect(verdicts[0]?.message).toContain("had not finished");
  });
});

test("the full merge diff selects Desktop after a rename away and a later unrelated push", () => {
  const { on } = Bun.YAML.parse(
    readFileSync(join(ROOT, ".github/workflows/desktop.yml"), "utf8"),
  ) as { on: { pull_request: { paths: string[] } } };
  const cwd = mkdtempSync(join(tmpdir(), "openbot-desktop-selection-"));
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=test@example.com",
        "-c",
        "commit.gpgsign=false",
        ...args,
      ],
      { cwd },
    );
  const write = (path: string) => writeFileSync(join(cwd, path), path);
  try {
    git("init", "-q", "-b", "main");
    mkdirSync(join(cwd, "desktop"));
    write("desktop/test.rs");
    git("add", ".");
    git("commit", "-qm", "base");
    git("switch", "-qc", "feature");
    git("mv", "desktop/test.rs", "moved.rs");
    git("commit", "-qm", "move Desktop file out of scope");
    write("later.txt");
    git("add", ".");
    git("commit", "-qm", "unrelated later push");
    expect(desktopPaths(on.pull_request.paths, cwd)).toBe(false); // Just the latest commit.
    git("switch", "-q", "main");
    git("merge", "--no-ff", "-qm", "test merge", "feature");
    expect(desktopPaths(on.pull_request.paths, cwd)).toBe(true);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("Desktop on the same SHA needs the current ready attempt for the current target", async () => {
  const pull = {
    number: 4112,
    state: "open",
    draft: false,
    head: { sha: HEAD, ref: "feature", repo: { full_name: REPO } },
    base: { ref: "main", sha: "b".repeat(40) },
  };
  const readyAt = "2027-01-01T00:00:10Z";
  const formerReadyAt = "2027-01-01T00:00:06Z";
  const receipt = (kind: string, action: string, at: string) =>
    `Validation event: ${kind} ${action} PR 4112 at ${at} into main base ${pull.base.sha}`;
  const timeline = [
    { event: "ready_for_review", created_at: formerReadyAt },
    { event: "convert_to_draft", created_at: "2027-01-01T00:00:08Z" },
    { event: "ready_for_review", created_at: readyAt },
  ];
  const base = {
    ...runs4112[0],
    path: ".github/workflows/desktop.yml",
    workflow_id: 7,
    head_branch: pull.head.ref,
    head_repository: pull.head.repo,
    head_sha: HEAD,
    event: "pull_request",
    run_attempt: 1,
    status: "completed",
    conclusion: "success",
  };
  const stale = {
    ...base,
    id: 100,
    created_at: "2027-01-01T00:00:05Z",
    pull_requests: [{ number: 4112, base: { ref: "harness-cc" } }],
  };
  const skipped = {
    ...base,
    id: 101,
    display_title: receipt("metadata", "edited", readyAt),
    created_at: readyAt,
    pull_requests: [{ number: 4112, base: { ref: "main" } }],
  };
  const ready = {
    ...skipped,
    id: 102,
    display_title: receipt("ready", "ready_for_review", readyAt),
  };
  const red = {
    ...ready,
    id: 104,
    created_at: "2027-01-01T00:00:11Z",
    conclusion: "failure",
  };
  const delayed = {
    ...ready,
    id: 105,
    created_at: "2027-01-01T00:00:20Z",
    display_title: receipt("ready", "ready_for_review", formerReadyAt),
  };
  const step = (name: string) => ({
    name,
    status: "completed",
    conclusion: "success",
  });
  const plan = {
    name: "changes",
    conclusion: "success",
    steps: [
      step("Ready Desktop plan: true true ready_for_review PR 4112 into main"),
      step(`Desktop checkout: ${"d".repeat(40)} head ${HEAD}`),
    ],
  };
  const jobs = [
    plan,
    ...[...DESKTOP_CHECKS.core, ...DESKTOP_CHECKS.app].map((name) => ({
      name,
      conclusion: "success",
    })),
  ];
  const ambiguity = {
    ...ready,
    id: 103,
    conclusion: "failure",
    pull_requests: [{ number: 4112 }],
  };
  let clock = 0;
  let looks = 0;
  const paths: string[] = [];
  let includeAmbiguity = false;
  let incomplete = false;
  let wrongAttempt = false;
  let missingSchema = false;
  let replayEarlierReady = false;
  let includeRed = false;
  let omit: string | undefined;
  const options: NonNullable<Parameters<typeof judge>[2]> = {
    desktop: {
      pull,
      expected: true,
      history: timeline,
    },
    get: <T>(path: string) => {
      paths.push(path);
      if (path.endsWith("/runs/102")) return ready as T;
      if (path.endsWith("/runs/105")) return delayed as T;
      if (path.endsWith("/pulls/4112")) return pull as T;
      if (path.includes("/timeline?")) return timeline as T;
      const id = Number(path.match(/runs\/(\d+)\/attempts/)?.[1]);
      if (id) {
        const marker = {
          name: "Validation event schema v2",
          conclusion: "skipped",
        };
        const rows = [
          ...(!missingSchema || id === 101 ? [marker] : []),
          ...(id === 101
            ? []
            : id === 103 || id === 104
              ? [{ name: "changes", conclusion: "failure" }]
              : jobs.filter((job) => job.name !== omit)),
        ];
        return {
          jobs: rows.map((job, index) => ({
            id: index + 1,
            status: "completed",
            run_id: id,
            run_attempt: wrongAttempt ? 2 : 1,
            head_sha: HEAD,
            ...job,
          })),
          total_count: rows.length,
        } as T;
      }
      looks++;
      const runs = [
        stale,
        skipped,
        ...(looks > 1 ? [ready] : []),
        ...(includeAmbiguity ? [ambiguity] : []),
        ...(replayEarlierReady ? [delayed] : []),
        ...(includeRed ? [red] : []),
      ];
      return {
        workflow_runs: runs,
        total_count: incomplete ? 101 : runs.length,
      } as T;
    },
    now: () => clock,
    sleep: async (s) => {
      clock += s * 1000;
    },
    say: () => {},
  };
  const verdicts = await judge(REPO, HEAD, options);
  expect(looks).toBeGreaterThanOrEqual(3);
  expect(clock).toBeGreaterThan(0);
  expect(verdicts[0]?.state).toBe("pass");
  expect(verdicts[0]?.run?.id).toBe(ready.id);
  expect(paths.some((path) => path.includes("/runs/100/"))).toBe(false);
  expect(paths.some((path) => path.includes("/runs/102/attempts/1/jobs"))).toBe(
    true,
  );

  missingSchema = true;
  expect((await judge(REPO, HEAD, options))[0]?.state).toBe("fail");
  missingSchema = false;
  omit = "app / tests (windows, rust)";
  const [unproven] = await judge(REPO, HEAD, options);
  expect(unproven?.state).toBe("fail");
  expect(unproven?.message).toContain(omit);
  omit = undefined;
  replayEarlierReady = true;
  includeRed = true;
  const [currentRed] = await judge(REPO, HEAD, options);
  expect(currentRed?.state).toBe("fail");
  expect(currentRed?.run?.id).toBe(red.id);
  includeRed = false;
  expect((await judge(REPO, HEAD, options))[0]?.run?.id).toBe(ready.id);
  replayEarlierReady = false;
  includeAmbiguity = true;
  expect((await judge(REPO, HEAD, options))[0]?.message).toContain(
    "incomplete or conflicting PR or target",
  );
  includeAmbiguity = false;
  incomplete = true;
  await expect(judge(REPO, HEAD, options)).rejects.toThrow(
    "Incomplete Desktop workflow history",
  );
  incomplete = false;
  wrongAttempt = true;
  await expect(judge(REPO, HEAD, options)).rejects.toThrow("Job identity");
});

test("Desktop's real planner step verifies GitHub's merge checkout and the head tested by its jobs", () => {
  const read = (file: string) =>
    Bun.YAML.parse(
      readFileSync(join(ROOT, ".github/workflows", file), "utf8"),
    ) as {
      jobs: Record<
        string,
        {
          steps?: { name?: string; with?: { ref?: string }; run?: string }[];
          with?: { ref: string };
        }
      >;
    };
  const workflow = read("desktop.yml");
  const step = workflow.jobs.changes?.steps?.find((step) =>
    step.name?.startsWith("Desktop checkout: "),
  );
  expect(step?.run).toBeDefined();
  const headRef = `\${{ github.event.pull_request.head.sha || github.sha }}`;
  expect(
    workflow.jobs.changes?.steps?.find((step) => step.with)?.with?.ref,
  ).toBeUndefined();
  for (const name of ["core", "live"])
    expect(
      workflow.jobs[name]?.steps?.find((step) => step.with?.ref)?.with?.ref,
    ).toBe(headRef);
  expect(workflow.jobs.app?.with?.ref).toBe(headRef);
  const build = read("desktop-build.yml");
  for (const name of ["app", "tests"])
    expect(
      build.jobs[name]?.steps?.find((step) => step.with?.ref)?.with?.ref,
    ).toBe(`\${{ inputs.ref }}`);

  const directory = mkdtempSync(join(tmpdir(), "openbot-desktop-checkout-"));
  try {
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: directory, encoding: "utf8" }).trim();
    git("init", "--quiet");
    git(
      "-c",
      "user.name=CI",
      "-c",
      "user.email=ci@example.test",
      "commit",
      "--quiet",
      "--allow-empty",
      "-m",
      "base",
    );
    const base = git("rev-parse", "HEAD");
    const tree = git("rev-parse", "HEAD^{tree}");
    const commit = (message: string, ...parents: string[]) =>
      git(
        "-c",
        "user.name=CI",
        "-c",
        "user.email=ci@example.test",
        "commit-tree",
        tree,
        ...parents.flatMap((parent) => ["-p", parent]),
        "-m",
        message,
      );
    const head = commit("PR head", base);
    const tip = commit("target advanced", base);
    const merge = commit("PR merge", tip, head);
    git("checkout", "--quiet", "--detach", merge);
    const prove = (sha: string, prHead: string) =>
      spawnSync("bash", ["-ec", step?.run ?? "exit 2"], {
        cwd: directory,
        env: { ...process.env, GITHUB_SHA: sha, PR_HEAD: prHead },
      }).status;
    expect(prove(merge, head)).toBe(0);
    expect(prove(merge, base)).toBe(1);
    expect(prove(head, head)).toBe(1);
    git("checkout", "--quiet", "--detach", head);
    expect(prove(head, head)).toBe(1);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

/**
 * FOUND 17 DECEMBER 2026, pull request 4274: marked ready right after a push, it had two Desktop runs
 * on its head created in the same second (20:08:00Z). The first, 50146306520, was cancelled at once by
 * Desktop's concurrency group; the second, 50146308021, ran. The fixture is GitHub's listing as the
 * job read it at 20:33:30, in GitHub's order (the cancelled run first): each run is its attempt 1 as
 * the API returns it (`actions/runs/<id>/attempts/1`), with 50146308021 still in progress, as the
 * job's own log said it was for the 25 minutes before. The job picked the cancelled run, failed, and
 * its stop-on-failure cancelled the live run four seconds later.
 */
const runs4274 = fixture<{ workflow_runs: Run[] }>(
  "pull-4274-desktop-runs.json",
).workflow_runs;
const HEAD_4274 = "c5f50eecaf9cf05223df08af773550c13cad390d";
const LIVE_4274 = 50146308021;

describe("two runs of a watched workflow created in the same second (4274)", () => {
  const finished = (run: Run): Run =>
    run.id === LIVE_4274
      ? { ...run, status: "completed", conclusion: "success" }
      : run;

  test("judge waits on the live run, never the cancelled one it replaced, then passes on its green", async () => {
    let looks = 0;
    const said: string[] = [];
    let clock = 0;
    const verdicts = await judge(REPO, HEAD_4274, {
      get: <T>(path: string): T => {
        if (path.includes("/jobs")) return { jobs: [] } as T;
        looks++;
        return {
          workflow_runs: looks < 3 ? runs4274 : runs4274.map(finished),
        } as T;
      },
      now: () => clock,
      sleep: async (s) => {
        clock += s * 1000;
      },
      say: (line) => said.push(line),
    });
    expect(verdicts.map((v) => v.state)).toEqual(["pass"]);
    expect(verdicts[0]?.message).toContain(`/runs/${LIVE_4274}`);
    for (const line of said) expect(line).toContain(`/runs/${LIVE_4274}`);
  });

  test("the order GitHub lists them in decides nothing", () => {
    for (const listed of [runs4274, [...runs4274].reverse()]) {
      const v = verdict(DESKTOP, listed, () => []);
      expect(v.state).toBe("wait");
      expect(v.state === "wait" && v.run?.id).toBe(LIVE_4274);
    }
  });

  test("a cancelled run that a run started again on the head replaced is not the result; one nothing replaced still holds", () => {
    // The older run started again after the newer one was cancelled: the run again is the result.
    const [old, live] = runs4274 as [Run, Run];
    const ranAgain = {
      ...old,
      status: "in_progress",
      conclusion: null,
      run_attempt: 2,
      run_started_at: "2026-12-17T20:36:09Z",
    } as Run;
    const cancelled = {
      ...live,
      status: "completed",
      conclusion: "cancelled",
    };
    const v = verdict(DESKTOP, [cancelled, ranAgain], () => []);
    expect(v.state === "wait" && v.run?.id).toBe(old.id);
    // Cancelled with nothing after it on the head (by hand): it holds, as before.
    expect(verdict(DESKTOP, [cancelled], () => []).state).toBe("fail");
  });
});

// ---- The class: whatever holds main holds a pull request ----

type Trigger = {
  paths?: string[];
  "paths-ignore"?: string[];
  branches?: string[];
};
type Step = {
  run?: string;
  env?: Record<string, string>;
  with?: Record<string, string>;
};
type WorkflowJob = {
  if?: string;
  needs?: string | string[];
  steps?: Step[];
  uses?: string;
};
type Workflow = {
  on: { pull_request?: Trigger | null; push?: Trigger | null };
  jobs: Record<string, WorkflowJob>;
};
const workflow = (file: string) =>
  Bun.YAML.parse(
    readFileSync(join(ROOT, ".github/workflows", file), "utf8"),
  ) as Workflow;
const needsOf = (job: WorkflowJob | undefined) =>
  job?.needs === undefined
    ? []
    : Array.isArray(job.needs)
      ? job.needs
      : [job.needs];

/**
 * Jobs of a watched workflow that run on main's pushes but never on a pull request, each with why it
 * cannot hold one. Anything else such a job is a hole in the gate.
 */
const PUSH_ONLY: Record<string, string> = {
  "ci.yml/settle":
    "batches main's real-browser jobs about once in 20 minutes; it only waits, and a pull request runs those jobs itself",
};

/**
 * Watched commit statuses a pull request is not held to, each with why. `journeys on main` is the
 * server's end-to-end journeys on main's commits, run after a commit lands by decision (15 Dec 2026:
 * journeys on main, not on pull requests); a pull request's own answer from the server is the
 * required `server compatibility`.
 */
const STATUSES_ON_MAIN_ONLY: Record<string, string> = {
  "journeys on main":
    "the server runs the journeys on main's commits after they land, by decision; a pull request has `server compatibility`",
};

describe("every job main-is-green watches holds a pull request", () => {
  const ci = workflow(OWN);
  const verifyNeeds = needsOf(ci.jobs.verify);

  test("CI is watched, and `verify` needs every one of its jobs", () => {
    expect(WATCHED.map((w) => w.file)).toContain(OWN);
    expect([...verifyNeeds].sort()).toEqual(
      Object.keys(ci.jobs)
        .filter((id) => id !== "verify")
        .sort(),
    );
  });

  test("`verify` needs `watched workflows`, which reads every other watched workflow on the pull request's head", () => {
    expect(verifyNeeds).toContain("watched");
    const job = ci.jobs.watched;
    expect(job?.if).toBe(
      "github.event_name == 'pull_request' && needs.changes.outputs.draft == 'false'",
    );
    const step = job?.steps?.find((s) =>
      s.run?.includes("scripts/watched-on-pull.ts"),
    );
    expect(step?.run).toBe('bun scripts/watched-on-pull.ts "$HEAD_SHA"');
    expect(step?.env?.HEAD_SHA).toBe(
      `\${{ github.event.pull_request.head.sha }}`,
    );
    // Its sparse checkout holds the script and everything it imports.
    const files = (job?.steps?.[0]?.with?.["sparse-checkout"] ?? "")
      .split("\n")
      .map((l) => l.trim());
    for (const file of [
      "scripts/watched-on-pull.ts",
      "scripts/main-is-green.ts",
      "scripts/run-order.ts",
      "scripts/gh.ts",
      "scripts/gh.sh",
    ])
      expect(files).toContain(file);
    // It reads exactly the watched list, less CI.
    expect(others().map((w) => w.file)).toEqual(
      WATCHED.map((w) => w.file).filter((f) => f !== OWN),
    );
  });

  test("each watched workflow runs on a pull request for every path it runs for on main", () => {
    for (const { file } of WATCHED) {
      const on = workflow(file).on;
      expect({ file, pull_request: on.pull_request !== undefined }).toEqual({
        file,
        pull_request: true,
      });
      const pr = on.pull_request ?? {};
      const push = on.push ?? {};
      // A pull request's filter that is narrower than main's would leave a job main runs unrun.
      expect({
        file,
        paths: pr.paths ?? null,
        ignore: pr["paths-ignore"] ?? null,
      }).toEqual({
        file,
        paths: push.paths ?? null,
        ignore: push["paths-ignore"] ?? null,
      });
    }
  });

  test("no watched job runs on main's pushes alone, unless it says why here", () => {
    const pushOnly: string[] = [];
    for (const { file } of WATCHED)
      for (const [id, job] of Object.entries(workflow(file).jobs))
        if (
          /github\.event_name\s*==\s*'push'/.test(job.if ?? "") &&
          !/\|\|/.test(job.if ?? "")
        )
          pushOnly.push(`${file}/${id}`);
    expect(pushOnly.sort()).toEqual(Object.keys(PUSH_ONLY).sort());
  });

  test("every watched commit status holds a pull request, or says why not", () => {
    expect(WATCHED_STATUSES.map((s) => s.context).sort()).toEqual(
      Object.keys(STATUSES_ON_MAIN_ONLY).sort(),
    );
  });
});
