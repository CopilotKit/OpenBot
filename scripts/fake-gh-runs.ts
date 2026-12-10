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
 * - `workflow run FILE -f k=v` records the dispatch.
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
if (args[0] === "run" && args[1] === "cancel") {
  const run = state.runs.find((r) => String(r.id) === args[2]);
  state.cancelled.push(args[2]);
  if (run) {
    run.jobs = jobsOf(run).map((job) => job.status === "completed" ? job : { ...job, conclusion: "cancelled", steps: job.steps.map((s) => ({ conclusion: s.conclusion ?? "cancelled" })) });
    for (const job of run.jobs) delete job.ends_at_look;
    run.status = "completed";
    run.conclusion = "cancelled";
  }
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
let url = "";
let jq = ".";
const params = {};
for (let i = 1; i < args.length; i++) {
  const arg = args[i];
  if (arg === "-X") { i++; continue; }
  if (arg === "--paginate") continue;
  if (arg === "-f" || arg === "-F") { const [k, ...v] = args[++i].split("="); params[k] = v.join("="); continue; }
  if (arg === "--jq") { jq = args[++i]; continue; }
  url = arg;
}
const parsed = new URL("https://api.github.com/" + url);
parsed.searchParams.forEach((value, key) => { params[key] = value; });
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
  steps: { conclusion: string | null }[];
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
  listed_from?: number;
  jobs?: FakeJob[];
};
export type FakeState = {
  runs: FakeRun[];
  lists: number;
  looks: Record<string, number>;
  calls: string[];
  cancelled: string[];
  dispatched: { workflow: string; inputs: Record<string, string> }[];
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
    steps: steps.map((step) => ({ conclusion: step })),
    ...more,
  });

  /** Runs a script with the fake `gh`, and returns the state after it. */
  const bash = (
    script: string,
    env: Record<string, string>,
    runs: FakeRun[],
  ): FakeState => {
    const stateFile = join(work, `state-${Math.random()}.json`);
    const start: FakeState = {
      runs,
      lists: 0,
      looks: {},
      calls: [],
      cancelled: [],
      dispatched: [],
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
    return JSON.parse(readFileSync(stateFile, "utf8")) as FakeState;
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
      }),
      fake.job("test (4)", null, ["success", null], { ends_at_look: 1000 }),
      fake.job("journeys (chat)", null, ["success", null], {
        ends_at_look: 1000,
      }),
      fake.job("plan", "success", ["success"]),
    ],
  });
}
