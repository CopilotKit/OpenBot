/**
 * A fake `gh` for the scripts that stop a pull request's checks (.github/actions/stop-on-failure,
 * .github/workflows/stop-run.yml): it answers the calls they make the way GitHub's API does, keeps
 * what they changed, and lets a test run the scripts' real bash against it.
 *
 * - `api repos/R/actions/runs` lists runs as "List workflow runs for a repository" does (head_sha,
 *   branch: the run's head branch, event; every status). A run with `listed_from` is not listed
 *   before that many lists: GitHub created it while the stop was cancelling.
 * - `api repos/R/actions/runs/ID` is "Get a workflow run"; `.../ID/jobs` is "List jobs for a workflow
 *   run". A job with `ends_at_look` is in progress until that many looks at its run's jobs, then
 *   completed with its conclusion: a failed job's steps that keep the logs take a while.
 * - `api -X POST .../runs/ID/cancel` cancels the run as GitHub does: there is no call that cancels
 *   one job, so every job not yet completed is completed as cancelled, every completed one keeps its
 *   conclusion, and the run is completed as cancelled; a run already over answers 409.
 *   A run with `ignores_cancel` answers the cancel and stays as it is, as a run waiting for a runner
 *   did on 10 Dec 2026; `api -X POST .../force-cancel` cancels it.
 * - `api -X POST .../workflows/FILE/dispatches -f ref=REF -f inputs[k]=v` records the dispatch.
 * - `api repos/R/contents/PATH` is "Get repository content" with the raw media type: the file the
 *   test gave (`files`), or a 404.
 * - `api repos/R/pulls` and `.../pulls/NUMBER` read the supplied public PR snapshots in order,
 *   holding the last snapshot thereafter, so a force push between reads can be reproduced.
 * --jq is applied with jq, as gh does.
 * https://docs.github.com/en/rest/actions/workflow-runs, https://docs.github.com/en/rest/actions/workflow-jobs
 */
import { expect } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const FAKE_GH = `#!/usr/bin/env bun
import { readFileSync, writeFileSync } from "node:fs";
const file = process.env.FAKE_GH_STATE;
const state = JSON.parse(readFileSync(file, "utf8"));
const save = () => writeFileSync(file, JSON.stringify(state));
const args = process.argv.slice(2);
state.calls.push(args.join(" "));
const jobsOf = (run) => (run.jobs ?? []).map((job, index) => {
  const over = job.ends_at_look === undefined || (state.looks[run.id] ?? 0) >= job.ends_at_look;
  return { id: index + 1, run_id: run.id, run_attempt: run.run_attempt ?? 1, head_sha: run.head_sha,
    ...job, status: over ? "completed" : "in_progress", conclusion: over ? job.conclusion : null };
});
// A run's conclusion as GitHub lists it: none until it completes; a cancelled run (a stop, a newer
// push, by hand) is cancelled whatever its jobs say, even its failed ones (run 48740078712, 11 Dec
// 2026: its tests job failed, the run concluded cancelled); else failure when a job failed.
const conclusionOf = (run) => run.status !== "completed" ? null
  : run.conclusion ?? (jobsOf(run).some((job) => job.conclusion === "failure") ? "failure" : "success");
const cancel = (run) => {
  run.jobs = jobsOf(run).map((job) => job.status === "completed" ? job : { ...job, conclusion: "cancelled", steps: job.steps.map((s) => ({ ...s, conclusion: s.conclusion ?? "cancelled" })) });
  for (const job of run.jobs) delete job.ends_at_look;
  run.status = "completed";
  run.conclusion = "cancelled";
};
// "Cancel a workflow run": 202, or 409 when the run is over already. A run waiting for a runner can
// accept a cancel (202) and never apply it.
const cancelled = /\\/actions\\/runs\\/(\\d+)\\/cancel$/.exec(args.find((a) => /\\/runs\\/\\d+\\/cancel$/.test(a)) ?? "");
if (args[0] === "api" && cancelled) {
  const run = state.runs.find((r) => String(r.id) === cancelled[1]);
  if (run?.status === "completed") {
    save();
    process.stderr.write("gh: Cannot cancel a workflow run that is completed. (HTTP 409)\\n");
    process.exit(1);
  }
  state.cancelled.push(cancelled[1]);
  if (run && !run.ignores_cancel) cancel(run);
  save();
  process.exit(0);
}
const forced = /\\/actions\\/runs\\/(\\d+)\\/force-cancel$/.exec(args.find((a) => a.includes("/force-cancel")) ?? "");
if (args[0] === "api" && forced) {
  const run = state.runs.find((r) => String(r.id) === forced[1]);
  if (run?.force_errors > 0) {
    run.force_errors -= 1;
    save();
    process.stderr.write("gh: transient server error (HTTP 503)\\n");
    process.exit(1);
  }
  state.forceCancelled.push(forced[1]);
  if (run) cancel(run);
  save();
  process.exit(0);
}
// "Create a workflow dispatch event": -f ref=REF, -f inputs[NAME]=VALUE; 204.
const dispatch = /\\/actions\\/workflows\\/([^/]+)\\/dispatches$/.exec(args.find((a) => a.endsWith("/dispatches")) ?? "");
if (args[0] === "api" && dispatch) {
  const inputs = {};
  for (let i = 1; i < args.length; i++) if (args[i] === "-f") {
    const [k, ...v] = args[++i].split("=");
    const input = /^inputs\\[(.+)\\]$/.exec(k);
    if (input) inputs[input[1]] = v.join("=");
  }
  state.dispatched.push({ workflow: dispatch[1], inputs });
  save();
  process.exit(0);
}
if (args[0] !== "api") process.exit(2);
let url = "";
let jq = ".";
const params = {};
for (let i = 1; i < args.length; i++) {
  const arg = args[i];
  if (arg === "-X" || arg === "-H") { i++; continue; }
  if (arg === "--paginate") continue;
  if (arg === "-f" || arg === "-F") { const [k, ...v] = args[++i].split("="); params[k] = v.join("="); continue; }
  if (arg === "--jq") { jq = args[++i]; continue; }
  url = arg;
}
const parsed = new URL("https://api.github.com/" + url);
parsed.searchParams.forEach((value, key) => { params[key] = value; });
// "Get repository content" with the raw media type: the file as it is, or 404 (exit 1).
const content = /^\\/repos\\/[^/]+\\/[^/]+\\/contents\\/(.+)$/.exec(parsed.pathname);
if (content) {
  const text = (state.files ?? {})[decodeURIComponent(content[1])];
  save();
  if (text === undefined) process.exit(1);
  process.stdout.write(text);
  process.exit(0);
}
let body;
const pull = /\\/pulls(?:\\/(\\d+))?$/.exec(parsed.pathname);
if (pull) {
  const snapshots = state.pulls ?? [];
  const pulls = snapshots[Math.min(state.pullReads ?? 0, snapshots.length - 1)] ?? [];
  state.pullReads = (state.pullReads ?? 0) + 1;
  body = pull[1] ? pulls.find((p) => String(p.number) === pull[1]) : pulls.filter((p) =>
    (!params.state || params.state === "all" || p.state === params.state) &&
    (!params.head || params.head === p.head.repo.full_name.split("/")[0] + ":" + p.head.ref));
  if (!body) { save(); process.exit(1); }
} else {
const one = /\\/actions\\/runs\\/(\\d+)((?:\\/attempts\\/(\\d+))?\\/jobs)?$/.exec(parsed.pathname);
if (one) {
  const run = state.runs.find((r) => String(r.id) === one[1]);
  if (!run) process.exit(1);
  if (run.on_read) Object.assign(run, run.on_read);
  if (one[2]) {
    if (one[3] && Number(one[3]) !== (run.run_attempt ?? 1)) process.exit(1);
    state.looks[run.id] = (state.looks[run.id] ?? 0) + 1;
    const jobs = jobsOf(run);
    body = { jobs, total_count: jobs.length };
  } else body = run;
} else {
  state.lists += 1;
  body = { workflow_runs: state.runs.filter((run) =>
    (run.listed_from ?? 1) <= state.lists &&
    (!params.head_sha || run.head_sha === params.head_sha) &&
    (!params.branch || run.head_branch === params.branch) &&
    (!params.event || run.event === params.event)).map((run) => ({ ...run, conclusion: conclusionOf(run) })) };
  body.total_count = body.workflow_runs.length;
}
}
save();
const out = Bun.spawnSync(["jq", "-r", jq], { stdin: new TextEncoder().encode(JSON.stringify(body)) });
process.stdout.write(out.stdout);
process.stderr.write(out.stderr);
process.exit(out.exitCode);
`;

export type Step = { if?: string; run?: string; env?: Record<string, string> };
export type FakeJob = {
  name: string;
  conclusion: string | null;
  steps: { name?: string; conclusion: string | null }[];
  runner_name?: string;
  ends_at_look?: number;
};
export type FakePull = {
  number: number;
  state: string;
  created_at: string;
  draft?: boolean;
  base: { ref: string; sha: string; repo: { full_name: string } };
  head: { sha: string; ref: string; repo: { full_name: string } };
};
export type FakeRun = {
  display_title?: string;
  pull_requests?: { number: number; base?: { ref?: string } }[];
  marker?: string | false;
  created_at?: string;
  run_attempt?: number;
  force_errors?: number;
  /** A concurrent API change between list and get. */
  on_read?: {
    display_title?: string;
    head_sha?: string;
    status?: string;
    event?: string;
    head_branch?: string;
  };
  id: number;
  path: string;
  status: string;
  conclusion: string | null;
  head_sha: string;
  head_branch: string;
  event: string;
  head_repository: { full_name: string };
  listed_from?: number;
  ignores_cancel?: boolean;
  jobs?: FakeJob[];
};
export type FakeState = {
  pulls?: FakePull[][];
  pullReads?: number;
  runs: FakeRun[];
  lists: number;
  looks: Record<string, number>;
  calls: string[];
  cancelled: string[];
  forceCancelled: string[];
  dispatched: { workflow: string; inputs: Record<string, string> }[];
  /** The repository's files the contents API serves, by path. */
  files?: Record<string, string>;
  /** What the script printed (its annotations). */
  out?: string;
};

export const SHA = "1111111111111111111111111111111111111111";
/** The run of the job under test. */
export const OWN = 1000;
export const ours = {
  head_sha: SHA,
  head_branch: "fix/ours",
  event: "pull_request",
};

/** The fake for one repository; `cleanup` removes its files. */
export function fakeGitHub(repository: string) {
  const work = mkdtempSync(join(tmpdir(), "fake-gh-runs-"));
  const bin = join(work, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "gh"), FAKE_GH);
  chmodSync(join(bin, "gh"), 0o755);

  const run = (
    id: number,
    file: string,
    fields: Partial<typeof ours> & {
      status?: string;
      /** A completed run's conclusion when it is not its jobs' (a cancelled run). */
      conclusion?: string | null;
      repo?: string;
      listed_from?: number;
      ignores_cancel?: boolean;
      jobs?: FakeJob[];
    } = {},
  ): FakeRun => {
    const { repo, ...rest } = fields;
    return {
      id,
      path: `.github/workflows/${file}`,
      status: fields.status ?? "in_progress",
      conclusion: null,
      ...ours,
      ...rest,
      head_repository: { full_name: repo ?? repository },
    };
  };

  const job = (
    name: string,
    conclusion: string | null,
    steps: (string | null)[],
    more: Partial<FakeJob> = {},
  ): FakeJob => ({
    name,
    conclusion,
    steps: steps.map((step, i) => ({
      name: `step ${i + 1}`,
      conclusion: step,
    })),
    ...more,
  });

  /** Runs a script with the fake `gh`, and returns the state after it. */
  const bash = (
    script: string,
    env: Record<string, string>,
    runs: FakeRun[],
    files: Record<string, string> = {},
    pulls: FakePull[][] = [],
    allowStderr = false,
  ): FakeState => {
    const stateFile = join(work, `state-${Math.random()}.json`);
    const start: FakeState = {
      runs,
      lists: 0,
      looks: {},
      calls: [],
      cancelled: [],
      forceCancelled: [],
      dispatched: [],
      files,
      pulls,
      pullReads: 0,
    };
    writeFileSync(stateFile, JSON.stringify(start));
    const result = Bun.spawnSync(["bash", "-c", script], {
      env: {
        ...env,
        PATH: `${bin}:${process.env.PATH}`,
        FAKE_GH_STATE: stateFile,
      },
    });
    if (!allowStderr) expect(result.stderr.toString()).toBe("");
    expect(result.exitCode).toBe(0);
    return {
      ...(JSON.parse(readFileSync(stateFile, "utf8")) as FakeState),
      out: result.stdout.toString(),
    };
  };

  return {
    run,
    job,
    bash,
    cleanup: () => rmSync(work, { recursive: true, force: true }),
  };
}

/** Fills a step's `${{ ... }}` env from the values given; a value not given is an error. */
export function stepEnv(
  step: Step | undefined,
  values: Record<string, string>,
) {
  return Object.fromEntries(
    Object.entries(step?.env ?? {}).map(([key, value]) => [
      key,
      value.replace(/\$\{\{\s*([^}]+?)\s*\}\}/g, (_, name: string) => {
        if (!(name in values)) throw new Error(`no value for ${name}`);
        return values[name];
      }),
    ]),
  );
}

/** The runner the failing job of `ownRun` is on. */
export const FAILING_RUNNER = "openbot-ubuntu-16core_3";

/** The failing job's own run: it, still in its last steps, and two jobs still at work. */
export function ownRun(
  fake: ReturnType<typeof fakeGitHub>,
  file: string,
  endsAtLook = 3,
): FakeRun {
  return fake.run(OWN, file, {
    jobs: [
      fake.job("test (3)", "failure", ["success", "failure", "success", null], {
        ends_at_look: endsAtLook,
        runner_name: FAILING_RUNNER,
      }),
      fake.job("test (4)", null, ["success", null], { ends_at_look: 1000 }),
      fake.job("journeys (chat)", null, ["success", null], {
        ends_at_look: 1000,
      }),
      fake.job("plan", "success", ["success"]),
    ],
  });
}

type Recorded = {
  jobs: (Omit<FakeJob, "steps"> & {
    status: string;
    started_at?: string;
    steps: {
      name?: string;
      conclusion: string | null;
      completed_at?: string;
    }[];
  })[];
};

/**
 * A run GitHub recorded (`GET .../runs/{id}/attempts/{n}/jobs`, trimmed), as it stood when its first
 * failing step had just failed, before any stop: that job still running its last steps (it ends at
 * the third look), every job the stop cancelled still at work, the jobs that had passed passed, and
 * no job that started after the failure (`verify` and the other always() jobs). Returns the run and
 * the failing job's name, runner and failed step.
 */
export function recordedRun(
  fake: ReturnType<typeof fakeGitHub>,
  file: string,
  recorded: Recorded,
) {
  const failedAt = (one: Recorded["jobs"][number]) =>
    one.steps.find((step) => step.conclusion === "failure")?.completed_at ?? "";
  const failing = recorded.jobs
    .filter((one) => failedAt(one) && !one.name.startsWith("verify"))
    .sort((a, b) => failedAt(a).localeCompare(failedAt(b)))[0];
  if (!failing) throw new Error("the recorded run has no failed step");
  const at = failedAt(failing);
  const jobs = recorded.jobs
    .filter((one) => !one.name.startsWith("verify"))
    .filter((one) => !one.started_at || one.started_at <= at)
    .map((one): FakeJob => {
      if (one === failing)
        return {
          ...one,
          conclusion: "failure",
          // Its steps after the failure (the stop's) not over yet.
          steps: one.steps.map((step) =>
            step.conclusion === "cancelled"
              ? { ...step, conclusion: null }
              : step,
          ),
          ends_at_look: 3,
        };
      if (one.conclusion === "cancelled")
        return {
          ...one,
          conclusion: null,
          steps: one.steps.map((step) =>
            step.conclusion === "cancelled"
              ? { ...step, conclusion: null }
              : step,
          ),
          ends_at_look: 1000,
        };
      return one;
    });
  return {
    run: fake.run(OWN, file, { jobs }),
    name: failing.name,
    runner: failing.runner_name ?? "",
    step:
      failing.steps.find((step) => step.conclusion === "failure")?.name ?? "",
  };
}
