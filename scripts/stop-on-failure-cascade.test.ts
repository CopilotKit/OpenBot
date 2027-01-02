/**
 * A pull request's checks stop at a real failure on the pull request's own head, everywhere and at
 * once, and at nothing else (.github/actions/stop-on-failure).
 *
 * What it guards against:
 *
 * - A failure that stopped only part of the head. A failure in End to end, API or Desktop connected
 *   cancelled only its own run, and Management plane (kind) and the path-filtered workflows had no
 *   stop at all, so CI's and the kind clusters' jobs ran to the end on a head that could not merge.
 * - A run that started after the failure. It was not there to be cancelled, so it ran to the end.
 * - A cancellation that set off more cancellations. A newer push cancelled the old head's test shards
 *   (that is right: the commit is superseded). `tests`, which adds the shards up and runs always(),
 *   then failed because the shards were cancelled, and its stop cancelled the pull request's other
 *   checks as if a test had failed.
 * - Runs looked up by head commit alone, so another pull request whose head is the same commit (a
 *   branch pushed twice, a fork) lost its runs too.
 *
 * This evaluates every job of every workflow a pull request starts with GitHub's own expression
 * evaluator (@actions/expressions), with the status functions as GitHub documents them.
 * scripts/stop-on-failure-runs.test.ts runs the scripts that cancel against a fake `gh`.
 */
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { data, Evaluator, Lexer, Parser } from "@actions/expressions";

// It reads a directory tree, which grows with the repository (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

const ROOT = join(import.meta.dir, "..");
const REPOSITORY = "CopilotKit/OpenBot";
const WORKFLOWS = ".github/workflows";
const STOP = "$/.github/actions/stop-on-failure";

type Step = {
  name?: string;
  if?: string;
  uses?: string;
  run?: string;
  with?: Record<string, string>;
  env?: Record<string, string>;
};
type Job = {
  if?: string;
  uses?: string;
  needs?: string | string[];
  steps?: Step[];
  permissions?: Record<string, string>;
};
type Workflow = { on: unknown; jobs: Record<string, Job> };

const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
const workflow = (file: string) =>
  Bun.YAML.parse(read(`${WORKFLOWS}/${file}`)) as Workflow;
const action = Bun.YAML.parse(
  read(".github/actions/stop-on-failure/action.yml"),
) as {
  inputs: Record<string, { default?: string }>;
  runs: { steps: (Step & { id?: string })[] };
};
const stopStep = action.runs.steps.find((step) => step.id === "stop") as Step;

/** Whether a pull request's push (opened, synchronize) starts this workflow. */
function onPush(file: string): boolean {
  const on = workflow(file).on;
  const events =
    typeof on === "string"
      ? { [on]: null }
      : Array.isArray(on)
        ? Object.fromEntries(on.map((name) => [name, null]))
        : (on as Record<string, { types?: string[] } | null>);
  if (!("pull_request" in events)) return false;
  const types = events.pull_request?.types;
  return !types || types.includes("synchronize");
}

/**
 * The workflows whose failure stops the head (the action's `required` list: every required check's
 * workflow but one marked `"stops": false`). Every other workflow is advisory.
 */
const REQUIRED_FILE = action.inputs.required?.default ?? "";
const CHECKS = (
  JSON.parse(read(REQUIRED_FILE)) as {
    checks: { context: string; workflow: string; stops?: boolean }[];
  }
).checks;
const STOPPING = new Set(
  CHECKS.filter((check) => check.stops !== false).map(
    (check) => check.workflow,
  ),
);

const isStop = (step?: Step) => step?.uses === STOP;
const isGate = (step?: Step) => isStop(step) && step?.with?.at === "start";
const carriesStop = (file: string) =>
  Object.values(workflow(file).jobs).some((job) =>
    (job.steps ?? []).some(isStop),
  );

/**
 * Every workflow a pull request's push starts, but an advisory one that carries no stop at all (the
 * model lock, the release note). A workflow whose failure stops the head is always held to it.
 */
const ALL_PUSHED = readdirSync(join(ROOT, WORKFLOWS))
  .filter((name) => /\.ya?ml$/.test(name))
  .filter(onPush)
  .sort();
const PUSHED = ALL_PUSHED.filter(
  (file) => carriesStop(file) || STOPPING.has(file),
);

describe("only a required workflow's failure stops a pull request's checks", () => {
  test("the action reads the repository's required checks, and each workflow that stops is one a pull request starts", () => {
    expect(REQUIRED_FILE).toBe(".github/required-checks.json");
    expect(stopStep.env?.OPT_OUT).toBeUndefined();
    expect(STOPPING.size).toBeGreaterThan(0);
    for (const file of STOPPING) expect(ALL_PUSHED).toContain(file);
  });

  test("a workflow that carries no stop never stops the head: the model lock, and the release note (which reads the description, not the code)", () => {
    const without = ALL_PUSHED.filter((file) => !carriesStop(file));
    expect(without).toEqual(
      expect.arrayContaining(["model-lock.yml", "release-note.yml"]),
    );
    for (const file of without)
      expect({ file, stops: STOPPING.has(file) }).toEqual({
        file,
        stops: false,
      });
  });
});

// ---------------------------------------------------------------------------------------------
// The status functions, as https://docs.github.com/en/actions/reference/workflows-and-actions/expressions
// documents them: success() when nothing before failed (and the run was not cancelled), always()
// always, cancelled() when the workflow was cancelled, failure() when a previous step failed or,
// in a chain of jobs, any ancestor job failed. An `if` with none of them is `success() && (...)`.
// ---------------------------------------------------------------------------------------------

type State = {
  /** Each job this one needs, and its result. */
  needs: Record<string, string>;
  /** Whether the workflow run was cancelled. */
  cancelled: boolean;
  /** Whether a step of this job before the one evaluated failed (for a job-level `if`, none ran). */
  stepFailed: boolean;
  /** The workflow's job ids, for a plan that runs them all. */
  jobIds: string[];
};

const STATUS = /\b(success|always|failure|cancelled)\(\)/;

function statusFunctions(state: State, level: "job" | "step") {
  const needFailed = Object.values(state.needs).includes("failure");
  const needsOk = Object.values(state.needs).every(
    (result) => result === "success",
  );
  // A cancelled job's status is cancelled, not failed, so its failure() steps do not run. `cancelled`
  // is tested both ways below: a job started by always() after the cancel is not itself cancelled.
  const failure =
    !state.cancelled && ((level === "step" && state.stepFailed) || needFailed);
  const values: Record<string, boolean> = {
    always: true,
    cancelled: state.cancelled,
    failure,
    success:
      !state.cancelled &&
      !failure &&
      (level === "step" ? !state.stepFailed : needsOk),
  };
  return new Map(
    Object.entries(values).map(([name, value]) => [
      name,
      {
        name,
        minArgs: 0,
        maxArgs: 0,
        call: () => new data.BooleanData(value),
      },
    ]),
  );
}

function condition(
  expression: string | undefined,
  state: State,
  level: "job" | "step",
): boolean {
  let body = (expression ?? "success()").trim();
  const whole = /^\$\{\{([\s\S]*)\}\}$/.exec(body);
  if (whole?.[1]) body = whole[1].trim();
  if (!STATUS.test(body)) body = `success() && (${body})`;
  const functions = statusFunctions(state, level);
  const read = outputs(body, state.jobIds);
  const tree = new Parser(
    new Lexer(body).lex().tokens,
    ["github", "needs", "inputs"],
    [...functions.values()],
  ).parse();
  const context = JSON.parse(
    JSON.stringify({
      github: {
        event_name: "pull_request",
        repository: REPOSITORY,
        ref: "refs/pull/1/merge",
        event: {
          action: "synchronize",
          pull_request: {
            number: 1,
            draft: false,
            labels: [],
            head: {
              sha: "head",
              ref: "a-branch",
              repo: { full_name: REPOSITORY },
            },
          },
        },
      },
      inputs: {},
      needs: Object.fromEntries(
        Object.entries(state.needs).map(([id, result]) => [
          id,
          { result, outputs: read[id] ?? {} },
        ]),
      ),
    }),
    data.reviver,
  ) as data.Dictionary;
  return truthy(new Evaluator(tree, context, functions).evaluate());
}

/** GitHub's truthiness: false, 0, '' and null are false. */
function truthy(value: data.ExpressionData): boolean {
  switch (value.kind) {
    case data.Kind.Boolean:
      return (value as data.BooleanData).value;
    case data.Kind.Null:
      return false;
    case data.Kind.Number:
      return (value as unknown as { value: number }).value !== 0;
    case data.Kind.String:
      return value.coerceString() !== "";
    default:
      return true;
  }
}

/**
 * Every output a job's `if` reads from a job it needs, as a plan that runs every job: a plan read
 * with fromJSON says yes to each job, an output compared with `== 'x'` is x, one compared with
 * `!= 'x'` is something else, and any other is 'true'. So each job is tested in the state where it
 * runs on a pull request.
 */
function outputs(expression: string, jobIds: string[]) {
  const plan = JSON.stringify({
    run: Object.fromEntries(jobIds.map((id) => [id, true])),
    // api.yml's previous release has a spec of its own to run.
    spec: true,
  });
  const found: Record<string, Record<string, string>> = {};
  for (const [whole, job, output] of expression.matchAll(
    /needs\.([\w-]+)\.outputs\.([\w-]+)/g,
  )) {
    const after = expression.slice(expression.indexOf(whole) + whole.length);
    const compared = /^\s*(==|!=)\s*'([^']*)'/.exec(after);
    const value = expression.includes(`fromJSON(${whole})`)
      ? plan
      : compared?.[1] === "=="
        ? compared[2]
        : compared?.[1] === "!="
          ? `not ${compared[2]}`
          : "true";
    found[job] = { ...found[job], [output]: value };
  }
  return found;
}

/** Whether a job's last step, and the action's own step after it, cancel anything in this state. */
function stops(job: Job, state: State): boolean {
  const step = job.steps?.at(-1);
  return (
    isStop(step) &&
    condition(step?.if, state, "step") &&
    condition(stopStep.if, state, "step")
  );
}

/** Whether GitHub starts the job at all in this state. */
const starts = (job: Job, state: State) => condition(job.if, state, "job");

const needsOf = (job: Job) => [job.needs ?? []].flat();

/** A pull request's push, every job it needs having passed. */
const passing = (job: Job, jobIds: string[]): State => ({
  needs: Object.fromEntries(needsOf(job).map((id) => [id, "success"])),
  cancelled: false,
  stepFailed: false,
  jobIds,
});

/** Every job a pull request's push starts in each workflow, but `verify`, which only reports. */
const working = PUSHED.flatMap((file) => {
  const jobs = workflow(file).jobs;
  const ids = Object.keys(jobs);
  return Object.entries(jobs)
    .filter(([id]) => id !== "verify")
    .filter(([, job]) => starts(job, passing(job, ids)))
    .map(([id, job]) => [`${file}: ${id}`, file, id, job, ids] as const);
});

const stopping = working.filter(([, , , job]) => isStop(job.steps?.at(-1)));

describe("every job a pull request starts stops the head's checks at its own failure", () => {
  test("the workflows and jobs are found", () => {
    for (const file of [
      "ci.yml",
      "desktop.yml",
      "desktop-upgrade.yml",
      "desktop-macos-signing.yml",
      "desktop-signing.yml",
    ])
      expect(PUSHED).toContain(file);
    expect(stopping.map(([name]) => name)).toContain("ci.yml: test-total");
    expect(stopping.length).toBeGreaterThan(20);
  });

  test("each ends with the stop and may cancel", () => {
    const missing = working
      .filter(([, , , job]) => !job.uses)
      .filter(
        ([, , , job]) =>
          !isStop(job.steps?.at(-1)) || job.permissions?.actions !== "write",
      )
      .map(([name]) => name);
    expect(missing).toEqual([]);
  });

  // A called workflow's job cannot ask for more than its callers grant, and the release calls some
  // of them granting no `actions: write`. So a job of the caller that needs the call stops the head
  // once the call failed.
  test("a called workflow is stopped by its caller when it fails", () => {
    const missing: string[] = [];
    for (const [name, file, id, job] of working) {
      if (!job.uses) continue;
      const called = Bun.YAML.parse(
        read(job.uses.slice(2).split("@")[0]),
      ) as Workflow;
      const own = Object.values(called.jobs).every((calledJob) =>
        isStop(calledJob.steps?.at(-1)),
      );
      const jobs = workflow(file).jobs;
      const ids = Object.keys(jobs);
      const stopper = Object.values(jobs).find((candidate) => {
        if (!needsOf(candidate).includes(id)) return false;
        const state: State = {
          ...passing(candidate, ids),
          needs: { ...passing(candidate, ids).needs, [id]: "failure" },
        };
        return (
          starts(candidate, state) &&
          stops(candidate, state) &&
          candidate.permissions?.actions === "write"
        );
      });
      if (!own && !stopper) missing.push(name);
    }
    expect(missing).toEqual([]);
  });

  test.each(stopping)(
    "%s: a failure of its own stops",
    (_, __, ___, job, ids) => {
      const state = { ...passing(job, ids), stepFailed: true };
      expect(stops(job, state)).toBe(true);
      // And a job whose steps all passed stops nothing.
      expect(stops(job, passing(job, ids))).toBe(false);
    },
  );
});

describe("a run that starts after the head failed elsewhere stops before its work", () => {
  test("each workflow of more than one job checks first", () => {
    const missing: string[] = [];
    for (const file of PUSHED) {
      const jobs = workflow(file).jobs;
      const ids = Object.keys(jobs);
      if (ids.length < 2) continue;
      // Each job that starts first, with nothing to wait on: cancelling the run in one stops the rest.
      // (A job whose needs do not run on a pull request starts first there too.)
      const runsHere = (job: Job) => starts(job, passing(job, ids));
      const first = Object.entries(jobs).filter(
        ([, job]) =>
          !job.uses &&
          runsHere(job) &&
          needsOf(job).every((need) => !jobs[need] || !runsHere(jobs[need])),
      );
      const gated = first.some(([, job]) => {
        const steps = job.steps ?? [];
        const at = steps.findIndex(isGate);
        // Right after the checkout the local action needs (and the runner image's tool check, which
        // scripts/runner-tools.test.ts puts first), before any of the job's work.
        return (
          at >= 0 &&
          steps.slice(0, at).every(
            (step) =>
              step.uses?.startsWith("actions/checkout@") ||
              // the clearing between a checkout and its second try (scripts/ci-downloads.test.ts)
              step.name === "Clear the first try's checkout" ||
              (step.run ?? "").startsWith("bash scripts/check-runner-tools.sh"),
          ) &&
          !steps[at].if &&
          job.permissions?.actions === "write"
        );
      });
      if (first.length > 0 && !gated) missing.push(file);
    }
    expect(missing).toEqual([]);
  });
});

// A workflow's concurrency group cancels its older run only when the new head starts it again. A
// path-filtered workflow that a new push does not touch never starts, so its older head's run went on
// (seen 10 Dec 2026). The start check cancels the pull request's runs of older heads in every
// workflow, so it must run in a workflow that every push starts.
describe("a push cancels the older head's runs of workflows it does not start", () => {
  test("a workflow with no path filter runs the start check in its first job", () => {
    const unfiltered = PUSHED.filter((file) => {
      const on = workflow(file).on as Record<
        string,
        Record<string, unknown> | null
      >;
      const pr =
        typeof on === "object" && !Array.isArray(on) ? on.pull_request : null;
      return !pr?.paths && !pr?.["paths-ignore"];
    });
    const gated = unfiltered.filter((file) => {
      const jobs = workflow(file).jobs;
      const ids = Object.keys(jobs);
      return Object.values(jobs).some(
        (job) =>
          needsOf(job).length === 0 &&
          starts(job, passing(job, ids)) &&
          (job.steps ?? []).some(isGate),
      );
    });
    expect(gated).toContain("ci.yml");
  });
});

describe("a cancellation, or a failure another job already stopped on, stops nothing more", () => {
  test.each(stopping)("%s", (_, __, ___, job, jobIds) => {
    const wrong: string[] = [];
    for (const need of needsOf(job))
      for (const result of ["cancelled", "failure"])
        for (const cancelled of [true, false]) {
          const state: State = {
            needs: Object.fromEntries(
              needsOf(job).map((id) => [id, id === need ? result : "success"]),
            ),
            cancelled,
            // The worst case: the job runs anyway and fails because of the job it needs.
            stepFailed: true,
            jobIds,
          };
          if (starts(job, state) && stops(job, state))
            wrong.push(`${need} ${result}, run cancelled: ${cancelled}`);
        }
    expect(wrong).toEqual([]);
  });

  test.each(stopping)(
    "%s: a run already cancelled stops nothing",
    (_, __, ___, job, jobIds) => {
      const state = {
        ...passing(job, jobIds),
        cancelled: true,
        stepFailed: true,
      };
      expect(stops(job, state)).toBe(false);
    },
  );
});

// The stop asks Stop a run to cancel its own run's other jobs: one request, and a run of Stop a run.
// A run with one job on a pull request (a repository's Guards on main's tip: 53 of the 103 stops of
// 12 Dec 2026's busy hour) has none, so its stop says so (`only-job`) and asks nothing; a run with
// more must ask. The workflows whose failure stops the head: an advisory one's stop asks nothing.
describe("a run with no other job asks nothing of Stop a run", () => {
  test.each(PUSHED.filter((file) => STOPPING.has(file)))("%s", (file) => {
    const jobs = workflow(file).jobs;
    const ids = Object.keys(jobs);
    const onPull = ids.filter((id) => {
      const job = jobs[id] as Job;
      return starts(job, passing(job, ids));
    });
    const wrong: string[] = [];
    for (const id of onPull)
      for (const step of jobs[id]?.steps ?? []) {
        if (!isStop(step) || isGate(step)) continue;
        const alone = step.with?.["only-job"] === "true";
        if (alone !== (onPull.length === 1))
          wrong.push(`${id}: only-job ${alone}, ${onPull.length} jobs`);
      }
    expect(wrong).toEqual([]);
  });
});

// What the action's script and Stop a run (stop-run.yml) cancel: scripts/stop-on-failure-runs.test.ts.
