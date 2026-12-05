/**
 * CI's written budget, .github/ci-budgets.json, and the rules that hold CI to it, so CI cannot grow
 * slow again without a red check and an issue saying so.
 *
 * The file's `limits` are the repository's budget:
 * - `pull request jobs`: the most jobs one push to a pull request can start, every workflow counted.
 * - `time limit`: the most `timeout-minutes` any of those jobs may have, so none can run longer.
 * - `slowest job`: the most any one job's budget may be.
 * - `run`: the most any workflow's whole-run budget may be.
 * - `matrix legs`: for a matrix known only once the run starts (`fromJSON(...)`), the most legs it
 *   may start on a pull request, by `<workflow file>/<job id>`.
 * Each workflow's entry holds its whole-run budget and each job's (scripts/ci-watch.ts). A workflow
 * that cannot meet the repository's limits yet names its own in `limits`, with `why`.
 *
 * Two checks hold CI to it:
 * - On every pull request, from the workflow files alone (scripts/ci-budget.test.ts): the jobs a
 *   push can start, counted as GitHub would start them on a pull request from this repository, and
 *   each one's time limit.
 * - After each run on main or in the merge queue (scripts/ci-watch.ts): each job's median time over
 *   its recent runs on main and in the merge queue, where timings are steady, against its budget.
 *   One slow run moves a median of five by nothing. And after each run on a pull request, the jobs
 *   it started against the count above, which a matrix known only at run time could outgrow.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { data, type Expr, Lexer, Parser } from "@actions/expressions";

export type Limits = {
  "pull request jobs": number;
  "time limit": number;
  "slowest job": number;
  run: number;
  "matrix legs": Record<string, number>;
};

/** A workflow's own limits, where it cannot meet the repository's yet, and why. */
export type Override = {
  "time limit"?: number;
  "slowest job"?: number;
  run?: number;
  why: string;
};

export type WorkflowBudget = {
  run: number;
  jobs: Record<string, number>;
  limits?: Override;
};

/** The workflows CI watch holds to a budget, by name. */
export type Budgets = Record<string, WorkflowBudget>;

export type BudgetFile = {
  limits: Limits;
  /** Every workflow entry: the watched ones with budgets, and any that only name their own limits. */
  workflows: Record<string, Partial<WorkflowBudget>>;
};

export function readBudgets(root: string): BudgetFile {
  return parseBudgets(
    readFileSync(join(root, ".github/ci-budgets.json"), "utf8"),
  );
}

export function parseBudgets(text: string): BudgetFile {
  const { limits, ...workflows } = JSON.parse(text) as Record<string, unknown>;
  return {
    limits: limits as Limits,
    workflows: workflows as Record<string, Partial<WorkflowBudget>>,
  };
}

/** The workflows with a budget for each job: the ones CI watch holds to it. */
export function watchedBudgets(file: BudgetFile): Budgets {
  return Object.fromEntries(
    Object.entries(file.workflows).filter(
      (entry): entry is [string, WorkflowBudget] =>
        entry[1].jobs !== undefined && entry[1].run !== undefined,
    ),
  );
}

/** A limit for one workflow: its own where it names one, else the repository's. */
export function limitFor(
  file: BudgetFile,
  workflow: string,
  key: "time limit" | "slowest job" | "run",
): number {
  return file.workflows[workflow]?.limits?.[key] ?? file.limits[key];
}

// ---------------------------------------------------------------------------------------------
// Job names and their budgets.

/** How a GitHub Actions expression opens, written so the linter does not read it as a template. */
export const EXPRESSION = ["$", "{{"].join("");

/** A job's name with its shard numbers taken out, so every shard shares one budget and one issue. */
export function jobKey(name: string): string {
  return name.replace(/shard \d+ of \d+/, "shard N of N");
}

/**
 * The budget a job of a matrix shares with every other leg, when the legs are known only once the
 * run starts: its name up to the bracket, then `(*)`, or `*` for a name that is all matrix.
 */
export function wildcard(name: string): string {
  if (name.startsWith(EXPRESSION)) return "*";
  const bracket = name.indexOf(" (");
  return bracket > 0 ? `${name.slice(0, bracket)} (*)` : "*";
}

/** A job's budget: under its own name (shards as `shard N of N`), else under its wildcard. */
export function budgetFor(
  jobs: Record<string, number>,
  name: string,
): number | undefined {
  return jobs[jobKey(name)] ?? jobs[wildcard(name)] ?? jobs["*"];
}

// ---------------------------------------------------------------------------------------------
// GitHub's expressions, as they come out on a pull request.

/** A value the workflow file alone cannot tell: a job's outputs, a variable, a label. */
const UNKNOWN = Symbol("unknown");
/** A value known to be truthy, whatever it is. */
const TRUTHY = Symbol("truthy");
type Value = unknown;

/** Objects whose every property is known: a property they lack is null, not unknown. */
const complete = new WeakSet<object>();
const whole = <T extends object>(value: T): T => {
  complete.add(value);
  return value;
};

/** Whether a value is truthy as GitHub reads it, or undefined when that cannot be known. */
export function truth(value: Value): boolean | undefined {
  if (value === UNKNOWN) return undefined;
  if (value === TRUTHY) return true;
  if (value === null || value === undefined || value === false) return false;
  if (typeof value === "number") return value !== 0 && !Number.isNaN(value);
  if (typeof value === "string") return value !== "";
  return true;
}

function equal(a: Value, b: Value): Value {
  if (a === UNKNOWN || b === UNKNOWN || a === TRUTHY || b === TRUTHY)
    return UNKNOWN;
  if (typeof a === "string" && typeof b === "string")
    return a.toLowerCase() === b.toLowerCase();
  if (typeof a === typeof b || a === null || b === null) {
    if (a === null || b === null) return a === b;
    return a === b;
  }
  const number = (v: Value) =>
    v === null ? 0 : typeof v === "boolean" ? Number(v) : Number(v);
  return number(a) === number(b);
}

const STATUS_FUNCTIONS = ["always", "success", "failure", "cancelled"].map(
  (name) => ({ name, minArgs: 0, maxArgs: 0 }),
);
const CONTEXTS = [
  "github",
  "inputs",
  "vars",
  "needs",
  "matrix",
  "strategy",
  "secrets",
  "env",
  "runner",
  "steps",
  "job",
  "jobs",
];

function parse(expression: string): Expr {
  const body = expression.trim().replace(/^\$\{\{([\s\S]*)\}\}$/, "$1");
  return new Parser(
    new Lexer(body).lex().tokens,
    CONTEXTS,
    STATUS_FUNCTIONS,
  ).parse();
}

function literal(value: data.ExpressionData): Value {
  switch (value.kind) {
    case data.Kind.String:
      return value.coerceString();
    case data.Kind.Number:
      return value.number();
    case data.Kind.Boolean:
      return (value as data.BooleanData).value;
    case data.Kind.Null:
      return null;
    default:
      return UNKNOWN;
  }
}

/**
 * Evaluates an expression as far as the context allows: a property the context does not hold is
 * unknown, and so is anything that depends on it, unless the rest decides it (`false && x` is false
 * whatever `x` is). Status functions read as on a run where everything so far passed.
 */
export function evaluate(
  expression: string,
  context: Record<string, Value>,
): Value {
  const visit = (node: Expr): Value => node.accept(visitor);
  // biome-ignore lint/suspicious/noExplicitAny: the visitor's node types are not all exported.
  const visitor: any = {
    visitLiteral: (node: { literal: data.ExpressionData }) =>
      literal(node.literal),
    visitGrouping: (node: { group: Expr }) => visit(node.group),
    visitUnary: (node: { expr: Expr }) => {
      const t = truth(visit(node.expr));
      return t === undefined ? UNKNOWN : !t;
    },
    visitBinary: (node: {
      left: Expr;
      right: Expr;
      operator: { lexeme: string };
    }) => {
      const a = visit(node.left);
      const b = visit(node.right);
      const op = node.operator.lexeme;
      if (op === "==") return equal(a, b);
      if (op === "!=") {
        const same = equal(a, b);
        return same === UNKNOWN ? UNKNOWN : !same;
      }
      if (typeof a !== "number" || typeof b !== "number") return UNKNOWN;
      if (op === "<") return a < b;
      if (op === "<=") return a <= b;
      if (op === ">") return a > b;
      if (op === ">=") return a >= b;
      return UNKNOWN;
    },
    visitLogical: (node: { operator: { lexeme: string }; args: Expr[] }) => {
      const and = node.operator.lexeme === "&&";
      let unknown = false;
      let last: Value = null;
      for (const arg of node.args) {
        last = visit(arg);
        const t = truth(last);
        if (t === undefined) unknown = true;
        else if (and && !t) return unknown ? false : last;
        else if (!and && t) return unknown ? TRUTHY : last;
      }
      return unknown ? UNKNOWN : last;
    },
    visitContextAccess: (node: { name: { lexeme: string } }) =>
      node.name.lexeme in context ? context[node.name.lexeme] : UNKNOWN,
    visitIndexAccess: (node: { expr: Expr; index: Expr }) => {
      const from = visit(node.expr);
      if (from === UNKNOWN || from === TRUTHY) return UNKNOWN;
      if (from === null || typeof from !== "object") return null;
      const key = visit(node.index);
      if (typeof key !== "string" && typeof key !== "number") return UNKNOWN;
      const found = Object.keys(from).find(
        (k) => k.toLowerCase() === String(key).toLowerCase(),
      );
      if (found !== undefined) return (from as Record<string, Value>)[found];
      return complete.has(from) ? null : UNKNOWN;
    },
    visitFunctionCall: (node: {
      functionName: { lexeme: string };
      args: Expr[];
    }) => {
      const name = node.functionName.lexeme.toLowerCase();
      if (name === "always" || name === "success") return true;
      if (name === "failure" || name === "cancelled") return false;
      const args = node.args.map(visit);
      if (args.some((a) => a === UNKNOWN || a === TRUTHY)) return UNKNOWN;
      const text = (v: Value) => String(v ?? "").toLowerCase();
      if (name === "contains") {
        if (Array.isArray(args[0]))
          return args[0].some((item) => equal(item, args[1]) === true);
        return text(args[0]).includes(text(args[1]));
      }
      if (name === "startswith") return text(args[0]).startsWith(text(args[1]));
      if (name === "endswith") return text(args[0]).endsWith(text(args[1]));
      if (name === "fromjson") return JSON.parse(String(args[0]));
      return UNKNOWN;
    },
    visitStar: () => UNKNOWN,
  };
  return visit(parse(expression));
}

/**
 * The `github` context of a push to a pull request from a branch of this repository. A push, not a
 * label: a job that only a label starts (`windows-signing`) is somebody asking for it by hand. Its
 * labels are unknown, so a job that a label lets run on a push (`full-ci`) is counted.
 */
export function pullRequestContext(repository: string): Record<string, Value> {
  return {
    github: {
      event_name: "pull_request",
      repository,
      ref: "refs/pull/1/merge",
      base_ref: "main",
      event: {
        action: "synchronize",
        pull_request: {
          head: { repo: whole({ full_name: repository }) },
          base: { ref: "main", repo: whole({ full_name: repository }) },
        },
      },
    },
  };
}

// ---------------------------------------------------------------------------------------------
// The jobs a push to a pull request can start.

export type WorkflowJob = {
  name?: string;
  "runs-on"?: unknown;
  uses?: string;
  if?: string | boolean;
  needs?: string | string[];
  "timeout-minutes"?: number | string;
  strategy?: { matrix?: unknown };
};
export type Workflow = {
  name?: string;
  on?: unknown;
  jobs?: Record<string, WorkflowJob>;
};

type Leg = Record<string, unknown>;

/**
 * A matrix's legs as GitHub builds them: every combination of its arrays, less the `exclude`
 * entries, then each `include` entry added to every leg whose values it keeps, or as a leg of its
 * own when it keeps none. `include` and `exclude` are lists of legs, not axes.
 */
export function legs(matrix: Record<string, unknown> | undefined): Leg[] {
  const axes = Object.entries(matrix ?? {}).filter(
    (entry): entry is [string, unknown[]] =>
      entry[0] !== "include" &&
      entry[0] !== "exclude" &&
      Array.isArray(entry[1]),
  );
  const keys = new Set(axes.map(([key]) => key));
  let built: Leg[] =
    axes.length === 0
      ? []
      : axes.reduce<Leg[]>(
          (legsSoFar, [key, values]) =>
            legsSoFar.flatMap((leg) =>
              values.map((value) => ({ ...leg, [key]: value })),
            ),
          [{}],
        );
  const matches = (leg: Leg, entry: Leg) =>
    Object.entries(entry).every(([key, value]) => leg[key] === value);
  const excluded = Array.isArray(matrix?.exclude)
    ? (matrix.exclude as Leg[])
    : [];
  built = built.filter((leg) => !excluded.some((entry) => matches(leg, entry)));
  for (const entry of Array.isArray(matrix?.include)
    ? (matrix.include as Leg[])
    : []) {
    const kept = built.filter((leg) =>
      Object.entries(entry).every(
        ([key, value]) => !keys.has(key) || leg[key] === value,
      ),
    );
    if (kept.length > 0) for (const leg of kept) Object.assign(leg, entry);
    else built.push({ ...entry });
  }
  return built.length > 0 ? built : [{}];
}

/**
 * Whether a matrix's legs are known only once the run starts: the whole matrix, an axis or its
 * `include` is an expression. An `exclude` that is one only takes legs away, so the legs written
 * out are still the most it can start.
 */
function runTimeMatrix(matrix: unknown): boolean {
  if (matrix === undefined) return false;
  if (typeof matrix !== "object" || matrix === null) return true;
  return Object.entries(matrix).some(
    ([key, value]) => key !== "exclude" && !Array.isArray(value),
  );
}

export function triggers(workflow: Workflow): string[] {
  const on = workflow.on;
  if (typeof on === "string") return [on];
  if (Array.isArray(on)) return on.map(String);
  return Object.keys((on as Record<string, unknown>) ?? {});
}

/** One job a push to a pull request can start, with how many legs and its time limit. */
export type StartedJob = {
  /** The top-level workflow's name, which the budgets and the Actions API go by. */
  workflow: string;
  /** `<file>/<job id>`, the file the job is written in. */
  where: string;
  legs: number;
  /** Its `timeout-minutes` on a pull request, or undefined for a call of another workflow. */
  limit?: number;
  /** Whether it starts on every pull request, or only on some (its condition reads its run). */
  always: boolean;
};

export type Count = { jobs: StartedJob[]; problems: string[] };

const STATUS = /\b(always|cancelled|failure)\s*\(/i;

/**
 * The jobs one push to a pull request from this repository can start, from the workflow files: a
 * job whose condition is false on every pull request is left out, a job whose condition reads
 * something only the run knows (a changes job's outputs, a label) is counted, and each counts its
 * matrix's legs. A call of another workflow in this repository counts that workflow's jobs.
 */
export function pullRequestJobs(
  directory: string,
  repository: string,
  file: BudgetFile,
): Count {
  const workflows = new Map(
    readdirSync(directory)
      .filter((name) => /\.ya?ml$/.test(name))
      .map((name) => [
        name,
        Bun.YAML.parse(readFileSync(join(directory, name), "utf8")) as Workflow,
      ]),
  );
  const count: Count = { jobs: [], problems: [] };
  const walk = (
    name: string,
    workflow: string,
    times: number,
    called: boolean,
    sure: boolean,
  ) => {
    const jobs = workflows.get(name)?.jobs ?? {};
    const state = new Map<string, Value>();
    const result = (id: string): Value => {
      if (state.has(id)) return state.get(id);
      state.set(id, UNKNOWN);
      const job = jobs[id] ?? {};
      const needs = [job.needs ?? []].flat();
      const needed = needs.map((need) => [need, result(need)] as const);
      const condition = typeof job.if === "string" ? job.if : "";
      let value: Value;
      if (needed.some(([, r]) => r === "skipped") && !STATUS.test(condition))
        value = "skipped";
      else {
        const context: Record<string, Value> = {
          ...pullRequestContext(repository),
          needs: whole(
            Object.fromEntries(
              needed.map(([need, r]) => [need, { result: r }]),
            ),
          ),
          ...(called ? {} : { inputs: whole({}) }),
        };
        const t =
          job.if === undefined
            ? true
            : typeof job.if === "boolean"
              ? job.if
              : truth(evaluate(job.if, context));
        const unsure = needed.some(([, r]) => r === UNKNOWN);
        value =
          t === false
            ? "skipped"
            : t === undefined || unsure
              ? UNKNOWN
              : "success";
      }
      state.set(id, value);
      return value;
    };
    for (const [id, job] of Object.entries(jobs)) {
      const ran = result(id);
      if (ran === "skipped") continue;
      const where = `${name}/${id}`;
      let legCount = 1;
      const matrix = job.strategy?.matrix;
      if (runTimeMatrix(matrix)) {
        const cap = file.limits["matrix legs"][where];
        if (cap === undefined) {
          count.problems.push(
            `${where}: its matrix is known only once the run starts, and .github/ci-budgets.json gives it no cap under "matrix legs".`,
          );
        } else legCount = cap;
      } else if (matrix !== undefined) {
        legCount = legs(matrix as Record<string, unknown>).length;
      }
      // A workflow of this repository: `./.github/workflows/x.yml`, or `$/...`, the same by name.
      const local = /^[.$]\/\.github\/workflows\/(.+)$/.exec(job.uses ?? "");
      if (local?.[1]) {
        walk(
          local[1],
          workflow,
          times * legCount,
          true,
          sure && ran === "success",
        );
        continue;
      }
      const started: StartedJob = {
        workflow,
        where,
        legs: times * legCount,
        always: sure && ran === "success",
      };
      if (!job.uses) {
        const raw = job["timeout-minutes"];
        const limit =
          typeof raw === "number"
            ? raw
            : raw === undefined
              ? undefined
              : /^\d+$/.test(raw.trim())
                ? Number(raw)
                : evaluate(raw, pullRequestContext(repository));
        if (typeof limit !== "number") {
          count.problems.push(
            `${where}: no time limit a pull request can read (timeout-minutes: ${raw ?? "none"}).`,
          );
        } else {
          started.limit = limit;
          const allowed = limitFor(file, workflow, "time limit");
          if (limit > allowed)
            count.problems.push(
              `${where}: timeout-minutes ${limit} is over the time limit of ${allowed}.`,
            );
        }
      }
      count.jobs.push(started);
    }
  };
  for (const [name, workflow] of workflows) {
    const on = triggers(workflow);
    if (!on.includes("pull_request") && !on.includes("pull_request_target"))
      continue;
    walk(name, workflow.name ?? `.github/workflows/${name}`, 1, false, true);
  }
  return count;
}

/** The most jobs one push to a pull request can start, in one workflow or in all of them. */
export function total(count: Count, workflow?: string): number {
  return count.jobs
    .filter((job) => workflow === undefined || job.workflow === workflow)
    .reduce((sum, job) => sum + job.legs, 0);
}

/**
 * Everything over the limits, from the workflow files and the budgets alone: the jobs a push to a
 * pull request can start, any one's time limit, any job's or run's budget, and a workflow's own
 * limits that do not say why.
 */
export function check(
  directory: string,
  repository: string,
  file: BudgetFile,
): string[] {
  const count = pullRequestJobs(directory, repository, file);
  const problems = [...count.problems];
  const jobs = total(count);
  if (jobs > file.limits["pull request jobs"])
    problems.push(
      `A push to a pull request can start ${jobs} jobs, over the budget of ${file.limits["pull request jobs"]}.`,
    );
  for (const [workflow, entry] of Object.entries(file.workflows)) {
    if (entry.limits && !entry.limits.why?.trim())
      problems.push(`${workflow}: its own limits do not say why.`);
    const slowest = limitFor(file, workflow, "slowest job");
    for (const [job, budget] of Object.entries(entry.jobs ?? {}))
      if (budget > slowest)
        problems.push(
          `${workflow} / ${job}: a budget of ${budget}, over the slowest job's ${slowest}.`,
        );
    const run = limitFor(file, workflow, "run");
    if (entry.run !== undefined && entry.run > run)
      problems.push(
        `${workflow}: a run budget of ${entry.run}, over the limit of ${run}.`,
      );
  }
  return problems;
}

// ---------------------------------------------------------------------------------------------
// Real runs: each job's median time across recent runs, and a pull request run's job count.

export type Job = {
  id: number;
  html_url?: string;
  run_id?: number;
  name: string;
  run_attempt: number;
  conclusion: string | null;
  started_at: string | null;
  completed_at: string | null;
};

export type Run = {
  id: number;
  name: string;
  workflow_id: number;
  run_attempt: number;
  conclusion: string | null;
  head_sha: string;
  head_branch: string | null;
  event: string;
  html_url: string;
  created_at: string;
  head_repository?: { full_name: string } | null;
};

export type Recorded = { run: Run; jobs: Job[] };

/** How many of a job's recent runs its median is taken over, and how few it needs. */
export const WINDOW = 5;
export const FEWEST = 3;

/**
 * A run whose times are steady: main's own runs and the merge queue's, on the runners and caches
 * main uses. A pull request's runs are not: a cold cache, a fork's runner, a partial plan.
 */
export function steady(run: Run): boolean {
  if (run.event === "merge_group") return true;
  return (
    (run.event === "push" || run.event === "schedule") &&
    run.head_branch === "main"
  );
}

function minutes(from: string | null, to: string | null): number | undefined {
  if (!from || !to) return undefined;
  return (Date.parse(to) - Date.parse(from)) / 60_000;
}

export function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? (sorted[middle] as number)
    : ((sorted[middle - 1] as number) + (sorted[middle] as number)) / 2;
}

/** One run's time for a job: the run, its minutes, where it ran, and when it started. */
export type Sample = {
  run: number;
  minutes: number;
  where: "merge queue" | "main";
  at: string;
};

/**
 * The recent times of every job of one workflow, newest first, at most WINDOW each: what each job's
 * median is taken over. CI watch keeps it in the body of the workflow's `CI budget record` issue and
 * adds the run it watches, so it reads one run's jobs, not the last runs' every time (the Actions
 * token has 1,000 API requests an hour for the whole repository).
 */
export type Ledger = { jobs: Record<string, Sample[]> };

const LEDGER = /<!-- ci-budget-ledger\n([\s\S]*?)\n-->/;

/** The ledger in a record issue's body, or an empty one. */
export function readLedger(body: string | null | undefined): Ledger {
  const found = LEDGER.exec(body ?? "")?.[1];
  if (!found) return { jobs: {} };
  try {
    const parsed = JSON.parse(found) as Ledger;
    return parsed && typeof parsed.jobs === "object" ? parsed : { jobs: {} };
  } catch {
    return { jobs: {} };
  }
}

export function writeLedger(ledger: Ledger): string {
  return `<!-- ci-budget-ledger\n${JSON.stringify(ledger)}\n-->`;
}

/**
 * One steady run's samples: each job's slowest shard, the one the run waited for, from the attempt
 * that passed; and the whole run, from a first attempt that passed (a re-run's span counts the wait
 * between attempts).
 */
export function samplesOf(run: Run, jobs: Job[]): Map<string, Sample> {
  const where = run.event === "merge_group" ? "merge queue" : "main";
  const sample = (took: number): Sample => ({
    run: run.id,
    minutes: Math.round(took * 100) / 100,
    where,
    at: run.created_at,
  });
  const slowest = new Map<string, number>();
  for (const job of jobs) {
    if (job.conclusion !== "success") continue;
    const took = minutes(job.started_at, job.completed_at);
    if (took === undefined) continue;
    const key = jobKey(job.name);
    slowest.set(key, Math.max(slowest.get(key) ?? 0, took));
  }
  const samples = new Map<string, Sample>();
  for (const [key, took] of slowest) samples.set(key, sample(took));
  if (run.conclusion === "success" && run.run_attempt === 1) {
    const ran = jobs.filter(
      (j) => j.run_attempt === 1 && j.conclusion !== "skipped",
    );
    const starts = ran.map((j) => j.started_at).filter(Boolean) as string[];
    const ends = ran.map((j) => j.completed_at).filter(Boolean) as string[];
    if (starts.length && ends.length) {
      const took = minutes(
        starts.reduce((a, b) => (a < b ? a : b)),
        ends.reduce((a, b) => (a > b ? a : b)),
      );
      // Main's runs and the merge queue's run different jobs (main's only build what the queue
      // did not), so each is a run of its own shape, with its own median.
      if (took !== undefined)
        samples.set(
          run.event === "merge_group"
            ? "(whole run in the merge queue)"
            : "(whole run on main)",
          sample(took),
        );
    }
  }
  return samples;
}

/**
 * The ledger with one more steady run in it: its samples first (by when the run started, so a run
 * watched late still sits in its place), the same run's earlier attempt replaced, WINDOW kept.
 */
export function fold(ledger: Ledger, run: Run, jobs: Job[]): Ledger {
  const next: Ledger = { jobs: { ...ledger.jobs } };
  for (const [key, sample] of samplesOf(run, jobs)) {
    next.jobs[key] = [
      sample,
      ...(next.jobs[key] ?? []).filter((s) => s.run !== run.id),
    ]
      .sort((a, b) => b.at.localeCompare(a.at))
      .slice(0, WINDOW);
  }
  return next;
}

export type Measured = {
  /**
   * The job's name with shards as `shard N of N`, or the whole run: `(whole run in the merge
   * queue)` or `(whole run on main)`.
   */
  job: string;
  budget: number;
  median: number;
  samples: Sample[];
};

/** Each budgeted job's median over its samples in the ledger, once it has at least FEWEST. */
export function measureLedger(
  workflow: string,
  ledger: Ledger,
  budgets: Budgets,
): Measured[] {
  const budget = budgets[workflow];
  if (!budget) return [];
  const measured: Measured[] = [];
  for (const [job, list] of Object.entries(ledger.jobs)) {
    const allowed = job.startsWith("(whole run")
      ? budget.run
      : budgetFor(budget.jobs, job);
    if (allowed === undefined || list.length < FEWEST) continue;
    measured.push({
      job,
      budget: allowed,
      median: median(list.map((s) => s.minutes)),
      samples: list,
    });
  }
  return measured;
}

/** The workflow's steady runs among these, folded into a ledger oldest first, then measured. */
export function measure(
  workflow: string,
  recorded: Recorded[],
  budgets: Budgets,
): Measured[] {
  const ledger = recorded
    .filter(({ run }) => run.name === workflow && steady(run))
    .sort((a, b) => a.run.created_at.localeCompare(b.run.created_at))
    .reduce<Ledger>((so, { run, jobs }) => fold(so, run, jobs), { jobs: {} });
  return measureLedger(workflow, ledger, budgets);
}

/**
 * Whether the ledger has had enough runs for a job missing from it to be one that does not run where
 * times are held at all (a pull request's own jobs), not one that has not come round yet.
 */
export function warm(ledger: Ledger): boolean {
  return Object.entries(ledger.jobs).some(
    ([key, list]) => key.startsWith("(whole run") && list.length >= FEWEST,
  );
}

/** The jobs whose median over their recent steady runs is over budget. */
export function overBudget(measured: Measured[]): Measured[] {
  return measured.filter((m) => m.median > m.budget);
}

/** How many jobs a run's first attempt started: every leg that was not skipped. */
export function started(jobs: Job[]): number {
  return jobs.filter((j) => j.run_attempt === 1 && j.conclusion !== "skipped")
    .length;
}
