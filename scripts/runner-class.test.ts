/**
 * Release and blocking runs get runner priority; drafts run the fast set.
 *
 * Every job on the 16-core pool (openbot-ubuntu-16core, openbot-windows-16core) shares it with
 * every pull request, draft and throwaway run of both repositories, and GitHub has no job priority:
 * a queued job takes the next free runner that matches its labels, whatever started it. A release
 * waited 15 minutes behind experiments (1.2.15, 10 December 2026). So each job has a class:
 *
 * - priority: a push (main, a tag), the merge queue, a run by hand on main or a release branch,
 *   the release's own call of a workflow (it sees its caller's context), and a pull request that
 *   is a release (`release`), blocks one (`release-blocker`), or targets a release branch. These run
 *   on the reserved runner named by the repository variable OPENBOT_PRIORITY_RUNNER
 *   (OPENBOT_PRIORITY_RUNNER_WINDOWS for Windows). Unset, they stay on the shared pool, as today.
 * - standard: a pull request from this repository, a schedule, a run by hand from a branch. Never
 *   the reserved runner.
 * - draft: a draft pull request runs only the fast set; the rest runs when it is marked ready
 *   (`ready_for_review`) and in the merge queue.
 *
 * Each workflow's `runs-on`, `if` and `strategy` are evaluated here with GitHub's own expression
 * evaluator (@actions/expressions) against the contexts each kind of run gets.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { data, Evaluator, Lexer, Parser } from "@actions/expressions";

const REPOSITORY = "CopilotKit/OpenBot";
const directory = join(import.meta.dir, "..", ".github/workflows");

/** The shared 16-core pool, and the platform of each label. */
const SHARED: Record<string, "linux" | "windows"> = {
  "openbot-ubuntu-16core": "linux",
  "openbot-windows-16core": "windows",
};
/** Stand-ins for the reserved runners' labels, as the repository variables would give them. */
const RESERVED = { linux: "reserved-linux", windows: "reserved-windows" };
const VARIABLES = {
  OPENBOT_PRIORITY_RUNNER: RESERVED.linux,
  OPENBOT_PRIORITY_RUNNER_WINDOWS: RESERVED.windows,
};
/** The jobs a draft still runs on the 16-core pool: the unit tests, the build, the lock checks. */
const DRAFT_FAST_SET: Record<string, string[]> = {
  "ci.yml": ["test", "build"],
  "model-lock.yml": ["changed", "check"],
};
/** Inputs a call can pass that reach a runner the defaults do not (the Linux installer). */
const CALL_INPUTS: Record<string, Record<string, unknown>> = {
  "desktop-build.yml": { platforms: '["macos","windows","linux"]' },
};
/**
 * Jobs that name their runner on purpose and so keep it on a priority run, each with the reason.
 * Every other job on the 16-core pool moves to the reserved runner.
 */
const NAMES_ITS_RUNNER: Record<string, string> = {
  "runner-image-smoke.yml:smoke":
    "it checks each runner image by its own label, the shared pool's included: moved to the reserved runner it would stop checking the shared one",
};
/** The most legs of one matrix a pull request may hold on the 16-core pool at once. */
const PULL_REQUEST_CAP = 16;

type Job = {
  name?: string;
  "runs-on"?: unknown;
  uses?: string;
  if?: string | boolean;
  needs?: string | string[];
  strategy?: {
    matrix?: Record<string, unknown> | string;
    "max-parallel"?: number | string;
  };
};
type Workflow = {
  on?: string | string[] | Record<string, Record<string, unknown> | null>;
  jobs?: Record<string, Job>;
};

const files = readdirSync(directory)
  .filter((file) => /\.ya?ml$/.test(file))
  .sort();
const workflows = new Map(
  files.map((file) => [
    file,
    Bun.YAML.parse(readFileSync(join(directory, file), "utf8")) as Workflow,
  ]),
);

function triggers(file: string): Record<string, Record<string, unknown>> {
  const on = workflows.get(file)?.on;
  if (typeof on === "string") return { [on]: {} };
  if (Array.isArray(on)) return Object.fromEntries(on.map((e) => [e, {}]));
  return Object.fromEntries(
    Object.entries(on ?? {}).map(([event, trigger]) => [event, trigger ?? {}]),
  );
}

function callInputs(file: string): Record<string, unknown> {
  const declared = (triggers(file).workflow_call?.inputs ?? {}) as Record<
    string,
    { default?: unknown }
  >;
  return {
    ...Object.fromEntries(
      Object.entries(declared).map(([name, input]) => [
        name,
        input.default ?? "",
      ]),
    ),
    ...CALL_INPUTS[file],
  };
}

/** A run, as the `github` context describes it. */
type Run = {
  label: string;
  event_name: string;
  ref: string;
  base_ref?: string;
  head_ref?: string;
  event?: Record<string, unknown>;
};

const pullRequest = (
  label: string,
  options: {
    draft?: boolean;
    labels?: string[];
    base?: string;
    from?: string;
  } = {},
): Run => ({
  label,
  event_name: "pull_request",
  ref: "refs/pull/101/merge",
  base_ref: options.base ?? "main",
  head_ref: "a-branch",
  event: {
    action: "synchronize",
    pull_request: {
      number: 101,
      draft: options.draft ?? false,
      labels: (options.labels ?? []).map((name) => ({ name })),
      head: {
        ref: "a-branch",
        repo: { full_name: options.from ?? REPOSITORY },
      },
      base: { ref: options.base ?? "main", repo: { full_name: REPOSITORY } },
    },
  },
});

const PRIORITY_RUNS: Run[] = [
  { label: "a push to main", event_name: "push", ref: "refs/heads/main" },
  { label: "a release tag", event_name: "push", ref: "refs/tags/v1.2.15" },
  {
    label: "the merge queue",
    event_name: "merge_group",
    ref: "refs/heads/gh-readonly-queue/main/pr-101-abc",
  },
  {
    label: "a run by hand on main (the release)",
    event_name: "workflow_dispatch",
    ref: "refs/heads/main",
  },
  pullRequest("a release pull request", { labels: ["release"] }),
  pullRequest("a pull request that blocks a release", {
    labels: ["release-blocker"],
  }),
  pullRequest("a pull request to a release branch", { base: "release/1.2" }),
];
const READY = pullRequest("a pull request");
const DRAFT = pullRequest("a draft pull request", { draft: true });
const STANDARD_RUNS: Run[] = [
  READY,
  DRAFT,
  pullRequest("a pull request labelled full-ci", { labels: ["full-ci"] }),
  pullRequest("a pull request from a fork", { from: "someone/OpenBot" }),
  {
    label: "the nightly schedule",
    event_name: "schedule",
    ref: "refs/heads/main",
  },
  {
    label: "a run by hand from a branch",
    event_name: "workflow_dispatch",
    ref: "refs/heads/an-experiment",
  },
];

/** The status functions, for a run where everything before the job passed. */
const STATUS = new Map(
  Object.entries({
    always: true,
    success: true,
    failure: false,
    cancelled: false,
  }).map(([name, value]) => [
    name,
    { name, minArgs: 0, maxArgs: 0, call: () => new data.BooleanData(value) },
  ]),
);

type Contexts = {
  run: Run;
  file: string;
  vars: Record<string, string>;
  matrix?: Record<string, unknown>;
  needs?: Record<string, unknown>;
};

function evaluateExpression(body: string, c: Contexts): data.ExpressionData {
  const tree = new Parser(
    new Lexer(body).lex().tokens,
    [
      "github",
      "inputs",
      "vars",
      "matrix",
      "needs",
      "strategy",
      "env",
      "secrets",
    ],
    [...STATUS.values()],
  ).parse();
  const { label: _, ...github } = c.run;
  const values = JSON.parse(
    JSON.stringify({
      github: { ...github, repository: REPOSITORY, event: c.run.event ?? {} },
      inputs: callInputs(c.file),
      vars: c.vars,
      matrix: c.matrix ?? {},
      needs: c.needs ?? {},
      strategy: {},
      env: {},
      secrets: {},
    }),
    data.reviver,
  ) as data.Dictionary;
  return new Evaluator(tree, values, STATUS).evaluate();
}

/** A workflow value, as GitHub gives it to the runner: one whole expression keeps its type. */
function evaluate(value: unknown, c: Contexts): unknown {
  if (typeof value !== "string") return value;
  const whole = /^\s*\$\{\{([\s\S]*)\}\}\s*$/.exec(value);
  if (whole?.[1] !== undefined && !whole[1].includes("}}")) {
    const result = evaluateExpression(whole[1], c);
    if (result.kind === data.Kind.Boolean)
      return (result as data.BooleanData).value;
    if (result.kind === data.Kind.Number)
      return (result as data.NumberData).value;
    if (result.kind === data.Kind.Array || result.kind === data.Kind.Dictionary)
      return JSON.parse(JSON.stringify(result));
    return result.coerceString();
  }
  return value.replace(/\$\{\{([\s\S]*?)\}\}/g, (_, body: string) =>
    evaluateExpression(body, c).coerceString(),
  );
}

/** A job's `if`, which GitHub reads as an expression with or without `${{ }}`. */
function condition(job: Job, c: Contexts): boolean {
  if (job.if === undefined) return true;
  if (typeof job.if === "boolean") return job.if;
  const body = /^\s*\$\{\{([\s\S]*)\}\}\s*$/.exec(job.if)?.[1] ?? job.if;
  return truthy(evaluateExpression(body, c));
}

/** GitHub's truthiness: false, 0, '' and null are false. */
function truthy(value: data.ExpressionData): boolean {
  switch (value.kind) {
    case data.Kind.Boolean:
      return (value as data.BooleanData).value;
    case data.Kind.Null:
      return false;
    case data.Kind.Number:
      return (value as data.NumberData).value !== 0;
    case data.Kind.String:
      return value.coerceString() !== "";
    default:
      return true;
  }
}

/**
 * Outputs of the jobs a job needs, as a run that has everything to do gives them: each plain
 * output 'true', each one read through fromJSON an object holding every path the `if` reads.
 */
function everythingToDo(job: Job): Record<string, unknown> {
  const text = String(job.if ?? "");
  const needs: Record<
    string,
    { result: string; outputs: Record<string, unknown> }
  > = {};
  const of = (name: string) => {
    needs[name] ??= { result: "success", outputs: {} };
    return needs[name];
  };
  for (const name of [job.needs ?? []].flat()) of(name);
  for (const [, name, output] of text.matchAll(
    /needs\.([\w-]+)\.outputs\.([\w-]+)/g,
  ))
    of(name).outputs[output] = "true";
  for (const [, name, output, path] of text.matchAll(
    /fromJSON\(needs\.([\w-]+)\.outputs\.([\w-]+)\)((?:\.[\w-]+|\['[\w-]+'\])+)/g,
  )) {
    const keys = [...path.matchAll(/\.([\w-]+)|\['([\w-]+)'\]/g)].map(
      (m) => m[1] ?? m[2],
    );
    const outputs = of(name).outputs;
    const parsed =
      typeof outputs[output] === "string" && outputs[output] !== "true"
        ? JSON.parse(outputs[output] as string)
        : {};
    let at = parsed;
    for (const key of keys.slice(0, -1)) at = at[key] ??= {};
    at[keys[keys.length - 1]] = true;
    outputs[output] = JSON.stringify(parsed);
  }
  return needs;
}

/** The legs of a job's matrix, and whether some come from a plan only a run knows. */
function legs(job: Job, c: Contexts) {
  const matrix = job.strategy?.matrix;
  if (matrix === undefined) return { legs: [{}], dynamic: false };
  let dynamic = false;
  const value = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(value);
    if (v && typeof v === "object")
      return Object.fromEntries(
        Object.entries(v).map(([k, inner]) => [k, value(inner)]),
      );
    try {
      return evaluate(v, c);
    } catch {
      dynamic = true;
      return undefined;
    }
  };
  const whole = typeof matrix === "string" ? value(matrix) : matrix;
  if (!whole || typeof whole !== "object") return { legs: [{}], dynamic: true };
  let combos: Record<string, unknown>[] = [{}];
  for (const [key, raw] of Object.entries(whole as Record<string, unknown>)) {
    if (key === "include" || key === "exclude") continue;
    const values = value(raw);
    if (!Array.isArray(values)) {
      dynamic = true;
      continue;
    }
    combos = combos.flatMap((combo) =>
      values.map((v) => ({ ...combo, [key]: v })),
    );
  }
  const include = value((whole as Record<string, unknown>).include);
  if (Array.isArray(include)) {
    const extra = include.map((entry) =>
      Object.fromEntries(
        Object.entries(entry as Record<string, unknown>).map(([k, v]) => [
          k,
          value(v),
        ]),
      ),
    );
    combos = Object.keys(combos[0]).length ? [...combos, ...extra] : extra;
  } else if ((whole as Record<string, unknown>).include !== undefined) {
    dynamic = true;
  }
  return { legs: combos.length ? combos : [{}], dynamic };
}

/** The runner each leg of a job asks for. */
function runners(
  file: string,
  job: Job,
  run: Run,
  vars: Record<string, string>,
  needs: Record<string, unknown> = {},
) {
  const c = { run, file, vars, needs };
  return legs(job, c).legs.map((matrix) => {
    const value = evaluate(job["runs-on"], { ...c, matrix });
    return Array.isArray(value) ? value.join(",") : String(value);
  });
}

const allJobs = files.flatMap((file) =>
  Object.entries(workflows.get(file)?.jobs ?? {}).map(
    ([id, job]) => [file, id, job] as const,
  ),
);
const runnerJobs = allJobs.filter(([, , job]) => job["runs-on"] !== undefined);

/** Jobs that reach the 16-core pool on some run, with the platform of each leg there. */
const poolJobs = runnerJobs.filter(([file, , job]) =>
  [...PRIORITY_RUNS, ...STANDARD_RUNS].some((run) =>
    runners(file, job, run, {}).some((runner) => runner in SHARED),
  ),
);

describe("the jobs on the 16-core pool are found", () => {
  test("in CI, Desktop and the images", () => {
    const found = poolJobs.map(([file, id]) => `${file}:${id}`);
    for (const expected of [
      "ci.yml:test",
      "ci.yml:app-browser",
      "ci.yml:startup",
      "desktop-build.yml:app",
      "images.yml:component-images",
    ])
      expect(found).toContain(expected);
  });
});

describe("release and blocking runs take the reserved runner", () => {
  test("a job that keeps the runner it names is still one on the pool", () => {
    const onPool = new Set(poolJobs.map(([file, id]) => `${file}:${id}`));
    expect(
      Object.keys(NAMES_ITS_RUNNER).filter((key) => !onPool.has(key)),
    ).toEqual([]);
  });

  test.each(
    poolJobs
      .filter(([file, id]) => !(`${file}:${id}` in NAMES_ITS_RUNNER))
      .map(([file, id, job]) => [`${file}: ${id}`, file, job] as const),
  )("%s", (_, file, job) => {
    for (const run of PRIORITY_RUNS) {
      const shared = runners(file, job, run, {});
      const reserved = runners(file, job, run, VARIABLES);
      const legsOnPool = shared.map((runner, i) => ({
        run: run.label,
        today: runner,
        reserved: runner in SHARED ? RESERVED[SHARED[runner]] : runner,
        after: reserved[i],
      }));
      expect(
        legsOnPool.map(({ run, today, after }) => ({ run, today, after })),
      ).toEqual(
        legsOnPool.map(({ run, today, reserved }) => ({
          run,
          today,
          after: reserved,
        })),
      );
    }
  });
});

/**
 * A pull request the release plan lists, or one labelled since its run's event, is release-critical
 * by its `changes` job's read when the run starts (scripts/release-critical.ts), not by its event:
 * every 16-core job that waits on that job follows it.
 */
describe("a pull request the release plan lists takes the reserved runner, with no label", () => {
  const decided = (priority: string) => ({
    changes: { result: "success", outputs: { priority } },
  });
  const following = poolJobs.filter(
    ([file, , job]) =>
      "pull_request" in triggers(file) &&
      [job.needs ?? []].flat().includes("changes"),
  );

  test("CI's and Desktop's 16-core jobs follow it", () => {
    const ids = following.map(([file, id]) => `${file}:${id}`);
    for (const id of [
      "ci.yml:test",
      "ci.yml:app-browser",
      "ci.yml:startup",
      "desktop.yml:live",
    ])
      expect(ids).toContain(id);
  });

  test.each(
    following.map(([file, id, job]) => [`${file}: ${id}`, file, job] as const),
  )("%s", (_, file, job) => {
    const listed = runners(file, job, READY, VARIABLES, decided("true"));
    const shared = runners(file, job, READY, {}, decided("true"));
    expect(listed).toEqual(
      shared.map((runner) =>
        runner in SHARED ? RESERVED[SHARED[runner]] : runner,
      ),
    );
    // Unlisted, the same pull request keeps the shared pool.
    for (const runner of runners(file, job, READY, VARIABLES, decided("false")))
      expect(runner).not.toMatch(/^reserved-/);
    // A fork's pull request keeps a standard runner whatever the plan says.
    for (const runner of runners(
      file,
      job,
      pullRequest("a fork", { from: "someone/OpenBot" }),
      VARIABLES,
      decided("true"),
    ))
      expect(runner).not.toMatch(/^reserved-|16core/);
  });
});

describe("pull requests, drafts, schedules and experiments never take the reserved runner", () => {
  test.each(
    runnerJobs.map(([file, id, job]) => [`${file}: ${id}`, file, job] as const),
  )("%s", (_, file, job) => {
    for (const run of STANDARD_RUNS) {
      for (const runner of runners(file, job, run, VARIABLES))
        expect({ run: run.label, runner }).toEqual({
          run: run.label,
          runner: expect.not.stringMatching(/^reserved-/),
        });
    }
  });
});

describe("until the reserved runners exist, every job runs where it runs today", () => {
  test.each(
    runnerJobs.map(([file, id, job]) => [`${file}: ${id}`, file, job] as const),
  )("%s", (_, file, job) => {
    for (const run of [...PRIORITY_RUNS, ...STANDARD_RUNS])
      for (const runner of runners(file, job, run, {}))
        expect({ run: run.label, runner }).toEqual({
          run: run.label,
          runner: expect.stringMatching(/^(?!reserved-)\S+/),
        });
  });
});

/** The workflows a job calls in this repository. */
const called = (uses: string | undefined) =>
  /^(?:\$|\.)\/\.github\/workflows\/([^@]+)$/.exec(uses ?? "")?.[1];

/** A job that holds the 16-core pool on a pull request: its own runner, or one of a workflow it calls. */
function onPoolForPullRequest(file: string, job: Job): boolean {
  const callee = called(job.uses);
  if (callee)
    return Object.values(workflows.get(callee)?.jobs ?? {}).some(
      (inner) =>
        inner["runs-on"] !== undefined &&
        runners(callee, inner, READY, VARIABLES).some((r) => r in SHARED),
    );
  return (
    job["runs-on"] !== undefined &&
    runners(file, job, READY, VARIABLES).some((r) => r in SHARED)
  );
}

const pullRequestJobs = allJobs.filter(
  ([file, id, job]) =>
    "pull_request" in triggers(file) &&
    !DRAFT_FAST_SET[file]?.includes(id) &&
    onPoolForPullRequest(file, job),
);

describe("a draft runs only the fast set on the 16-core pool", () => {
  test.each(
    pullRequestJobs.map(
      ([file, id, job]) => [`${file}: ${id}`, file, job] as const,
    ),
  )("%s", (_, file, job) => {
    const needs = everythingToDo(job);
    const ready = condition(job, { run: READY, file, vars: VARIABLES, needs });
    if (!ready) return; // never runs on a pull request
    expect(condition(job, { run: DRAFT, file, vars: VARIABLES, needs })).toBe(
      false,
    );
    // And the rest runs once the draft is marked ready.
    expect(triggers(file).pull_request?.types ?? []).toContain(
      "ready_for_review",
    );
  });
});

describe("a pull request's big matrix holds only part of the 16-core pool at once", () => {
  const matrices = poolJobs.filter(
    ([file]) => "pull_request" in triggers(file),
  );
  test.each(
    matrices.map(([file, id, job]) => [`${file}: ${id}`, file, job] as const),
  )("%s", (_, file, job) => {
    const c = { run: READY, file, vars: VARIABLES };
    const { legs: found, dynamic } = legs(job, c);
    if (!dynamic && found.length <= PULL_REQUEST_CAP) return;
    const cap = Number(evaluate(job.strategy?.["max-parallel"], c));
    expect(cap).toBeGreaterThan(0);
    expect(cap).toBeLessThanOrEqual(PULL_REQUEST_CAP);
  });
});

// Stop a run cancels a pull request's run once its failed job has ended. On the shared pool it
// queued 4 min 49 s behind the very jobs it was to cancel (10 Dec 2026). It is shared with other
// repositories, so it names no runner of its own: it runs where its `runner` input says, and every
// stop here passes this repository's reserved runner with its dispatch (the stop-on-failure action's
// `runner`). The start check dispatches nothing, so it passes none.
describe("Stop a run runs on the reserved runner every stop passes it", () => {
  const STOP = "$/.github/actions/stop-on-failure";
  type StopStep = { uses?: string; with?: Record<string, unknown> };
  const stops = files.flatMap((file) =>
    Object.entries(workflows.get(file)?.jobs ?? {}).flatMap(([id, job]) =>
      ((job as { steps?: StopStep[] }).steps ?? [])
        .filter((step) => step.uses === STOP && step.with?.at !== "start")
        .map((step) => [`${file}: ${id}`, file, step] as const),
    ),
  );

  test("the stops are found", () => {
    expect(stops.length).toBeGreaterThan(20);
  });

  test.each(stops)(
    "%s passes the reserved runner, and a standard one until it exists",
    (_, file, step) => {
      const c = { run: READY, file, vars: VARIABLES };
      expect(evaluate(step.with?.runner, c)).toBe(RESERVED.linux);
      expect(evaluate(step.with?.runner, { ...c, vars: {} })).toBe(
        "ubuntu-latest",
      );
    },
  );

  test("Stop a run's job runs where the runner it was given says, never the shared pool by default", () => {
    const job = workflows.get("stop-run.yml")?.jobs?.stop as Job;
    // Its runs-on as GitHub's evaluator reads it, for the runner it was given or none.
    const given = (runner: string | undefined) => {
      const inputs = runner === undefined ? {} : { runner };
      const tree = new Parser(
        new Lexer(
          String(job["runs-on"]).replace(/^\s*\$\{\{|\}\}\s*$/g, ""),
        ).lex().tokens,
        ["inputs"],
        [],
      ).parse();
      return new Evaluator(
        tree,
        JSON.parse(JSON.stringify({ inputs }), data.reviver) as data.Dictionary,
        new Map(),
      )
        .evaluate()
        .coerceString();
    };
    expect(given(RESERVED.linux)).toBe(RESERVED.linux);
    expect(given(undefined)).toBe("ubuntu-latest");
    expect(given(undefined) in SHARED).toBe(false);
    // Its input, on both ways in, defaults to a standard runner.
    const on = triggers("stop-run.yml") as Record<
      string,
      { inputs?: Record<string, { default?: string }> }
    >;
    expect(on.workflow_dispatch?.inputs?.runner?.default).toBe("ubuntu-latest");
    expect(on.workflow_call?.inputs?.runner?.default).toBe("ubuntu-latest");
  });
});
