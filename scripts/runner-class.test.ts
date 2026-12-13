/**
 * Every job runs on Depot or GitHub's own runners, as small as it can; drafts run the fast set.
 *
 * Every job names its Depot runner by its label. A repository variable once sent releases, main and
 * release-blocking pull requests to a self-hosted "priority" pool instead; on 11 December 2026 that
 * pool jammed and work queued on it while Depot had room. So no job reads a variable for its runner,
 * and none names a self-hosted pool:
 *
 * - every run's runner, with the variables set as they once were, is a Depot or GitHub-hosted label;
 * - no workflow or action names OPENBOT_PRIORITY_RUNNER or a self-hosted `openbot-*` pool.
 * - size: Depot bills cores times minutes. CI was sized for speed alone and nobody priced the cores:
 *   in December 2026 the browser shards, the test shards, a one-test memory soak and the model lock's
 *   harness checks all took 16 cores, a few-second API call among them. A job on more than 4 cores
 *   is listed in .github/runner-sizes.json with the most it may take and what was measured.
 * - draft: a draft pull request runs only the fast set on the larger runners; the rest runs when it
 *   is marked ready (`ready_for_review`).
 *
 * Each workflow's `runs-on`, `if` and `strategy` are evaluated here with GitHub's own expression
 * evaluator (@actions/expressions) against the contexts each kind of run gets.
 */
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { data, Evaluator, Lexer, Parser } from "@actions/expressions";

// It reads a directory tree, which grows with the repository (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

const REPOSITORY = "CopilotKit/OpenBot";
const directory = join(import.meta.dir, "..", ".github/workflows");

/**
 * The cores a runner label gives, as Depot lists them (https://depot.dev/docs/github-actions/runner-types,
 * read 12 December 2026): `depot-ubuntu-24.04` and `depot-windows-2025` are 2, a `-N` suffix is N,
 * and the macOS runners have one size each. GitHub's standard runners count 0: free on this public
 * repository, and the fork fallback.
 */
const MACOS_CORES: Record<string, number> = { "depot-macos-15": 7 };
function cores(label: string): number {
  const sized = /^depot-(?:ubuntu|windows)-[\d.]+(?:-arm)?(?:-(\d+))?$/.exec(
    label,
  );
  if (sized) return Number(sized[1] ?? 2);
  if (label.startsWith("depot-macos-")) return MACOS_CORES[label] ?? 8;
  return 0;
}
/** A runner on more than 4 cores: listed with its reason in .github/runner-sizes.json. */
const LARGE = 4;
const large = (runner: string) => cores(runner) > LARGE;
/**
 * The variables that once sent a release to a self-hosted pool, set again as someone might: no job
 * may read them (the self-hosted labels they held are what they would say).
 */
const VARIABLES = {
  OPENBOT_PRIORITY_RUNNER: "openbot-ubuntu-16core-priority",
  OPENBOT_PRIORITY_RUNNER_WINDOWS: "openbot-windows-16core-priority",
};
/**
 * The jobs a draft still runs on a larger runner: the unit tests (the shards, or only the tests the
 * change reaches).
 */
const DRAFT_FAST_SET: Record<string, string[]> = {
  "ci.yml": ["test", "changed-tests"],
};
/** Inputs a call can pass that reach a runner the defaults do not (the Linux installer). */
const CALL_INPUTS: Record<string, Record<string, unknown>> = {
  "desktop-build.yml": { platforms: '["macos","windows","linux"]' },
};
/** The most legs of one matrix a pull request may hold on the larger runners at once. */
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
  env?: Record<string, unknown>;
  steps?: { run?: string }[];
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
 * output 'true', each one read through fromJSON an object holding every path the `if` reads. A
 * `draft` output is the run's own (scripts/ci-changes.ts, liveDraft): 'true' on a draft only.
 */
function everythingToDo(job: Job, run: Run = READY): Record<string, unknown> {
  const needs = allOutputsTrue(job);
  const pull = (run.event?.pull_request ?? {}) as { draft?: boolean };
  for (const need of Object.values(needs) as {
    outputs: Record<string, unknown>;
  }[])
    if ("draft" in need.outputs)
      need.outputs.draft = String(
        run.event_name === "pull_request" && pull.draft === true,
      );
  return needs;
}

function allOutputsTrue(job: Job): Record<string, unknown> {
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
) {
  const c = { run, file, vars };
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

/** Jobs that reach a larger runner on some run. */
const poolJobs = runnerJobs.filter(([file, , job]) =>
  [...PRIORITY_RUNS, ...STANDARD_RUNS].some((run) =>
    runners(file, job, run, {}).some(large),
  ),
);

describe("the jobs on the larger runners are found", () => {
  test("in CI, Desktop and the images", () => {
    const found = poolJobs.map(([file, id]) => `${file}:${id}`);
    for (const expected of [
      "ci.yml:test",
      "ci.yml:app-browser",
      "desktop-build.yml:app",
      "images.yml:component-images",
    ])
      expect(found).toContain(expected);
  });

  test("Depot's labels count the cores Depot gives them", () => {
    expect(cores("depot-ubuntu-24.04")).toBe(2);
    expect(cores("depot-ubuntu-24.04-4")).toBe(4);
    expect(cores("depot-ubuntu-24.04-8")).toBe(8);
    expect(cores("depot-ubuntu-24.04-arm-16")).toBe(16);
    expect(cores("depot-windows-2025")).toBe(2);
    expect(cores("depot-windows-2025-16")).toBe(16);
    expect(cores("depot-macos-26")).toBe(8);
    expect(cores("depot-macos-15")).toBe(7);
    expect(cores("ubuntu-latest")).toBe(0);
  });
});

/**
 * CI was sized for speed alone and nobody priced the cores (December 2026: about $28K of Depot in
 * two days). Every job on more than 4 cores, on any kind of run, is listed in
 * .github/runner-sizes.json with the most cores it may take and why, measured; a job moved to a
 * smaller runner still passes, a job moved to a bigger one must say why first.
 */
type Sizes = {
  jobs: Record<string, { cores: number; why: string; runs: number[] }>;
};
const SIZES = JSON.parse(
  readFileSync(
    join(import.meta.dir, "..", ".github/runner-sizes.json"),
    "utf8",
  ),
) as Sizes;

describe("a job on more than 4 cores is listed with what was measured", () => {
  test.each(
    poolJobs.map(([file, id, job]) => [`${file}:${id}`, file, job] as const),
  )("%s", (key, file, job) => {
    const most = Math.max(
      ...[...PRIORITY_RUNS, ...STANDARD_RUNS].flatMap((run) =>
        runners(file, job, run, {}).map(cores),
      ),
    );
    const entry = SIZES.jobs[key];
    expect({ job: key, listed: entry !== undefined }).toEqual({
      job: key,
      listed: true,
    });
    expect(entry.cores).toBeGreaterThanOrEqual(most);
    expect(entry.why.length).toBeGreaterThan(20);
    expect(Array.isArray(entry.runs)).toBe(true);
  });

  test("the guard sees a job that takes more cores than its entry allows", () => {
    // ci.yml's shards at Depot's 16 cores, where the list allows 8.
    const job = {
      "runs-on": `\${{ github.event_name == 'pull_request' && 'ubuntu-latest' || 'depot-ubuntu-24.04-16' }}`,
    };
    const most = Math.max(
      ...PRIORITY_RUNS.flatMap((run) =>
        runners("ci.yml", job, run, {}).map(cores),
      ),
    );
    expect(most).toBe(16);
    expect(most).toBeGreaterThan(SIZES.jobs["ci.yml:test"].cores);
  });
});

/**
 * A test list's files at once follow the cores of the runner it lands on. The WebKit list was tuned
 * on 16 cores as eight files (two on a fork's 4), written as a fixed eight; moved to 8 cores it ran a
 * browser page per core and timed a template-library test out twice in a row (December 2026). So a
 * `bun test --parallel=` count is worked out from `nproc` where it runs, as browserParallel
 * (scripts/ci-run-tests.ts), and a process's tests at once, fixed in the job, stay at four: what one
 * file of the larger runners' lists runs.
 */
const MOST_AT_ONCE = 4;
function fixedCounts(run: string, env: Record<string, unknown> = {}) {
  const problems: string[] = [];
  if (/--parallel=["']?\d/.test(run)) problems.push("a fixed --parallel count");
  const workers = /--parallel="?\$\{?(\w+)/.exec(run)?.[1];
  if (workers && !run.includes(`${workers}=$(( $(nproc) / 2 ))`))
    problems.push(`--parallel's ${workers} is not worked out from nproc`);
  const fixed = /--max-concurrency=["']?(\d+)/.exec(run)?.[1];
  if (fixed && Number(fixed) > MOST_AT_ONCE)
    problems.push(`--max-concurrency=${fixed}`);
  const name = /--max-concurrency="?\$\{?(\w+)/.exec(run)?.[1];
  if (name && !run.includes(`${name}=$(( $(nproc)`)) {
    const value = String(env[name] ?? "");
    const numbers = /^\d+$/.test(value)
      ? [Number(value)]
      : [...value.matchAll(/'(\d+)'/g)].map((match) => Number(match[1]));
    if (!numbers.length)
      problems.push(`${name} is neither a number nor nproc's`);
    else if (Math.max(...numbers) > MOST_AT_ONCE)
      problems.push(`${name} allows ${Math.max(...numbers)} at once`);
  }
  return problems;
}

describe("a test list's files at once follow its runner's cores", () => {
  const lists = allJobs.flatMap(([file, id, job]) =>
    (job.steps ?? []).flatMap((step) =>
      step.run && /\bbun test --parallel\b/.test(step.run)
        ? [[`${file}:${id}`, step.run, job.env] as const]
        : [],
    ),
  );

  test("the lists are found", () => {
    const found: string[] = lists.map(([key]) => key);
    for (const expected of [
      "ci.yml:app-browser",
      "ci.yml:app-browser-webkit",
      "ci.yml:app-browser-desktop",
    ])
      expect(found).toContain(expected);
  });

  test.each(lists)("%s", (_, run, env) => {
    expect(fixedCounts(run, env)).toEqual([]);
  });

  test("the guard sees the fixed counts that oversubscribed a smaller runner", () => {
    expect(
      fixedCounts('bun test --parallel="$TEST_WORKERS" --max-concurrency=4', {
        TEST_WORKERS: `\${{ github.event_name == 'pull_request' && '2' || '8' }}`,
      }),
    ).toEqual(["--parallel's TEST_WORKERS is not worked out from nproc"]);
    expect(
      fixedCounts('bun test --parallel --max-concurrency="$TEST_CONCURRENCY"', {
        TEST_CONCURRENCY: `\${{ github.event_name == 'pull_request' && '2' || '8' }}`,
      }),
    ).toEqual(["TEST_CONCURRENCY allows 8 at once"]);
    expect(fixedCounts("bun test --parallel=8 a.test.ts")).toEqual([
      "a fixed --parallel count",
    ]);
  });
});

/**
 * Depot's runners and GitHub's own, never a self-hosted pool. On 11 December 2026 work queued on the
 * self-hosted priority pool the repository variable OPENBOT_PRIORITY_RUNNER named, while Depot had
 * room.
 */
const HOSTED =
  /^(depot-(ubuntu|windows|macos)-[\w.-]+|(ubuntu|windows|macos)-[\w.-]+)$/;

/** Every string inside a value, however deep. */
const strings = (value: unknown): string[] =>
  typeof value === "string"
    ? [value]
    : Array.isArray(value)
      ? value.flatMap(strings)
      : value && typeof value === "object"
        ? Object.values(value).flatMap(strings)
        : [];

describe("every job runs on Depot or GitHub's own runners, whatever a repository variable says", () => {
  test.each(
    runnerJobs.map(([file, id, job]) => [`${file}: ${id}`, file, job] as const),
  )("%s", (_, file, job) => {
    for (const run of [...PRIORITY_RUNS, ...STANDARD_RUNS])
      for (const vars of [{}, VARIABLES])
        for (const runner of runners(file, job, run, vars))
          expect({ run: run.label, runner }).toEqual({
            run: run.label,
            runner: expect.stringMatching(HOSTED),
          });
  });

  test("no runs-on, matrix value or stop's runner reads a repository variable", () => {
    const offenders: string[] = [];
    for (const [file, id, job] of allJobs) {
      const steps = (job as { steps?: { with?: { runner?: unknown } }[] })
        .steps;
      for (const [where, value] of [
        ["runs-on", job["runs-on"]],
        ["strategy.matrix", job.strategy?.matrix],
        ["a step's runner", (steps ?? []).map((step) => step.with?.runner)],
      ] as const)
        for (const text of strings(value))
          if (/\bvars\./.test(text)) offenders.push(`${file}: ${id} ${where}`);
    }
    expect(offenders).toEqual([]);
  });

  test("no workflow or action names a self-hosted pool or the variable that picked one", () => {
    const offenders: string[] = [];
    const roots = [directory, join(import.meta.dir, "..", ".github/actions")];
    for (const root of roots)
      for (const file of readdirSync(root, { recursive: true }).map(String)) {
        if (!/\.ya?ml$/.test(file)) continue;
        const text = readFileSync(join(root, file), "utf8");
        for (const pattern of [
          /OPENBOT_PRIORITY_RUNNER/,
          /\bopenbot-(ubuntu|windows|macos)-\d+core[\w-]*/,
          /runs-on:[^\n]*\bself-hosted\b/,
          /runs-on:[^\n]*\bvars\./,
        ])
          if (pattern.test(text)) offenders.push(`${file}: ${pattern}`);
      }
    expect(offenders).toEqual([]);
  });
});

/**
 * Every Arm leg builds on Depot's 16 Arm cores, as its amd64 twin builds on 16, so neither half of
 * an image is the slow one a release waits on.
 */
const ARM = "depot-ubuntu-24.04-arm-16";

describe("every Arm leg runs on 16 Arm cores", () => {
  test("each job's Arm runner, on every kind of run, is the 16-core one", () => {
    const offenders = new Set<string>();
    for (const [file, id, job] of runnerJobs)
      for (const run of [...PRIORITY_RUNS, ...STANDARD_RUNS])
        for (const runner of runners(file, job, run, {}))
          if (/(^|-)arm(-|$)/.test(runner) && runner !== ARM)
            offenders.add(`${file}: ${id} ${runner}`);
    expect([...offenders]).toEqual([]);
  });

  test("the image builds have Arm legs, so the check above reads them", () => {
    const arm = runnerJobs
      .filter(([file, , job]) =>
        runners(file, job, PRIORITY_RUNS[0], {}).includes(ARM),
      )
      .map(([file, id]) => `${file}:${id}`);
    expect(arm).toContain("images.yml:component-images");
  });
});

/** The workflows a job calls in this repository. */
const called = (uses: string | undefined) =>
  /^(?:\$|\.)\/\.github\/workflows\/([^@]+)$/.exec(uses ?? "")?.[1];

/** A job that holds a larger runner on a pull request: its own runner, or one of a workflow it calls. */
function onPoolForPullRequest(file: string, job: Job): boolean {
  const callee = called(job.uses);
  if (callee)
    return Object.values(workflows.get(callee)?.jobs ?? {}).some(
      (inner) =>
        inner["runs-on"] !== undefined &&
        runners(callee, inner, READY, VARIABLES).some(large),
    );
  return (
    job["runs-on"] !== undefined &&
    runners(file, job, READY, VARIABLES).some(large)
  );
}

const pullRequestJobs = allJobs.filter(
  ([file, id, job]) =>
    "pull_request" in triggers(file) &&
    !DRAFT_FAST_SET[file]?.includes(id) &&
    onPoolForPullRequest(file, job),
);

describe("a draft runs only the fast set on the larger runners", () => {
  test.each(
    pullRequestJobs.map(
      ([file, id, job]) => [`${file}: ${id}`, file, job] as const,
    ),
  )("%s", (_, file, job) => {
    const ready = condition(job, {
      run: READY,
      file,
      vars: VARIABLES,
      needs: everythingToDo(job, READY),
    });
    if (!ready) return; // never runs on a pull request
    expect(
      condition(job, {
        run: DRAFT,
        file,
        vars: VARIABLES,
        needs: everythingToDo(job, DRAFT),
      }),
    ).toBe(false);
    // And the rest runs once the draft is marked ready.
    expect(triggers(file).pull_request?.types ?? []).toContain(
      "ready_for_review",
    );
  });
});

describe("a pull request's big matrix holds only part of the larger runners at once", () => {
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

// Stop a run cancels a pull request's run once its failed job has ended. On GitHub's shared 16-core pool
// it queued 4 min 49 s behind the very jobs it was to cancel (10 Dec 2026). It is shared with other
// repositories, so it names no runner of its own: it runs where its `runner` input says, and every
// stop here passes Depot's small runner with its dispatch (the stop-on-failure action's `runner`),
// never a larger runner. The start check dispatches nothing, so it passes none.
describe("Stop a run runs on the small runner every stop passes it", () => {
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

  test.each(stops)("%s passes Depot's small runner", (_, file, step) => {
    const c = { run: READY, file, vars: VARIABLES };
    expect(evaluate(step.with?.runner, c)).toBe("depot-ubuntu-24.04-4");
    expect(evaluate(step.with?.runner, { ...c, vars: {} })).toBe(
      "depot-ubuntu-24.04-4",
    );
  });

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
    expect(given("depot-ubuntu-24.04-4")).toBe("depot-ubuntu-24.04-4");
    expect(given(undefined)).toBe("ubuntu-latest");
    expect(large(given(undefined))).toBe(false);
    // Its input, on both ways in, defaults to a standard runner.
    const on = triggers("stop-run.yml") as Record<
      string,
      { inputs?: Record<string, { default?: string }> }
    >;
    expect(on.workflow_dispatch?.inputs?.runner?.default).toBe("ubuntu-latest");
    expect(on.workflow_call?.inputs?.runner?.default).toBe("ubuntu-latest");
  });
});
