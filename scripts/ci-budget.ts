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
 * - `release legs` (optional): the matrices with one leg per release in a support window, which grow
 *   with every release. A real run is held to its own window (the releases its window job printed),
 *   up to `ceiling`; their numbers under `matrix legs` are only what the file check counts.
 * - `job count over budget` (optional, `fail` by default): what CI watch does when a run on a pull
 *   request started more jobs than this allows. `fail` fails its run; `report` warns, and says so on
 *   the pull request, for a repository whose CI watch result shows on main's newest commit and must
 *   not mark main red for a pull request's run.
 * - `pull request cost`: what one push to a pull request may cost, priced from the files with
 *   each leg at its job's budget (`project`): its runner minutes and its minutes from first job to
 *   last, for a push that starts every job it can (`most`) and for the jobs every push starts.
 *   Fails the pull request (`bun scripts/ci-budget.ts`, and the test that runs `check`).
 * - `ratchet`: the next, lower numbers and what must land first. A budget only comes down.
 * A workflow's entry may also hold `runner minutes` (a steady run's, every job's added up) and
 * `pull requests` (`run` and `runner minutes` for one push), held to by their medians.
 * Each workflow's entry holds its whole-run budget and each job's (scripts/ci-watch.ts). A workflow
 * that cannot meet the repository's limits yet names its own in `limits`, with `why`.
 *
 * Kept once, here, for every repository that runs this CI process (.github/shared-ci.json): it reads
 * the repository it runs in (CI_ROOT, else the working directory), never its own.
 *
 * Two checks hold CI to it:
 * - On every pull request, from the workflow files alone (scripts/ci-budget.test.ts): the jobs a
 *   push can start, counted as GitHub would start them on a pull request from this repository, and
 *   each one's time limit.
 * - After each run on main (scripts/ci-watch.ts): each job's median time over its recent runs on
 *   main, where timings are steady, against its budget.
 *   One slow run moves a median of five by nothing. And after each run on a pull request, the jobs
 *   it started against the count above, which a matrix known only at run time could outgrow.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { data, type Expr, Lexer, Parser } from "@actions/expressions";

export type Limits = {
  "pull request jobs": number;
  "time limit": number;
  "slowest job": number;
  run: number;
  "matrix legs": Record<string, number>;
  "release legs"?: ReleaseLegs;
  "job count over budget"?: "fail" | "report";
  /**
   * What one push to a pull request may cost, priced from the files (`project`): the runner minutes
   * of every job it can start, each leg at its job's budget, and its minutes from the first job to
   * the last along the slowest chain of `needs`. `most` is a push that starts everything it can;
   * `every push` is the jobs that start whatever the push changes, the floor every pull request pays.
   */
  "pull request cost"?: Cost;
  /** Where the budget steps down to, and when: the ratchet. Read by people, and held under the above. */
  ratchet?: Ratchet;
};

export type Cost = {
  "runner minutes": { most: number; "every push": number };
  minutes: { most: number; "every push": number };
  why: string;
};

/** The next, lower budget and what must land first; a budget only ever comes down. */
export type Ratchet = {
  why: string;
  next: {
    after: string;
    "pull request cost": Omit<Cost, "why">;
    "slowest job"?: number;
    "time limit"?: number;
    /** Each workflow's next whole-run budgets, by name. */
    workflows?: Record<
      string,
      Partial<Pick<WorkflowBudget, "run" | "runner minutes" | "pull requests">>
    >;
  };
};

/**
 * The matrices with one leg per release in the support window, by `<workflow file>/<job id>`, each
 * with the window job's output it takes its legs from.
 */
export type ReleaseLegs = {
  why: string;
  /** The job that prints the window (`specs: [...]`, `upgrades: [...]`). */
  "window job": string;
  /** The most legs any of them may start, whatever the window: well under GitHub's 256. */
  ceiling: number;
  matrices: Record<string, string>;
};

/** GitHub's own limit on the jobs one matrix can start. */
export const GITHUB_MATRIX_LIMIT = 256;

/** The releases in a run's window, by output (`specs`, `upgrades`), as its window job printed them. */
export type ReleaseWindow = Record<string, number>;

const TIMESTAMPED = /^\d{4}-\d\d-\d\dT[\d:.]+Z\s/;

/**
 * How many releases each of the window job's outputs lists, from its log: the lines it prints,
 * `<output>: [...]`. An output it did not print (a window job that failed, or a branch whose job
 * prints otherwise) is left out.
 */
export function readWindow(log: string, outputs: string[]): ReleaseWindow {
  const found: ReleaseWindow = {};
  for (const raw of log.split("\n")) {
    const line = raw.replace(TIMESTAMPED, "").trimEnd();
    for (const output of outputs) {
      if (output in found || !line.startsWith(`${output}: [`)) continue;
      try {
        const list = JSON.parse(line.slice(output.length + 2));
        if (Array.isArray(list)) found[output] = list.length;
      } catch {
        // Not the printed list: an output is read from its own line only.
      }
    }
  }
  return found;
}

/** The repository CI runs in: CI_ROOT, else the working directory (never this script's own). */
export function ciRoot(): string {
  return process.env.CI_ROOT || process.cwd();
}

/** The repository's `owner/name`: GITHUB_REPOSITORY, else its `origin` remote. */
export function repositoryOf(root: string): string {
  if (process.env.GITHUB_REPOSITORY) return process.env.GITHUB_REPOSITORY;
  const url = Bun.spawnSync(["git", "remote", "get-url", "origin"], {
    cwd: root,
  })
    .stdout.toString()
    .trim();
  const match = /[:/]([^/:]+\/[^/]+?)(?:\.git)?$/.exec(url);
  if (!match?.[1])
    throw new Error(
      "Set GITHUB_REPOSITORY: the repository has no origin remote to name it.",
    );
  return match[1];
}

/** A workflow's own limits, where it cannot meet the repository's yet, and why. */
export type Override = {
  "time limit"?: number;
  "slowest job"?: number;
  run?: number;
  why: string;
};

export type WorkflowBudget = {
  run: number;
  /** The most runner minutes one steady run may take: every job's minutes on a runner, added up. */
  "runner minutes"?: number;
  /** A push to a pull request: its median minutes and runner minutes over its last pushes. */
  "pull requests"?: { run: number; "runner minutes": number };
  jobs: Record<string, number>;
  /**
   * Jobs that only wait, by name: main's `settle` (scripts/ci-settle.ts) sleeps until its batch may
   * start. Their time is counted as a wait for a runner is: never in a job's sample, nor in the whole
   * run's minutes (`runMinutes`). Their runner minutes still count.
   */
  waits?: { jobs: string[]; why: string };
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
 * whatever `x` is). Status functions read as on a run where everything so far passed, except
 * `failure()`, which is unknown: any push's jobs can fail.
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
      // Any job of a push can fail, so a job that runs on a failure may start: unknown, and so
      // counted (a job that stops the run at a failure counted as a job a push can start).
      if (name === "failure") return UNKNOWN;
      if (name === "cancelled") return false;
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

/** Whether a workflow starts on a pull request only when certain paths change. */
export function filtered(workflow: Workflow): boolean {
  const on = workflow.on;
  if (!on || typeof on !== "object" || Array.isArray(on)) return false;
  const trigger = (on as Record<string, unknown>).pull_request;
  return (
    !!trigger &&
    typeof trigger === "object" &&
    ("paths" in trigger || "paths-ignore" in trigger)
  );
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
  /** Each leg's name as the Actions API gives it, or its wildcard where only the run knows it. */
  names: string[];
  /** Its runner minutes, every leg at its budget (see `price`). */
  minutes: number;
  /** Legs whose name has no budget: priced at the slowest a job may be. */
  unpriced: string[];
};

/** Minutes from the start of a push's first job to the end of its last, by top-level workflow. */
export type Span = { most: number; "every push": number };

export type Count = {
  jobs: StartedJob[];
  problems: string[];
  spans: Record<string, Span>;
};

/**
 * A leg's name as GitHub writes it: the job's `name` with its expressions filled in from the leg,
 * or, with no `name`, its id followed by the leg's values. Where an expression cannot be read from
 * the files (a matrix known only at run time), the name's wildcard, which its budget goes by.
 */
export function legName(
  id: string,
  job: WorkflowJob,
  leg: Leg | undefined,
  index: number,
  total: number,
  repository: string,
): string {
  const values = leg ? Object.values(leg).map(String) : [];
  const raw =
    job.name ??
    (leg === undefined
      ? `${id} (*)`
      : values.length
        ? `${id} (${values.join(", ")})`
        : id);
  if (leg === undefined) return legWildcard(raw);
  const context = {
    ...pullRequestContext(repository),
    matrix: whole({ ...leg }),
    strategy: whole({ "job-total": total, "job-index": index }),
  };
  let known = true;
  const named = raw.replace(/\$\{\{([\s\S]*?)\}\}/g, (_, body: string) => {
    const value = evaluate(body, context);
    if (typeof value === "string" || typeof value === "number")
      return String(value);
    known = false;
    return "";
  });
  return known ? named : legWildcard(raw);
}

/** A name's wildcard, or `*` where its bracket is inside an expression and names nothing. */
function legWildcard(raw: string): string {
  const expression = raw.indexOf(EXPRESSION);
  const bracket = raw.indexOf(" (");
  return expression >= 0 && expression < bracket ? "*" : wildcard(raw);
}

/**
 * A leg's runner minutes: its budget in .github/ci-budgets.json (the most its median over recent
 * runs may be, which CI watch holds it to), else the slowest any job may be.
 */
export function price(
  file: BudgetFile,
  workflow: string,
  name: string,
): { minutes: number; priced: boolean } {
  const budget = budgetFor(file.workflows[workflow]?.jobs ?? {}, name);
  return budget === undefined
    ? { minutes: limitFor(file, workflow, "slowest job"), priced: false }
    : { minutes: budget, priced: true };
}

const STATUS = /\b(always|cancelled|failure)\s*\(/i;
const ON_FAILURE = /\bfailure\s*\(/i;

/**
 * The jobs one push to a pull request from this repository can start, from the workflow files: a
 * job whose condition is false on every pull request is left out, a job whose condition reads
 * something only the run knows (a changes job's outputs, a label) is counted, and each counts its
 * matrix's legs. A call of another workflow in this repository counts that workflow's jobs.
 *
 * With a run's `window`, a release matrix counts the releases its window lists (up to the ceiling),
 * not its number under `matrix legs`: one leg per release is what the plan may start, and more is a
 * plan that went wrong.
 */
export function pullRequestJobs(
  directory: string,
  repository: string,
  file: BudgetFile,
  window?: ReleaseWindow,
): Count {
  const releaseLegs = file.limits["release legs"];
  const workflows = new Map(
    readdirSync(directory)
      .filter((name) => /\.ya?ml$/.test(name))
      .map((name) => [
        name,
        Bun.YAML.parse(readFileSync(join(directory, name), "utf8")) as Workflow,
      ]),
  );
  const count: Count = { jobs: [], problems: [], spans: {} };
  /**
   * Walks one workflow file's jobs; returns its span, from its first job's start to its last job's
   * end along `needs`, every leg at its budget: for a push that starts everything it can, and for
   * one that starts only the jobs every push starts.
   */
  const walk = (
    name: string,
    workflow: string,
    times: number,
    called: boolean,
    sure: boolean,
    prefix: string,
  ): Span => {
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
        // A job that runs when something failed (`failure()`) can start on any push whose jobs
        // can fail, which is every push: its needs' results are unknown to it, not success.
        const onFailure = ON_FAILURE.test(condition);
        const context: Record<string, Value> = {
          ...pullRequestContext(repository),
          needs: whole(
            Object.fromEntries(
              needed.map(([need, r]) => [
                need,
                { result: onFailure ? UNKNOWN : r },
              ]),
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
    /** Each job's own minutes, the slowest leg's: for every job it can start, and for every push. */
    const took = new Map<string, Span>();
    for (const [id, job] of Object.entries(jobs)) {
      const ran = result(id);
      if (ran === "skipped") continue;
      const always = sure && ran === "success";
      const where = `${name}/${id}`;
      let legCount = 1;
      let legList: (Leg | undefined)[] = [{}];
      const matrix = job.strategy?.matrix;
      if (runTimeMatrix(matrix)) {
        const cap = file.limits["matrix legs"][where];
        const output = releaseLegs?.matrices[where];
        const releases = output === undefined ? undefined : window?.[output];
        if (cap === undefined) {
          count.problems.push(
            `${where}: its matrix is known only once the run starts, and .github/ci-budgets.json gives it no cap under "matrix legs".`,
          );
        } else if (releaseLegs && releases !== undefined) {
          legCount = Math.min(releases, releaseLegs.ceiling);
        } else legCount = cap;
        legList = Array.from({ length: legCount }, () => undefined);
      } else if (matrix !== undefined) {
        legList = legs(matrix as Record<string, unknown>);
        legCount = legList.length;
      }
      const names = legList.map(
        (leg, index) =>
          `${prefix}${legName(id, job, matrix === undefined ? {} : leg, index, legCount, repository)}`,
      );
      // A workflow of this repository: `./.github/workflows/x.yml`, or `$/...`, the same by name.
      const local = /^[.$]\/\.github\/workflows\/(.+)$/.exec(job.uses ?? "");
      if (local?.[1]) {
        const span = walk(
          local[1],
          workflow,
          times * legCount,
          true,
          always,
          // The called workflow's jobs are named after the calling job's leg: `app / app (...)`.
          `${legCount === 1 ? names[0] : wildcard(`${prefix}${job.name ?? id}`)} / `,
        );
        took.set(id, span);
        continue;
      }
      const prices = names.map((leg) => ({
        leg,
        ...price(file, workflow, leg),
      }));
      const slowest = Math.max(...prices.map((p) => p.minutes));
      took.set(id, { most: slowest, "every push": always ? slowest : 0 });
      const started: StartedJob = {
        workflow,
        where,
        legs: times * legCount,
        always,
        names,
        minutes: times * prices.reduce((sum, p) => sum + p.minutes, 0),
        unpriced: [
          ...new Set(prices.filter((p) => !p.priced).map((p) => p.leg)),
        ],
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
    // Each job ends when its slowest `needs` has ended and it has run; the workflow, when its last
    // job has. A job left out (skipped on every pull request) takes no time.
    const ends = new Map<string, Span>();
    const end = (id: string): Span => {
      const known = ends.get(id);
      if (known) return known;
      ends.set(id, { most: 0, "every push": 0 });
      const needs = [jobs[id]?.needs ?? []].flat().filter((n) => n in jobs);
      const own = took.get(id) ?? { most: 0, "every push": 0 };
      const span: Span = { most: own.most, "every push": own["every push"] };
      for (const need of needs) {
        const before = end(need);
        span.most = Math.max(span.most, before.most + own.most);
        span["every push"] = Math.max(
          span["every push"],
          before["every push"] + own["every push"],
        );
      }
      ends.set(id, span);
      return span;
    };
    const last: Span = { most: 0, "every push": 0 };
    for (const id of Object.keys(jobs)) {
      const span = end(id);
      last.most = Math.max(last.most, span.most);
      last["every push"] = Math.max(last["every push"], span["every push"]);
    }
    return last;
  };
  for (const [name, workflow] of workflows) {
    const on = triggers(workflow);
    if (!on.includes("pull_request") && !on.includes("pull_request_target"))
      continue;
    const label = workflow.name ?? `.github/workflows/${name}`;
    // A workflow that starts only for some paths does not start on every push.
    count.spans[label] = walk(name, label, 1, false, !filtered(workflow), "");
  }
  return count;
}

/** The most jobs one push to a pull request can start, in one workflow or in all of them. */
export function total(count: Count, workflow?: string): number {
  return count.jobs
    .filter((job) => workflow === undefined || job.workflow === workflow)
    .reduce((sum, job) => sum + job.legs, 0);
}

/** What one push to a pull request costs, priced from the files. */
export type Projection = {
  "runner minutes": { most: number; "every push": number };
  minutes: { most: number; "every push": number };
  /** Legs with no budget of their own, priced at the slowest a job may be. */
  unpriced: string[];
};

const round = (n: number) => Math.round(n * 10) / 10;

/**
 * A push's cost: its runner minutes, every leg of every job it can start at its job's budget, and
 * its minutes from first job to last, its slowest workflow's slowest chain of `needs` (workflows
 * run side by side). Queue time is not in it: a budget is a job's own minutes on its runner, which
 * the median CI watch holds it to is taken over.
 */
export function project(count: Count): Projection {
  const spans = Object.values(count.spans);
  return {
    "runner minutes": {
      most: round(count.jobs.reduce((sum, job) => sum + job.minutes, 0)),
      "every push": round(
        count.jobs
          .filter((job) => job.always)
          .reduce((sum, job) => sum + job.minutes, 0),
      ),
    },
    minutes: {
      most: round(Math.max(0, ...spans.map((s) => s.most))),
      "every push": round(Math.max(0, ...spans.map((s) => s["every push"]))),
    },
    unpriced: [...new Set(count.jobs.flatMap((job) => job.unpriced))].sort(),
  };
}

/** The projection against the file's `pull request cost`: what is over, one line each. */
export function overCost(projection: Projection, file: BudgetFile): string[] {
  const cost = file.limits["pull request cost"];
  if (!cost) return [];
  const problems: string[] = [];
  for (const measure of ["runner minutes", "minutes"] as const)
    for (const which of ["most", "every push"] as const) {
      const projected = projection[measure][which];
      const allowed = cost[measure][which];
      if (projected > allowed)
        problems.push(
          `A push to a pull request ${which === "most" ? "that starts every job it can" : "that changes anything"} costs ${projected} ${measure === "minutes" ? "minutes from its first job to its last" : "runner minutes"}, over the budget of ${allowed} (each leg at its job's budget in .github/ci-budgets.json).`,
        );
    }
  return problems;
}

/**
 * Everything over the limits, from the workflow files and the budgets alone: the jobs a push to a
 * pull request can start, any one's time limit, what a push costs, any job's or run's budget, and a
 * workflow's own limits that do not say why.
 */
export function check(
  directory: string,
  repository: string,
  file: BudgetFile,
): string[] {
  const count = pullRequestJobs(directory, repository, file);
  const problems = [...count.problems, ...overCost(project(count), file)];
  const ratchet = file.limits.ratchet;
  const cost = file.limits["pull request cost"];
  if (cost && !cost.why?.trim())
    problems.push(`"pull request cost" does not say why.`);
  if (ratchet && cost)
    for (const measure of ["runner minutes", "minutes"] as const)
      for (const which of ["most", "every push"] as const)
        if (
          ratchet.next["pull request cost"][measure][which] >
          cost[measure][which]
        )
          problems.push(
            `The ratchet's next ${measure} (${which}) is over today's: a budget only comes down.`,
          );
  if (ratchet && !ratchet.why?.trim())
    problems.push(`The ratchet does not say why.`);
  for (const [workflow, next] of Object.entries(
    ratchet?.next.workflows ?? {},
  )) {
    const now = file.workflows[workflow];
    const pairs: [string, number | undefined, number | undefined][] = [
      ["run", next.run, now?.run],
      ["runner minutes", next["runner minutes"], now?.["runner minutes"]],
      [
        "pull requests run",
        next["pull requests"]?.run,
        now?.["pull requests"]?.run,
      ],
      [
        "pull requests runner minutes",
        next["pull requests"]?.["runner minutes"],
        now?.["pull requests"]?.["runner minutes"],
      ],
    ];
    for (const [what, after, today] of pairs)
      if (after !== undefined && (today === undefined || after > today))
        problems.push(
          `The ratchet's next ${workflow} ${what} (${after}) is over today's (${today ?? "none"}): a budget only comes down.`,
        );
  }
  const jobs = total(count);
  if (jobs > file.limits["pull request jobs"])
    problems.push(
      `A push to a pull request can start ${jobs} jobs, over the budget of ${file.limits["pull request jobs"]}.`,
    );
  const releaseLegs = file.limits["release legs"];
  if (releaseLegs) {
    if (!releaseLegs.why?.trim())
      problems.push(`"release legs" does not say why.`);
    if (!(releaseLegs.ceiling < GITHUB_MATRIX_LIMIT))
      problems.push(
        `"release legs": a ceiling of ${releaseLegs.ceiling}, not under GitHub's ${GITHUB_MATRIX_LIMIT} jobs a matrix.`,
      );
    for (const where of Object.keys(releaseLegs.matrices)) {
      const cap = file.limits["matrix legs"][where];
      if (cap === undefined)
        problems.push(
          `${where}: a release matrix with no number under "matrix legs" for the file check to count.`,
        );
      else if (cap > releaseLegs.ceiling)
        problems.push(
          `${where}: ${cap} legs under "matrix legs", over the release legs' ceiling of ${releaseLegs.ceiling}.`,
        );
    }
  }
  const mode = file.limits["job count over budget"];
  if (mode !== undefined && mode !== "fail" && mode !== "report")
    problems.push(
      `"job count over budget" is "${mode}": it is "fail" or "report".`,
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
  name: string;
  run_attempt: number;
  conclusion: string | null;
  steps?: { name: string; conclusion: string | null }[];
  /** When GitHub created the job, its `needs` done: it waits for a runner from then. */
  created_at?: string | null;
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
  /** The pull requests of this repository the run is for, as the workflow_run event lists them. */
  pull_requests?: { number: number }[] | null;
};

export type Recorded = { run: Run; jobs: Job[] };

/** How many of a job's recent runs its median is taken over, and how few it needs. */
export const WINDOW = 5;
export const FEWEST = 3;

/**
 * A run whose times are steady: main's own runs, on the runners and caches main uses, each the full
 * suite now that there is no merge queue. A pull request's runs are not: a cold cache, a fork's
 * runner, a partial plan.
 */
export function steady(run: Run): boolean {
  return (
    (run.event === "push" || run.event === "schedule") &&
    run.head_branch === "main"
  );
}

/**
 * A run whose whole-run cost is held to a budget: a steady one, and a pull request's own. A pull
 * request's jobs are not each held (cold caches, a partial plan), but what one push costs is the
 * thing a pull request's author waits for and the runners bill: its median over the last pushes
 * is held to the workflow's `pull requests` budget.
 */
export function timed(run: Run): boolean {
  return steady(run) || run.event === "pull_request";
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
  where: "merge queue" | "main" | "pull requests";
  at: string;
  /**
   * What the run was held to, from its own commit (`configOf`): its budget's entry and the job
   * definition it covers. Only samples with today's are counted; one with none (read before this,
   * or whose commit could not be read) never is.
   */
  config?: string;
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
    if (!parsed || typeof parsed.jobs !== "object") return { jobs: {} };
    // The merge queue is gone: its whole-run times would never move again, and would hold the run
    // over (or under) its budget for good. Each job's samples from it stay: the same jobs, the
    // same full suite main runs now.
    for (const key of Object.keys(parsed.jobs))
      if (key.endsWith(` ${IN["merge queue"]})`)) delete parsed.jobs[key];
    return parsed;
  } catch {
    return { jobs: {} };
  }
}

export function writeLedger(ledger: Ledger): string {
  return `<!-- ci-budget-ledger\n${JSON.stringify(ledger)}\n-->`;
}

/** Where a timed run ran, which names its whole-run keys: `(whole run <in>)`. */
const IN: Record<Sample["where"], string> = {
  "merge queue": "in the merge queue",
  main: "on main",
  "pull requests": "on pull requests",
};

/**
 * One timed run's samples: each job's slowest shard, the one the run waited for, from the attempt
 * that passed (a steady run's only); and the whole run's minutes and runner minutes, from a first
 * attempt that passed (a re-run's span counts the wait between attempts). Each is stamped with what
 * the run was held to (`configOf`), from `own`, the run's own commit's .github.
 */
export function samplesOf(
  run: Run,
  jobs: Job[],
  own?: Tree,
): Map<string, Sample> {
  const where: Sample["where"] =
    run.event === "pull_request" ? "pull requests" : "main";
  const sample = (key: string, took: number): Sample => {
    const config = configOf(own, run.name, key);
    return {
      run: run.id,
      minutes: Math.round(took * 100) / 100,
      where,
      at: run.created_at,
      ...(config === undefined ? {} : { config }),
    };
  };
  const waits = new Set(own?.file?.workflows[run.name]?.waits?.jobs ?? []);
  const slowest = new Map<string, number>();
  for (const job of jobs) {
    if (job.conclusion !== "success" || where === "pull requests") continue;
    if (waits.has(job.name)) continue;
    const took = minutes(job.started_at, job.completed_at);
    if (took === undefined) continue;
    const key = jobKey(job.name);
    slowest.set(key, Math.max(slowest.get(key) ?? 0, took));
  }
  const samples = new Map<string, Sample>();
  for (const [key, took] of slowest) samples.set(key, sample(key, took));
  if (run.conclusion === "success" && run.run_attempt === 1) {
    const ran = jobs.filter(
      (j) => j.run_attempt === 1 && j.conclusion !== "skipped",
    );
    // Main's runs, the merge queue's and pull requests' run different jobs (main's only build what
    // the queue did not, a pull request's only what its change needs), so each is a run of its own
    // shape, with its own median.
    const { busy, runner } = runMinutes(ran, waits);
    const whole = `(whole run ${IN[where]})`;
    const cost = `(runner minutes ${IN[where]})`;
    if (busy > 0) samples.set(whole, sample(whole, busy));
    if (runner > 0) samples.set(cost, sample(cost, runner));
  }
  return samples;
}

// ---------------------------------------------------------------------------------------------
// What a run was held to: a budget counts only the runs that came after its last change.

/**
 * A commit's .github, as CI watch reads it: its budgets and its workflow files, by file name. A
 * branch from before the budget file has none (`file` undefined).
 */
export type Tree = { file?: BudgetFile; workflows: Record<string, Workflow> };

/** The .github under `root`, read as data. */
export function readTree(root: string): Tree {
  // ci-reads: .github/workflows/**
  const directory = join(root, ".github/workflows");
  const workflows: Record<string, Workflow> = {};
  if (existsSync(directory))
    for (const name of readdirSync(directory)) {
      if (!/\.ya?ml$/.test(name)) continue;
      try {
        workflows[name] = Bun.YAML.parse(
          readFileSync(join(directory, name), "utf8"),
        ) as Workflow;
      } catch {
        // A file that does not parse defines no job here; GitHub would not run it either.
      }
    }
  let file: BudgetFile | undefined;
  try {
    file = readBudgets(root);
  } catch {
    file = undefined;
  }
  return { file, workflows };
}

/** A key of the whole run (its minutes or its runner minutes), not of one job. */
export function runLevel(key: string): boolean {
  return key.startsWith("(whole run") || key.startsWith("(runner minutes");
}

/** One job a workflow defines, as its budgets name it, with its definition. */
type Defined = { template: string; job: unknown; shape: unknown };

/**
 * What decides how many runners a job takes and when: where it runs, its legs, what it waits for,
 * when it runs, and the workflow it calls. A whole run's total is held to every job's shape, not to
 * every step: on 9 to 11 December 2026 CI's jobs changed on 71 of main's 239 commits, which would
 * have left a whole run's median with under three runs most of the day; their shape changed on 12.
 */
function shapeOf(job: WorkflowJob): unknown {
  return {
    "runs-on": job["runs-on"],
    strategy: job.strategy,
    needs: job.needs,
    if: job.if,
    uses: job.uses,
  };
}

/** Every job a workflow file defines, those of the workflows it calls named as GitHub names them. */
function defined(
  tree: Tree,
  file: string,
  prefix = "",
  seen = new Set<string>(),
): Defined[] {
  if (seen.has(file)) return [];
  const found: Defined[] = [];
  for (const [id, job] of Object.entries(tree.workflows[file]?.jobs ?? {})) {
    // A matrix job with no name is named by its id and its leg's values: `test (1, linux)`.
    const own =
      job.name ??
      (job.strategy?.matrix === undefined ? id : `${id} (${EXPRESSION} }})`);
    const local = /^[.$]\/\.github\/workflows\/(.+)$/.exec(job.uses ?? "");
    if (local?.[1]) {
      const called = defined(
        tree,
        local[1],
        `${prefix}${own} / `,
        new Set([...seen, file]),
      );
      for (const inner of called)
        found.push({
          template: inner.template,
          job: { caller: job, job: inner.job },
          shape: { caller: shapeOf(job), job: inner.shape },
        });
      continue;
    }
    found.push({ template: `${prefix}${own}`, job, shape: shapeOf(job) });
  }
  return found;
}

/**
 * Whether a job's name, as written (`tests (shard ${{ matrix.shard }} of 3)`), can come out as this
 * budget's key (`tests (shard N of N)`, `component dockerfile (*)`): each expression any text, its
 * shard numbers as jobKey writes them. A key that is the name's own wildcard covers it too: a leg of a
 * matrix known only once the run starts is held to that budget (`legWildcard`).
 */
export function covers(template: string, key: string): boolean {
  if (key === "*") return true;
  if (key.endsWith(" (*)") && legWildcard(template) === key) return true;
  const written = template
    .replace(/\$\{\{[\s\S]*?\}\}/g, "\u0000")
    .replace(/shard \S+? of [^\s)]+/g, "shard N of N");
  const source = written
    .split("\u0000")
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join(".+");
  return new RegExp(`^${source}$`).test(key);
}

/** Every job the workflow named `workflow` defines, from a commit's .github. */
function definedIn(tree: Tree, workflow: string): Defined[] {
  const file = Object.keys(tree.workflows)
    .sort()
    .find((name) => tree.workflows[name]?.name === workflow);
  return file ? defined(tree, file) : [];
}

/** The jobs of `workflow` whose names can come out as this job budget's key. */
export function coveredBy(
  tree: Tree,
  workflow: string,
  key: string,
): { template: string; job: unknown }[] {
  return definedIn(tree, workflow)
    .filter((d) => covers(d.template, key))
    .map(({ template, job }) => ({ template, job }));
}

/**
 * What a run of `workflow` was held to for one key, from a commit's .github: the key's entry in its
 * ci-budgets.json, and the definition the key covers. For a job, every job its name can come out as
 * (with the workflow it calls); for the whole run, every job's shape (`shapeOf`). The same for two
 * commits exactly when neither changed between them, so a run whose head lacks the last change to
 * either was held to something else, and is not counted against today's budget (`measureLedger`).
 * Undefined with no commit to read.
 */
export function configOf(
  tree: Tree | undefined,
  workflow: string,
  key: string,
): string | undefined {
  if (!tree) return undefined;
  const budget = tree.file?.workflows[workflow] as WorkflowBudget | undefined;
  const entry = budget?.jobs ? allowedFor(budget, key) : undefined;
  const definition = runLevel(key)
    ? definedIn(tree, workflow).map((d) => [d.template, d.shape])
    : coveredBy(tree, workflow, key).map((d) => [d.template, d.job]);
  return createHash("sha256")
    .update(JSON.stringify({ entry: entry ?? null, definition }))
    .digest("hex")
    .slice(0, 16);
}

/**
 * The directory holding a commit's .github, to read what its run was held to: `root` itself when the
 * commit's .github is the checkout's, else a copy of the commit's own, fetched by commit, that commit
 * alone with its files (the token as actions/checkout passes it: a header, never in the command line
 * or a remote), read as data and never run. Never a partial fetch: `git archive` would then fetch
 * each file it lacks, one connection at a time (scripts/no-partial-clones.test.ts). Undefined when
 * the commit cannot be fetched.
 */
export function treeAt(
  root: string,
  sha: string,
  token = process.env.GH_TOKEN ?? "",
  work = join(tmpdir(), "ci-trees"),
): string | undefined {
  if (!/^[0-9a-f]{40}$/.test(sha)) return undefined;
  const env = token
    ? {
        ...process.env,
        GIT_CONFIG_COUNT: "1",
        GIT_CONFIG_KEY_0: "http.https://github.com/.extraheader",
        GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`,
      }
    : process.env;
  const git = (args: string[]) =>
    Bun.spawnSync(["git", "-C", root, ...args], {
      env,
      timeout: 60_000,
      stdout: "pipe",
      stderr: "pipe",
    });
  const dir = join(work, sha);
  if (existsSync(join(dir, ".github"))) return dir;
  if (
    git(["cat-file", "-e", `${sha}^{commit}`]).exitCode !== 0 &&
    git([
      // not a download: an optional read with a limit of a minute; a commit out of reach leaves treeAt undefined, which its callers handle
      "fetch",
      "--quiet",
      "--no-tags",
      "--depth=1",
      "origin",
      sha,
    ]).exitCode !== 0
  )
    return undefined;
  const tree = (ref: string) =>
    git(["rev-parse", `${ref}:.github`])
      .stdout.toString()
      .trim();
  if (tree(sha) && tree(sha) === tree("HEAD")) return root;
  const archive = git(["archive", "--format=tar", sha, ".github"]);
  if (archive.exitCode !== 0) return undefined;
  mkdirSync(dir, { recursive: true });
  const untar = Bun.spawnSync(["tar", "-x", "-C", dir], {
    stdin: archive.stdout,
  });
  return untar.exitCode === 0 ? dir : undefined;
}

/** How close a job's creation must follow another's end to be the one it waited for. */
const READY_WITHIN_MS = 5_000;

/**
 * A run's two costs, neither counting any wait for a runner. GitHub creates a job when the jobs it
 * needs have ended (`created_at`) and starts it when a runner picks it up (`started_at`): the time
 * between is queue, which `timeout-minutes` does not count either. `runner` is every job's minutes
 * on its runner, added up. `busy` is the run's minutes from first job to last as they would have
 * been with a runner always free: each job's queue is taken out of it and of every job after it in
 * its chain (the job whose end it was created at, and so on back). A job read without `created_at`
 * counts as having waited for nothing. A job in `waits` only waits (WorkflowBudget's `waits`): all
 * of its time is taken out, as a runner's queue is.
 */
export function runMinutes(
  jobs: Job[],
  waits: ReadonlySet<string> = new Set(),
): { busy: number; runner: number } {
  type Timed = {
    created: number;
    started: number;
    completed: number;
    waits: boolean;
  };
  const timed: Timed[] = jobs
    .filter((j) => j.started_at && j.completed_at)
    .map((j) => {
      const started = Date.parse(j.started_at as string);
      const created = j.created_at ? Date.parse(j.created_at) : started;
      return {
        created: Math.min(created, started),
        started,
        completed: Date.parse(j.completed_at as string),
        waits: waits.has(j.name),
      };
    })
    .filter((j) => j.completed >= j.started)
    .sort((a, b) => a.created - b.created || a.started - b.started);
  if (!timed.length) return { busy: 0, runner: 0 };
  const runner = timed.reduce((sum, j) => sum + (j.completed - j.started), 0);
  // The queue each job's end carries: its own, and that of the job it waited for.
  const carried = new Map<Timed, number>();
  for (const job of timed) {
    let before: Timed | undefined;
    for (const other of timed)
      if (
        other !== job &&
        carried.has(other) &&
        other.completed <= job.created + READY_WITHIN_MS &&
        (!before || other.completed > before.completed)
      )
        before = other;
    carried.set(
      job,
      (before ? (carried.get(before) ?? 0) : 0) +
        ((job.waits ? job.completed : job.started) - job.created),
    );
  }
  const first = Math.min(...timed.map((j) => j.created));
  const last = Math.max(
    ...timed.map((j) => j.completed - (carried.get(j) ?? 0)),
  );
  return { busy: (last - first) / 60_000, runner: runner / 60_000 };
}

/** The budget a ledger key is held to: a job's, the whole run's, or the run's runner minutes. */
export function allowedFor(
  budget: WorkflowBudget | undefined,
  key: string,
): number | undefined {
  if (!budget) return undefined;
  const pull = key.endsWith(` ${IN["pull requests"]})`);
  if (key.startsWith("(whole run"))
    return pull ? budget["pull requests"]?.run : budget.run;
  if (key.startsWith("(runner minutes"))
    return pull
      ? budget["pull requests"]?.["runner minutes"]
      : budget["runner minutes"];
  return budgetFor(budget.jobs, key);
}

/**
 * The ledger with one more steady run in it: its samples first (by when the run started, so a run
 * watched late still sits in its place), the same run's earlier attempt replaced, WINDOW kept. `own`
 * is the run's own commit's .github, which its samples are stamped with (`samplesOf`). With `current`
 * (main's .github, which budgets are held to today), only the samples it counts are kept (`counted`):
 * one from a run before a budget's last change would never count again, and would hold a place one
 * that counts could have.
 */
export function fold(
  ledger: Ledger,
  run: Run,
  jobs: Job[],
  own?: Tree,
  current?: Tree,
): Ledger {
  const next: Ledger = { jobs: { ...ledger.jobs } };
  for (const [key, sample] of samplesOf(run, jobs, own)) {
    next.jobs[key] = [
      sample,
      ...(next.jobs[key] ?? []).filter((s) => s.run !== run.id),
    ].sort((a, b) => b.at.localeCompare(a.at));
  }
  for (const [key, list] of Object.entries(next.jobs)) {
    const kept = counted(list, current, run.name, key).slice(0, WINDOW);
    if (kept.length) next.jobs[key] = kept;
    else delete next.jobs[key];
  }
  return next;
}

/**
 * The samples a budget counts today: those of runs whose own commit held them to what `current`
 * holds them to (`configOf`), so a run from before the last change to a budget's entry, or to the
 * job definition it covers, is never judged by it. A budget tightened in the pull request that
 * makes its job faster starts clean. Without `current`, every sample.
 */
export function counted(
  list: Sample[],
  current: Tree | undefined,
  workflow: string,
  key: string,
): Sample[] {
  if (!current) return list;
  const today = configOf(current, workflow, key);
  return list.filter((s) => s.config !== undefined && s.config === today);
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

/**
 * Each budgeted job's median over its samples in the ledger, once it has at least FEWEST. With
 * `current`, only the samples it counts (`counted`): fewer than FEWEST since a budget's last change,
 * and that budget says nothing yet.
 */
export function measureLedger(
  workflow: string,
  ledger: Ledger,
  budgets: Budgets,
  current?: Tree,
): Measured[] {
  const budget = budgets[workflow];
  if (!budget) return [];
  const measured: Measured[] = [];
  for (const [job, all] of Object.entries(ledger.jobs)) {
    const list = counted(all, current, workflow, job).slice(0, WINDOW);
    const allowed = allowedFor(budget, job);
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

/**
 * The workflow's steady runs among these, folded into a ledger oldest first, then measured: as CI
 * watch does, each run stamped with its own commit's .github (`ownOf`) and held to `current`'s.
 */
export function measure(
  workflow: string,
  recorded: Recorded[],
  budgets: Budgets,
  current?: Tree,
  ownOf?: (run: Run) => Tree | undefined,
): Measured[] {
  const ledger = recorded
    .filter(({ run }) => run.name === workflow && timed(run))
    // Oldest first: by creation, then id, as scripts/run-order.ts orders runs. Inline, not imported:
    // a repository that shares this file may check it out alone, without its neighbours.
    .sort(
      (a, b) =>
        Date.parse(a.run.created_at) - Date.parse(b.run.created_at) ||
        a.run.id - b.run.id,
    )
    .reduce<Ledger>(
      (so, { run, jobs }) => fold(so, run, jobs, ownOf?.(run), current),
      { jobs: {} },
    );
  return measureLedger(workflow, ledger, budgets, current);
}

/**
 * Whether the ledger has had enough runs for a job missing from it to be one that does not run where
 * times are held at all (a pull request's own jobs), not one that has not come round yet.
 */
export function warm(ledger: Ledger): boolean {
  return Object.entries(ledger.jobs).some(
    ([key, list]) =>
      key.startsWith("(whole run") &&
      !key.endsWith(` ${IN["pull requests"]})`) &&
      list.length >= FEWEST,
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

/**
 * `bun scripts/ci-budget.ts`: the pull request's own check of the budget, from its files alone
 * (no API request, so it costs no one's rate limit): what a push costs and every limit it is over.
 * Exits 1 when anything is over.
 */
if (import.meta.main) {
  // The repository it runs in, never this script's own: another repository runs it from a copy of
  // this one (.github/actions/ci-budget).
  const root = ciRoot();
  const repository = repositoryOf(root);
  const file = readBudgets(root);
  const directory = join(root, ".github/workflows");
  const count = pullRequestJobs(directory, repository, file);
  const cost = project(count);
  const allowed = file.limits["pull request cost"];
  console.log(
    `A push to a pull request can start ${total(count)} jobs (budget ${file.limits["pull request jobs"]}).`,
  );
  for (const measure of ["runner minutes", "minutes"] as const)
    console.log(
      `${measure === "minutes" ? "Minutes, first job to last" : "Runner minutes"}: ${cost[measure].most} when it starts every job it can (budget ${allowed?.[measure].most ?? "none"}), ${cost[measure]["every push"]} on every push (budget ${allowed?.[measure]["every push"] ?? "none"}).`,
    );
  if (cost.unpriced.length)
    console.log(
      `Priced at the slowest a job may be, having no budget of their own: ${cost.unpriced.join(", ")}.`,
    );
  const problems = check(directory, repository, file);
  for (const problem of problems)
    console.log(`::error title=CI budget::${problem}`);
  process.exit(problems.length ? 1 : 0);
}
