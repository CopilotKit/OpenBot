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
 * - `run cancel ID` cancels the run as GitHub does: there is no call that cancels one job, so every
 *   job not yet completed is completed as cancelled, every completed one keeps its conclusion, and
 *   the run is completed as cancelled.
 *   A run with `ignores_cancel` answers the cancel and stays as it is, as a run waiting for a runner
 *   did on 10 Dec 2026; `api -X POST .../force-cancel` cancels it.
 * - `workflow run FILE -f k=v` records the dispatch.
 * - `api repos/R/contents/PATH` is "Get repository content" with the raw media type: the file the
 *   test gave (`files`), or a 404.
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
const jobsOf = (run) => (run.jobs ?? []).map((job) => {
  const over = job.ends_at_look === undefined || (state.looks[run.id] ?? 0) >= job.ends_at_look;
  return { ...job, status: over ? "completed" : "in_progress", conclusion: over ? job.conclusion : null };
});
const cancel = (run) => {
  run.jobs = jobsOf(run).map((job) => job.status === "completed" ? job : { ...job, conclusion: "cancelled", steps: job.steps.map((s) => ({ ...s, conclusion: s.conclusion ?? "cancelled" })) });
  for (const job of run.jobs) delete job.ends_at_look;
  run.status = "completed";
  run.conclusion = "cancelled";
};
if (args[0] === "run" && args[1] === "cancel") {
  const run = state.runs.find((r) => String(r.id) === args[2]);
  state.cancelled.push(args[2]);
  // A run waiting for a runner can accept a cancel (202) and never apply it.
  if (run && !run.ignores_cancel) cancel(run);
  save();
  process.exit(0);
}
const forced = /\\/actions\\/runs\\/(\\d+)\\/force-cancel$/.exec(args.find((a) => a.includes("/force-cancel")) ?? "");
if (args[0] === "api" && forced) {
  const run = state.runs.find((r) => String(r.id) === forced[1]);
  state.forceCancelled.push(forced[1]);
  if (run) cancel(run);
  save();
  process.exit(0);
}
if (args[0] === "workflow" && args[1] === "run") {
  const inputs = {};
  for (let i = 2; i < args.length; i++) if (args[i] === "-f") { const [k, ...v] = args[++i].split("="); inputs[k] = v.join("="); }
  state.dispatched.push({ workflow: args[2], inputs });
  save();
  process.exit(0);
}
if (args[0] !== "api") process.exit(2);
// GraphQL (https://docs.github.com/en/graphql/reference/objects#checksuite): a Blob's text by
// "<ref>:<path>", and nodes(ids:) as CheckSuites with their latest check runs that concluded
// FAILURE. A node GitHub cannot give answers null in data with an error beside it, as GitHub does:
// NOT_FOUND for an id it does not know, FORBIDDEN for a token without checks: read (the test's
// \`checksForbidden\`); \`gh\` then prints the answer and exits 1.
if (args[1] === "graphql") {
  const given = {};
  const ids = [];
  for (let i = 2; i < args.length; i++) {
    if (args[i] !== "-f" && args[i] !== "-F") continue;
    const [k, ...v] = args[++i].split("=");
    if (k === "ids[]") ids.push(v.join("=")); else given[k] = v.join("=");
  }
  const at = (given.expression ?? "").indexOf(":");
  const text = (state.files ?? {})[(given.expression ?? "").slice(at + 1)];
  const errors = [];
  const nodes = ids.map((id, i) => {
    const where = { path: ["nodes", i], locations: [{ line: 3, column: 17 }] };
    if (state.checksForbidden) {
      errors.push({ type: "FORBIDDEN", ...where, message: "Resource not accessible by integration" });
      return null;
    }
    const run = state.runs.find((r) => r.check_suite_node_id === id);
    if (!run) {
      errors.push({ type: "NOT_FOUND", ...where, message: "Could not resolve to a node with the global id of '" + id + "'" });
      return null;
    }
    const failed = jobsOf(run).filter((job) => job.status === "completed" && job.conclusion === "failure");
    return { id, checkRuns: { nodes: failed.slice(0, 10).map((job) => ({ name: job.name })) } };
  });
  save();
  const answer = { data: { repository: { object: text === undefined ? null : { text } }, nodes } };
  if (errors.length) answer.errors = errors;
  process.stdout.write(JSON.stringify(answer));
  if (errors.length) {
    process.stderr.write("gh: " + errors.map((e) => e.message).join("\\n") + "\\n");
    process.exit(1);
  }
  process.exit(0);
}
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
const one = /\\/actions\\/runs\\/(\\d+)(\\/jobs)?$/.exec(parsed.pathname);
if (one) {
  const run = state.runs.find((r) => String(r.id) === one[1]);
  if (!run) process.exit(1);
  if (one[2]) {
    state.looks[run.id] = (state.looks[run.id] ?? 0) + 1;
    body = { jobs: jobsOf(run) };
  } else body = run;
} else {
  state.lists += 1;
  body = { workflow_runs: state.runs.filter((run) =>
    (run.listed_from ?? 1) <= state.lists &&
    (!params.head_sha || run.head_sha === params.head_sha) &&
    (!params.branch || run.head_branch === params.branch) &&
    (!params.event || run.event === params.event)) };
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
export type FakeRun = {
  id: number;
  path: string;
  status: string;
  conclusion: string | null;
  head_sha: string;
  head_branch: string;
  event: string;
  head_repository: { full_name: string };
  /** The run's check suite, as "List workflow runs" gives it: GraphQL's node id for it. */
  check_suite_node_id: string;
  listed_from?: number;
  ignores_cancel?: boolean;
  jobs?: FakeJob[];
};
export type FakeState = {
  runs: FakeRun[];
  lists: number;
  looks: Record<string, number>;
  calls: string[];
  cancelled: string[];
  forceCancelled: string[];
  dispatched: { workflow: string; inputs: Record<string, string> }[];
  /** The repository's files the contents API serves, by path. */
  files?: Record<string, string>;
  /** The token has no `checks: read`: GraphQL refuses every check suite, as GitHub does. */
  checksForbidden?: boolean;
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
      check_suite_node_id: `CS_kwDOfake${id}`,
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
    more: Pick<FakeState, "checksForbidden"> = {},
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
      ...more,
    };
    writeFileSync(stateFile, JSON.stringify(start));
    const result = Bun.spawnSync(["bash", "-c", script], {
      env: {
        ...env,
        PATH: `${bin}:${process.env.PATH}`,
        FAKE_GH_STATE: stateFile,
      },
    });
    expect(result.stderr.toString()).toBe("");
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
