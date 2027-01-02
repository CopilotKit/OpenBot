#!/usr/bin/env bun
/**
 * Keeps CI fast and honest after each run of a watched workflow (scripts/ci-sweep.ts hands it each
 * completed run of CI and Desktop, as a `workflow_run` event did; another repository runs it from
 * its own `workflow_run` workflow through .github/actions/ci-watch).
 *
 * FLAKES. A job that failed and then passed on the same commit, with no change to the code, is a
 * flaky job: re-run in the same run (Re-run failed jobs), or failed in an earlier run of the same
 * workflow on the same commit. For each one this reads the failed job's log, names the tests that
 * failed in it, and opens a `flaky-test` issue per test, or adds the run to the one already open
 * (reopening it when it was closed as fixed). A flaky job whose log names no test (a runner, a
 * mirror or a service that did not answer) gets one issue for the job, with the log's errors. The
 * fix is the test's; nothing here retries anything.
 *
 * BUDGETS (scripts/ci-budget.ts). Every job of a watched workflow has a budget in
 * .github/ci-budgets.json, well under its `timeout-minutes` (which stops the job: GitHub concludes
 * it `cancelled`, not failed or `timed_out`, found 12 Dec 2026; scripts/timed-out.ts), and every
 * workflow has one for the whole run. After a run on main, where timings are steady, each job's
 * median over its last five such runs is held to its budget: one slow run moves
 * that median by nothing, a job that has crept moves it over. Only runs held to what the budget holds
 * them to today count: a run whose own commit predates the last change to the budget's entry, or to
 * the job it covers (for the whole run, any job's shape), is left out, and with fewer than three
 * runs since, that budget says nothing yet (scripts/ci-budget.ts, counted). The last runs' times live in the
 * workflow's `CI budget record` issue, which each run adds its own to, so a run reads only its own
 * jobs (the Actions token has 1,000 API requests an hour for the whole repository). A job or a run
 * over budget opens a `ci-budget` issue, until it is back under, when its issue is closed. The whole
 * run's minutes (each job's wait for a runner taken out, scripts/ci-budget.ts runMinutes) and its runner
 * minutes, each by its median, over their budget FAIL the CI sweep (the `over_budget` output, which
 * the sweep fails with; another repository's `ci budget` job), on every run until they are back
 * under; a job over its own budget is the reason, and is a warning. That check is the sweep's,
 * started by a schedule: Staging's pick of green main counts only the checks a push or a pull
 * request started,
 * the release reads CI's own runs, and no pull request requires it, so a red budget on main holds
 * nobody's merge; the pull request's own check of its cost does (scripts/ci-budget.ts, `project`).
 * Should GitHub's API fail or refuse (a rate limit), this warns and stops, green.
 *
 * JOB COUNT. After a run on a pull request, the jobs it started are held to the most its workflow
 * files say a pull request can start, which a matrix known only at run time could outgrow; a branch
 * cut before the budget had its `limits` is not counted. A matrix with one leg per release
 * (`release legs`) is held to the releases the run's own window job printed, so a new release never
 * puts a run over, and a plan that starts more legs than there are releases does. A run over opens
 * or comments on a `ci-budget` issue, and then, as `job count over budget` says: `fail` (the
 * default) fails this run; `report` warns and says so on the pull request, for a repository where a
 * red CI watch would mark main's newest commit red for a pull request's run. scripts/ci-budgets.test.ts
 * holds every job to having a budget, and fails a pull request over the limits.
 *
 * Kept once, here, for every repository that runs this CI process (.github/shared-ci.json,
 * .github/actions/ci-watch): it reads the budgets and workflows of the repository it runs in
 * (CI_ROOT, else the working directory), never its own.
 *
 * Runs from forks are left alone: their logs are not ours to turn into issue titles.
 *
 * IN A SWEEP'S TICK (CI_WATCH_TICK, scripts/ci-tick.ts): the run's jobs come from the tick's
 * GraphQL read up front (`--prefetch <file>`), save where the whole run's time is taken (REST's
 * `created_at` leaves the queue out of it); each label's issues are listed once a tick; the record,
 * each issue's comments and a pull request's comment are written once, as the tick ends (`--flush`).
 *
 * Env: GITHUB_REPOSITORY, GITHUB_EVENT_PATH (a workflow_run event) and GH_TOKEN (actions: read,
 * issues: write, and pull-requests: write where `report` comments on a pull request). `--dry-run` says what it would file and files nothing. `--run <id>` reads that
 * run instead of the event's. `--tree <dir>` reads the run's own workflow files and budgets from
 * there, for the job count of a pull request's run.
 */
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  allowedFor,
  type BudgetFile,
  type Budgets,
  ciRoot,
  fold,
  type Job,
  jobKey,
  type Ledger,
  type Measured,
  measureLedger,
  overBudget,
  pullRequestJobs,
  type ReleaseWindow,
  type Run,
  readBudgets,
  readLedger,
  readTree,
  readWindow,
  runLevel,
  started,
  type Tree,
  timed,
  total,
  treeAt,
  WINDOW,
  warm,
  watchedBudgets,
  writeLedger,
} from "./ci-budget";
import {
  type PrefetchRun,
  prefetch,
  prefetched,
  readTick,
  tickDir,
  writeTick,
} from "./ci-tick";
import { fetchWithRetry } from "./fetch-retry";
import { GH } from "./gh";
import { isNewer } from "./run-order";

export {
  type Budgets,
  budgetFor,
  EXPRESSION,
  type Job,
  jobKey,
  type Run,
  runLevel,
  wildcard,
} from "./ci-budget";

/** The repository CI watch runs for: its budgets and workflows, never this script's own. */
const ROOT = ciRoot();

/**
 * The jobs that only add up the others (`verify`, and `tests` over the shards): they fail because a
 * job they wait on failed, and that job is the one to name.
 */
const AGGREGATES = new Set(["verify", "tests"]);

/**
 * Whether a job only adds up the others: `verify` and `tests`, and a workflow's own required check
 * named `verify (<workflow>)`, under any caller's prefix (`checks / `). Filed as a flaky job, such a
 * check gave an issue that named no test and set nothing aside.
 */
export function aggregate(name: string): boolean {
  const own = name.replace(/^.+ \/ /, "");
  return AGGREGATES.has(own) || /^verify \(.+\)$/.test(own);
}

function ranCode(job: Job) {
  return !job.steps?.some(
    (step) =>
      step.name === "Metadata-only PR edit" && step.conclusion === "success",
  );
}

/**
 * The jobs that failed in an earlier attempt of this run and passed in its latest: the same commit,
 * the same inputs, a different result. The failed attempt's job is returned, for its log.
 */
export function flakyInRun(jobs: Job[], latestAttempt: number): Job[] {
  const passed = new Set(
    jobs
      .filter(
        (j) =>
          j.run_attempt === latestAttempt &&
          j.conclusion === "success" &&
          ranCode(j),
      )
      .map((j) => j.name),
  );
  const flaky = new Map<string, Job>();
  for (const job of jobs) {
    if (
      job.run_attempt < latestAttempt &&
      job.conclusion === "failure" &&
      passed.has(job.name) &&
      ranCode(job) &&
      !aggregate(job.name)
    ) {
      flaky.set(job.name, job);
    }
  }
  return [...flaky.values()];
}

/**
 * Events whose runs take inputs the run does not show: a dispatched run, whose inputs can point it
 * at other code on the same commit, or a run started by another run. Two of them on one commit need
 * not be the same code.
 */
const INPUTS_UNSEEN = new Set([
  "workflow_dispatch",
  "repository_dispatch",
  "workflow_run",
]);

/**
 * Whether an earlier run tested the same code as this one, so a failure there and a pass here is a
 * flake: "a passing and a failing result with the same code" (Google Testing Blog, 2016), "for the
 * same commit" (Datadog). The same commit and the same event, and an event whose inputs the run
 * shows. On 17 Dec 2026 a failed dispatched run and passing ones with other inputs, on one commit,
 * opened 25 "Flaky test" issues for tests that had never flaked.
 */
export function sameCode(
  run: { event: string; head_sha: string },
  earlier: { event: string; head_sha: string },
): boolean {
  return (
    earlier.head_sha === run.head_sha &&
    earlier.event === run.event &&
    !INPUTS_UNSEEN.has(run.event)
  );
}

/**
 * More tests than this failing in one job is one outage (a service down, a broken build), not that
 * many flaky tests: it is filed as the job's issue, once, never an issue a test.
 */
export const MASS_FAILURE = 10;

/** Whether the tests one job's log names failing are one outage (MASS_FAILURE). */
export function oneOutage(tests: string[]): boolean {
  return tests.length > MASS_FAILURE;
}

/**
 * The jobs that failed in an earlier run of this workflow on the same code (sameCode()) and passed
 * in this one. `earlier` is each earlier run's jobs.
 */
export function flakyAcrossRuns(current: Job[], earlier: Job[][]): Job[] {
  const passed = new Set(
    current
      .filter((j) => j.conclusion === "success" && ranCode(j))
      .map((j) => j.name),
  );
  const flaky = new Map<string, Job>();
  for (const jobs of earlier) {
    for (const job of jobs) {
      if (
        job.conclusion === "failure" &&
        passed.has(job.name) &&
        ranCode(job) &&
        !aggregate(job.name)
      )
        flaky.set(job.name, job);
    }
  }
  return [...flaky.values()];
}

/** A terminal colour code, which every runner's log is full of. */
const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");
const TIMESTAMP = /^\d{4}-\d\d-\d\dT[\d:.]+Z\s/;

/**
 * The tests a job's log says failed, by the runners' own words: Bun's `(fail)` lines, pytest's
 * `FAILED` lines, Playwright's `✘` lines and cargo's `... FAILED` lines. In the order they first
 * appear, each once.
 */
export function failingTests(log: string): string[] {
  const found = new Set<string>();
  for (const raw of log.split("\n")) {
    const line = raw.replace(TIMESTAMP, "").replace(ANSI, "").trimEnd();
    const bun = /^\s*\(fail\) (.+?)(?: \[[\d.]+m?s\])?$/.exec(line);
    const pytest = /^FAILED (\S+::\S+)/.exec(line);
    const playwright =
      /^\s*✘\s+\d+\s+(?:\[[\w-]+\] › )?(.+?)(?: \([\d.]+(?:ms|s|m)\))?$/.exec(
        line,
      );
    const cargo = /^test (\S+) \.\.\. FAILED$/.exec(line);
    // Named as scripts/flaky-tests.ts and a Playwright flaky reporter name a test, so both write to
    // one issue: without the go a retry adds, and without a Playwright test's line and column, which
    // move with every edit to its file.
    const name = (bun?.[1] ?? pytest?.[1] ?? playwright?.[1] ?? cargo?.[1])
      ?.replace(/ \((?:attempt \d+|retry #\d+)\)$/, "")
      .replace(/^(\S+?):\d+:\d+ › /, playwright ? "$1 › " : "$&");
    if (name) found.add(name.trim());
  }
  return [...found];
}

/** The log's own error lines, for a flaky job that names no test. */
export function errorLines(log: string, limit = 8): string[] {
  const lines: string[] = [];
  for (const raw of log.split("\n")) {
    const line = raw.replace(TIMESTAMP, "").replace(ANSI, "").trim();
    const error =
      /^##\[error\](.+)$/.exec(line)?.[1] ?? /^error: (.+)$/.exec(line)?.[1];
    if (error && !error.startsWith("Process completed with exit code")) {
      if (!lines.includes(error)) lines.push(error);
    }
    if (lines.length >= limit) break;
  }
  return lines;
}

/** Text from a log, safe in an issue: no mention pings anybody, and no backtick ends a code span. */
export function quiet(text: string, max = 200): string {
  return text.replaceAll("@", "@​").replaceAll("`", "'").slice(0, max);
}

// ---------------------------------------------------------------------------------------------

/**
 * GitHub's API refused or failed a request: a rate limit, an outage. CI watch reports on CI; it is
 * not CI, so it says so in a warning and stops, green, rather than turning red for GitHub's sake.
 */
export class ApiError extends Error {}

/** `gh api`, through scripts/gh.sh beside this file: GitHub's rate limits, and a caller's reserve. */
function gh(args: string[], input?: string): string {
  // Through scripts/gh.sh. A rate limit stops the watch green at once (below) rather than holding a
  // runner for GitHub's reset, unless the caller says how long it may wait.
  const result = Bun.spawnSync([...GH, "api", ...args], {
    stdin: input === undefined ? "ignore" : new TextEncoder().encode(input),
    stdout: "pipe",
    stderr: "pipe",
    env: {
      ...process.env,
      GH_RATE_LIMIT_MAX_WAIT: process.env.GH_RATE_LIMIT_MAX_WAIT ?? "0",
    },
  });
  if (result.exitCode !== 0) {
    throw new ApiError(
      `gh api ${args.find((a) => a.startsWith("repos/")) ?? args[0]}: ${result.stderr.toString().trim()}`,
    );
  }
  return result.stdout.toString();
}

const json = <T>(args: string[]): T => JSON.parse(gh(args)) as T;

/**
 * A job's log, as plain text. Fetched rather than read through `gh api`, which refuses a body with
 * terminal escape sequences in it, and every log has them.
 */
async function jobLog(repository: string, jobId: number): Promise<string> {
  const token =
    process.env.GH_TOKEN ??
    Bun.spawnSync(["gh", "auth", "token"]).stdout.toString().trim();
  // GITHUB_API_URL is the Actions runner's own name for GitHub's API.
  const api = process.env.GITHUB_API_URL ?? "https://api.github.com";
  const response = await fetchWithRetry(
    `${api}/repos/${repository}/actions/jobs/${jobId}/logs`,
    {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
      },
    },
  );
  if (!response.ok) {
    throw new ApiError(`The log of job ${jobId}: HTTP ${response.status}`);
  }
  return response.text();
}

function jobsOf(repository: string, runId: number): Job[] {
  const jobs: Job[] = [];
  for (let page = 1; ; page++) {
    const batch = json<{ jobs: Job[] }>([
      `repos/${repository}/actions/runs/${runId}/jobs?filter=all&per_page=100&page=${page}`,
    ]).jobs;
    jobs.push(...batch);
    if (batch.length < 100) return jobs;
  }
}

export type Issue = {
  number: number;
  title: string;
  state: string;
  body?: string | null;
};

/**
 * Of the issues with this title, the one every run writes to: the oldest. Two runs that each found
 * none and opened one at the same moment both settle on the older, and the newer is closed.
 */
export function keeperOf(issues: Issue[], title: string): Issue | undefined {
  return issues
    .filter((issue) => issue.title === title)
    .sort((a, b) => a.number - b.number)[0];
}

const labelledFile = (label: string, state: string) =>
  `issues/${label}-${state}.json`;

/**
 * Every issue with this label, open or closed (or only the open ones), every page of them. In a
 * sweep's tick (scripts/ci-tick.ts), listed once a tick and kept current by `remember`.
 */
function labelled(
  repository: string,
  label: string,
  state: "all" | "open" = "all",
): Issue[] {
  const kept = readTick<Issue[]>(labelledFile(label, state));
  if (kept) return kept;
  const listed = json<Issue[][]>([
    "--paginate",
    "--slurp",
    `repos/${repository}/issues?labels=${label}&state=${state}&per_page=100`,
  ]).flat();
  writeTick(labelledFile(label, state), listed);
  return listed;
}

/** An issue as this run left it, in the tick's lists of its label, so the next run reads it so. */
function remember(label: string, issue: Issue): void {
  if (!tickDir()) return;
  for (const state of ["all", "open"] as const) {
    const kept = readTick<Issue[]>(labelledFile(label, state));
    if (!kept) continue;
    const others = kept.filter((one) => one.number !== issue.number);
    writeTick(
      labelledFile(label, state),
      state === "open" && issue.state !== "open" ? others : [...others, issue],
    );
  }
}

/** What a tick puts off to its end (`--flush`): comments by issue, records' bodies, pull requests'. */
type Pending = {
  comments: Record<string, string[]>;
  records: Record<string, string>;
  pulls: Record<string, string>;
};
const PENDING = "pending.json";
const pending = (): Pending =>
  readTick<Pending>(PENDING) ?? { comments: {}, records: {}, pulls: {} };

/**
 * Adds the comment to an issue, reopening it when it was closed. In a sweep's tick, the comment is
 * posted at the tick's end with the tick's others on the same issue, as one (`flush`).
 */
function commentOn(
  repository: string,
  issue: Issue,
  comment: string,
  label?: string,
) {
  if (issue.state === "closed") {
    gh([
      `repos/${repository}/issues/${issue.number}`,
      "--method",
      "PATCH",
      "-f",
      "state=open",
    ]);
    if (label) remember(label, { ...issue, state: "open" });
  }
  if (tickDir()) {
    const later = pending();
    later.comments[issue.number] = [
      ...(later.comments[issue.number] ?? []),
      comment,
    ];
    writeTick(PENDING, later);
    return;
  }
  gh([
    `repos/${repository}/issues/${issue.number}/comments`,
    "--method",
    "POST",
    "-f",
    `body=${comment}`,
  ]);
}

function upsertIssue(
  repository: string,
  label: string,
  title: string,
  body: string,
  comment: string,
  dryRun: boolean,
): string {
  const found = keeperOf(labelled(repository, label), title);
  if (dryRun) {
    return found
      ? `would comment on #${found.number} (${found.state}): ${title}`
      : `would open: ${title}`;
  }
  if (!found) {
    const created = json<Issue>([
      `repos/${repository}/issues`,
      "--method",
      "POST",
      "-f",
      `title=${title}`,
      "-f",
      `body=${body}\n\n${comment}`,
      "-f",
      `labels[]=${label}`,
    ]);
    remember(label, { number: created.number, title, state: "open" });
    // A sweep reads one run at a time, one sweep at a time: nothing else opens it meanwhile.
    if (tickDir()) return `opened #${created.number}: ${title}`;
    // Watched runs end close together, and each is watched by its own run of this script, so two
    // can both find no issue and both open one. The newer closes itself into the older.
    const keeper = keeperOf(labelled(repository, label), title);
    if (keeper && keeper.number !== created.number) {
      commentOn(repository, keeper, comment);
      gh([
        `repos/${repository}/issues/${created.number}/comments`,
        "--method",
        "POST",
        "-f",
        `body=Opened at the same moment as #${keeper.number}, which tracks this. Closed here.`,
      ]);
      gh([
        `repos/${repository}/issues/${created.number}`,
        "--method",
        "PATCH",
        "-f",
        "state=closed",
        "-f",
        "state_reason=not_planned",
      ]);
      return `commented on #${keeper.number}, opened at the same moment as #${created.number}: ${title}`;
    }
    return `opened #${created.number}: ${title}`;
  }
  commentOn(repository, found, comment, label);
  return `${found.state === "closed" ? "reopened" : "commented on"} #${found.number}: ${title}`;
}

const FLAKY_BODY =
  "A test that failed and then passed on the same commit, with no change to the code. Each comment below is a time it happened, with the run and the job (one sweep's times in one comment). Fix the cause and close this; it reopens if the test fails that way again.";
const FLAKY_JOB_BODY =
  "A job that failed and then passed on the same commit, with no change to the code, and whose log names no failing test: a runner, a download or a service the job waits on. Each comment below is a time it happened, with the errors from its log (one sweep's times in one comment).";
const BUDGET_BODY =
  "A CI job, or a whole run, is over its budget in .github/ci-budgets.json: its median over its last runs on main, where timings are steady, is longer than the budget. One slow run does not do that; a job that has grown slower does. A whole run over its minutes or its runner minutes (time waiting for a runner left out; a pull request's pushes held to their own median) fails the CI sweep (`ci budget` where CI watch runs on its own) until it is back under; a job over its own budget is a warning. CI watch closes this once it is back under. Make it fast again, or raise the budget in a pull request that says why.";
const COUNT_BODY =
  "A push to a pull request started more jobs than its workflow files allow (.github/ci-budgets.json, `pull request jobs`, `matrix legs` and `release legs`): a matrix known only once the run starts gave it more legs than its cap, or a release matrix more legs than the releases in the run's window. Each comment below is a run that did (one sweep's runs in one comment). Start fewer, or raise the cap in a pull request that says why.";

/** Marks CI watch's comment on a pull request, so a later run updates it rather than adding one. */
const PR_COMMENT_MARK = "<!-- ci-watch: job count -->";

/**
 * The releases in a run's window, read from its window job's log, when the budget has release
 * matrices and the window job passed. Undefined otherwise, or when the log cannot be read, with
 * why: the run is then held to the numbers under `matrix legs`.
 */
export async function runWindow(
  repository: string,
  jobs: Job[],
  file: BudgetFile,
): Promise<{ window?: ReleaseWindow; note?: string }> {
  const legs = file.limits["release legs"];
  if (!legs) return {};
  const job = jobs
    .filter((j) => j.name === legs["window job"])
    .sort((a, b) => b.run_attempt - a.run_attempt)[0];
  if (!job) return {};
  if (job.conclusion !== "success")
    return {
      note: `Its window job (${legs["window job"]}) did not pass, so its release matrices are held to the numbers under matrix legs.`,
    };
  const outputs = [...new Set(Object.values(legs.matrices))];
  let log: string;
  try {
    log = await jobLog(repository, job.id);
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    return {
      note: `Its window job's log could not be read (${quiet(error.message, 200)}), so its release matrices are held to the numbers under matrix legs.`,
    };
  }
  const window = readWindow(log, outputs);
  const missing = outputs.filter((output) => !(output in window));
  return {
    window,
    note: missing.length
      ? `Its window job printed no ${missing.join(" or ")}, so those are held to the numbers under matrix legs.`
      : `Held to its own window: ${outputs.map((o) => `${window[o]} ${o}`).join(", ")}.`,
  };
}

/** Says the job count on the pull request: one comment, kept current, never one per run. */
function commentOnPullRequest(
  repository: string,
  run: Run,
  text: string,
  dryRun: boolean,
): string {
  const numbers = (run.pull_requests ?? []).map((p) => p.number);
  if (!numbers.length)
    numbers.push(
      ...json<{ number: number }[]>([
        `repos/${repository}/commits/${run.head_sha}/pulls`,
      ]).map((p) => p.number),
    );
  if (!numbers.length)
    return "No pull request found for this run to comment on.";
  const body = `${PR_COMMENT_MARK}\n${text}`;
  return numbers
    .map((number) => {
      if (dryRun) return `would comment on pull request #${number}`;
      // In a sweep's tick, the pull request's comment says its newest run's count, once, at the end.
      if (tickDir()) {
        const later = pending();
        later.pulls[number] = body;
        writeTick(PENDING, later);
        return `will comment on pull request #${number} as the sweep ends`;
      }
      return pullRequestComment(repository, number, body);
    })
    .join("; ");
}

/** Writes CI watch's one comment on a pull request: updates it, or adds it the first time. */
function pullRequestComment(
  repository: string,
  number: number,
  body: string,
): string {
  const comments = json<{ id: number; body?: string }[][]>([
    "--paginate",
    "--slurp",
    `repos/${repository}/issues/${number}/comments?per_page=100`,
  ]).flat();
  const mine = comments.find((c) => c.body?.startsWith(PR_COMMENT_MARK));
  if (mine) {
    gh([
      `repos/${repository}/issues/comments/${mine.id}`,
      "--method",
      "PATCH",
      "-f",
      `body=${body}`,
    ]);
    return `updated the comment on pull request #${number}`;
  }
  gh([
    `repos/${repository}/issues/${number}/comments`,
    "--method",
    "POST",
    "-f",
    `body=${body}`,
  ]);
  return `commented on pull request #${number}`;
}

/** One line for the `ci budget` check: each run-level median over its budget. */
export function overRunText(workflow: string, over: Measured[]): string {
  return quiet(
    `${workflow} over budget: ${over
      .map(
        (m) =>
          `${m.job.slice(1, -1)} median ${m.median.toFixed(1)} over ${m.samples.length} runs, budget ${m.budget}`,
      )
      .join("; ")}. See the ci-budget issues and .github/ci-budgets.json.`,
    500,
  );
}

/** A measured job's median and the runs it was taken over, newest first. */
export function measuredText(m: Measured, repository: string): string {
  const rows = m.samples.map(
    (s) =>
      `- [run ${s.run}](https://github.com/${repository}/actions/runs/${s.run}), ${s.where}, ${s.at.slice(0, 16).replace("T", " ")}: ${s.minutes.toFixed(1)} minutes`,
  );
  return `Median **${m.median.toFixed(1)} minutes** over its last ${m.samples.length} runs, against a budget of ${m.budget}:\n\n${rows.join("\n")}`;
}

const RECORD_BODY =
  "Every job's recent times on main, and each whole run's minutes and runner minutes there and on pull requests, kept by CI watch (scripts/ci-watch.ts) after each run, newest first: the median of each one's last runs is what .github/ci-budgets.json holds it to. A job over its budget has an issue of its own. Leave this open: CI watch reads its times from here rather than reading every run again.";

/** The record issue's body: a table a person reads, and the ledger CI watch reads back. */
export function recordBody(
  ledger: Ledger,
  measured: Measured[],
  budgets: Budgets[string] | undefined,
): string {
  const medians = new Map(measured.map((m) => [m.job, m]));
  const rows = Object.entries(ledger.jobs)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([job, list]) => {
      const m = medians.get(job);
      const budget = allowedFor(budgets, job);
      return `| ${quiet(job, 120)} | ${m ? m.median.toFixed(1) : "–"} | ${budget ?? "–"} | ${list.map((s) => s.minutes.toFixed(1)).join(", ")} |`;
    });
  return `${RECORD_BODY}\n\n| Job | Median | Budget | Last runs, newest first |\n|---|---|---|---|\n${rows.join("\n")}\n\n${writeLedger(ledger)}`;
}

/**
 * A run's own budget file, when it has the repository's `limits`: a branch cut before they existed
 * (or with no budget file at all) has none, and its job count cannot be checked against them.
 */
export function budgetsWithLimits(root: string): BudgetFile | undefined {
  if (!existsSync(join(root, ".github/ci-budgets.json"))) return undefined;
  const file = readBudgets(root);
  return file.limits && typeof file.limits === "object" ? file : undefined;
}

/** The run's own .github, where the caller handed it over: `--tree <dir>`. */
function treeArgumentDir(): string | undefined {
  const at = process.argv.indexOf("--tree");
  const dir = at > 0 ? process.argv[at + 1] : undefined;
  return dir && existsSync(dir) ? dir : undefined;
}

/** At most this many stale issues closed in one run, two requests each. */
const CLOSES_PER_RUN = 5;

function closeIssue(
  repository: string,
  issue: Issue,
  comment: string,
  dryRun: boolean,
): string {
  if (dryRun) return `would close #${issue.number}: ${issue.title}`;
  gh([
    `repos/${repository}/issues/${issue.number}/comments`,
    "--method",
    "POST",
    "-f",
    `body=${comment}`,
  ]);
  gh([
    `repos/${repository}/issues/${issue.number}`,
    "--method",
    "PATCH",
    "-f",
    "state=closed",
    "-f",
    "state_reason=completed",
  ]);
  remember("ci-budget", { ...issue, state: "closed" });
  return `closed #${issue.number}: ${issue.title}`;
}

/**
 * A sweep's tick, read up front (`--prefetch <file>`, a JSON list of scripts/ci-tick.ts's
 * PrefetchRun): every run's jobs, and the notes of those asked, in GraphQL queries of many runs.
 */
function prefetchMain(file: string): void {
  const runs = JSON.parse(readFileSync(file, "utf8")) as PrefetchRun[];
  const { queries, runs: held } = prefetch(runs, (query, ids) => {
    const answer = JSON.parse(
      gh(
        ["graphql", "--input", "-"],
        JSON.stringify({ query, variables: { ids } }),
      ),
    ) as { data?: { nodes: never[] } };
    if (!answer.data) throw new ApiError("GraphQL answered no data.");
    return answer.data;
  });
  console.log(
    `Read up front in ${queries} GraphQL quer${queries === 1 ? "y" : "ies"}: the jobs of ${held} of ${runs.length} run(s).`,
  );
}

/**
 * The end of a sweep's tick (`--flush`): what its runs put off, written once each. Every issue's
 * comments as one, each workflow's record once, each pull request's job-count comment once. A
 * request GitHub refuses is said and the rest still written.
 */
function flushMain(dryRun: boolean): void {
  const repository = process.env.GITHUB_REPOSITORY ?? "";
  const later = pending();
  const said: string[] = [];
  const attempt = (what: string, write: () => string | undefined) => {
    try {
      const line = write();
      if (line) said.push(line);
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      console.log(
        `::warning title=CI watch::${quiet(`${what} not written: ${error.message}`, 400)}`,
      );
    }
  };
  for (const [number, body] of Object.entries(later.records))
    attempt(`The record #${number}`, () => {
      if (dryRun) return `would update the record #${number}`;
      gh([
        `repos/${repository}/issues/${number}`,
        "--method",
        "PATCH",
        "-f",
        `body=${body}`,
      ]);
      return `updated the record #${number}`;
    });
  for (const [number, comments] of Object.entries(later.comments))
    attempt(`The comment on #${number}`, () => {
      if (dryRun) return `would comment on #${number}`;
      gh([
        `repos/${repository}/issues/${number}/comments`,
        "--method",
        "POST",
        "-f",
        `body=${comments.join("\n\n")}`,
      ]);
      return `commented on #${number} (${comments.length} run(s))`;
    });
  for (const [number, body] of Object.entries(later.pulls))
    attempt(`The comment on pull request #${number}`, () =>
      dryRun
        ? `would comment on pull request #${number}`
        : pullRequestComment(repository, Number(number), body),
    );
  writeTick(PENDING, { comments: {}, records: {}, pulls: {} });
  console.log(
    said.length
      ? `As the sweep ends: ${said.join("; ")}.`
      : "As the sweep ends: nothing put off to write.",
  );
}

async function main() {
  const dryRun = process.argv.includes("--dry-run");
  const repository = process.env.GITHUB_REPOSITORY ?? "";
  if (!repository) {
    console.error("GITHUB_REPOSITORY is not set.");
    process.exit(2);
  }
  // A sweep's tick (scripts/ci-tick.ts): its runs read up front, or what they put off, written.
  const prefetchArgument = process.argv.indexOf("--prefetch");
  if (prefetchArgument > 0) {
    prefetchMain(process.argv[prefetchArgument + 1] ?? "");
    return;
  }
  if (process.argv.includes("--flush")) {
    flushMain(dryRun);
    return;
  }
  const runArgument = process.argv.indexOf("--run");
  const event =
    runArgument > 0
      ? undefined
      : (JSON.parse(
          readFileSync(process.env.GITHUB_EVENT_PATH ?? "", "utf8"),
        ) as { workflow_run: Run; earlier_failed_runs?: Run[] });
  const run: Run = event
    ? event.workflow_run
    : json<Run>([
        `repos/${repository}/actions/runs/${process.argv[runArgument + 1]}`,
      ]);
  const summary: string[] = [
    `### ${run.name} run ${run.id}, attempt ${run.run_attempt}`,
  ];
  const say = (line: string) => {
    console.log(line);
    summary.push(`- ${line}`);
  };
  let failed = false;
  /** The whole run over its minutes or its runner minutes, by its median: fails `ci budget`. */
  const overRun: Measured[] = [];
  /** Whether this run's workflow was measured against its budgets, so its verdict is current. */
  let measuredBudgets = false;

  if (run.head_repository && run.head_repository.full_name !== repository) {
    say("A run from a fork: left alone.");
  } else {
    const file = readBudgets(ROOT);
    const budgets = watchedBudgets(file);
    const held = budgets[run.name];
    /** Whether this run's times go in the record: a timed run of a workflow held to them. */
    const recorded =
      held !== undefined &&
      timed(run) &&
      (run.event !== "pull_request" || held["pull requests"] !== undefined);
    // The run's jobs as the sweep's tick read them up front (scripts/ci-tick.ts), unless the whole
    // run's time is taken from them: that leaves each job's wait for a runner out, from its
    // `created_at`, which GraphQL's check runs do not have. Then, and outside a tick, by REST.
    const wholeRun =
      recorded && run.conclusion === "success" && run.run_attempt === 1;
    const guardRun =
      run.name === "Guards on main's tip" && run.event === "pull_request";
    const jobs =
      (wholeRun || guardRun
        ? undefined
        : prefetched(run.id, run.run_attempt)?.jobs) ??
      jobsOf(repository, run.id);
    const latest = run.run_attempt;
    const where = `[run ${run.id}, attempt ${latest}](${run.html_url}/attempts/${latest}) on ${run.event === "pull_request" ? "a pull request" : run.head_branch}, commit ${run.head_sha.slice(0, 10)}`;

    // Flakes count only on a run that ended green: the commit passes, so what failed before was
    // not the code.
    if (run.conclusion === "success") {
      const flaky = flakyInRun(jobs, latest);
      // The CI sweep hands over the failed runs of this commit it already listed
      // (`earlier_failed_runs`, scripts/ci-sweep.ts); a `workflow_run` event, or --run, has none.
      const earlierRuns = (
        event?.earlier_failed_runs ??
        json<{ workflow_runs: Run[] }>([
          `repos/${repository}/actions/workflows/${run.workflow_id}/runs?head_sha=${run.head_sha}&status=failure&per_page=20`,
        ]).workflow_runs
      ).filter((r) => r.id !== run.id && isNewer(run, r) && sameCode(run, r));
      const current = jobs.filter((j) => j.run_attempt === latest);
      flaky.push(
        ...flakyAcrossRuns(
          current,
          earlierRuns.map(
            (r) =>
              (guardRun ? undefined : prefetched(r.id, r.run_attempt)?.jobs) ??
              jobsOf(repository, r.id),
          ),
        ).filter((j) => !flaky.some((f) => f.name === j.name)),
      );
      for (const job of flaky) {
        const log = await jobLog(repository, job.id);
        const tests = failingTests(log);
        const failedAt = `https://github.com/${repository}/actions/runs/${run.id}/job/${job.id}`;
        if (oneOutage(tests)) {
          // One outage, filed once as the job's: never an issue for each test it took down.
          say(
            upsertIssue(
              repository,
              "flaky-test",
              `Flaky job: ${run.name} / ${quiet(jobKey(job.name), 150)}`,
              FLAKY_JOB_BODY,
              `[Failed](${failedAt}) with ${tests.length} tests failing at once, then passed: ${where}. That many at once is one cause, not ${tests.length} flaky tests; the first: ${tests
                .slice(0, 3)
                .map((t) => quiet(t, 120))
                .join("; ")}.`,
              dryRun,
            ),
          );
        } else if (tests.length) {
          for (const test of tests) {
            say(
              upsertIssue(
                repository,
                "flaky-test",
                `Flaky test: ${quiet(test, 180)}`,
                FLAKY_BODY,
                `Failed in [${quiet(job.name)}](${failedAt}), then passed: ${where}.`,
                dryRun,
              ),
            );
          }
        } else {
          const errors = errorLines(log).map((e) => `    ${quiet(e, 300)}`);
          say(
            upsertIssue(
              repository,
              "flaky-test",
              `Flaky job: ${run.name} / ${quiet(jobKey(job.name), 150)}`,
              FLAKY_JOB_BODY,
              `[Failed](${failedAt}), then passed: ${where}.\n\n${errors.join("\n") || "    (no error lines in the log)"}`,
              dryRun,
            ),
          );
        }
      }
      if (!flaky.length) say("No job failed and then passed on this commit.");
    }

    // Times, on a timed run: each job's median over its recent steady runs, and the whole run's
    // minutes and runner minutes over its recent runs of the same kind (main, pull
    // requests), from the workflow's record issue with this run added. Requests: the open ci-budget
    // issues, the record's update, and only when something changes, an issue opened or a few closed.
    // A pull request's run only where its workflow holds pull requests to a budget: each costs two
    // requests more (the open ci-budget issues, the record's update).
    if (recorded) {
      // What this run was held to, from its own commit's .github (a pull request's, as the sweep
      // hands it over; else fetched by commit, as data), and what main holds it to today. Each
      // budget counts only the runs held to what it holds them to now: never a run from before its
      // last change, or its job's (scripts/ci-budget.ts counted). On 11 December 2026 #3545 halved
      // the test shards and lowered their budget from 7 to 3, and the sweep failed on the four runs
      // from before it (6.3 to 6.9 minutes a shard) while the first run after took 2.1.
      const ownRoot = treeArgumentDir() ?? treeAt(ROOT, run.head_sha);
      const own: Tree | undefined = ownRoot ? readTree(ownRoot) : undefined;
      if (!own)
        say(
          `Commit ${run.head_sha.slice(0, 10)}'s .github could not be read: this run's times are not counted.`,
        );
      const current = readTree(ROOT);
      const open = labelled(repository, "ci-budget", "open");
      const recordTitle = `CI budget record: ${run.name}`;
      const record = keeperOf(open, recordTitle);
      const ledger: Ledger = fold(
        readLedger(record?.body),
        run,
        jobs,
        own,
        current,
      );
      const measured = measureLedger(run.name, ledger, budgets, current);
      measuredBudgets = true;
      const body = recordBody(ledger, measured, budgets[run.name]);
      if (dryRun) say(`would update the record: ${recordTitle}`);
      else if (record && tickDir()) {
        // In a sweep's tick, written once at its end with every run it read (`--flush`); the next
        // run of the tick folds itself into this one's.
        const later = pending();
        later.records[record.number] = body;
        writeTick(PENDING, later);
        remember("ci-budget", { ...record, body });
      } else if (record)
        gh([
          `repos/${repository}/issues/${record.number}`,
          "--method",
          "PATCH",
          "-f",
          `body=${body}`,
        ]);
      else {
        const created = json<Issue>([
          `repos/${repository}/issues`,
          "--method",
          "POST",
          "-f",
          `title=${recordTitle}`,
          "-f",
          `body=${body}`,
          "-f",
          "labels[]=ci-budget",
        ]);
        remember("ci-budget", {
          number: created.number,
          title: recordTitle,
          state: "open",
          body,
        });
      }
      const recordLink = record
        ? ` Every job's recent times: #${record.number}.`
        : "";

      const over = overBudget(measured);
      const prefix = `CI over budget: ${run.name} / `;
      for (const m of over) {
        const title = `${prefix}${m.job}`;
        // Over and already open: nothing to say on every run; the record keeps its times current.
        const already = keeperOf(open, title);
        const filed = already
          ? `still over, #${already.number}: ${title}`
          : upsertIssue(
              repository,
              "ci-budget",
              title,
              `${BUDGET_BODY}${recordLink}\n\n${measuredText(m, repository)}`,
              `Over budget: median ${m.median.toFixed(1)} minutes over its last ${m.samples.length} runs, against ${m.budget}. Latest: ${where}.`,
              dryRun,
            );
        say(
          `${filed} (median ${m.median.toFixed(1)} minutes over ${m.samples.length} runs, budget ${m.budget})`,
        );
        // A whole run over its minutes or its runner minutes fails the `ci budget` check
        // (scripts/ci-sweep.ts), by its median, so one slow run or a queue for runners never does. A job
        // over its own budget is the reason a run is, and is reported: its issue says which.
        if (runLevel(m.job)) overRun.push(m);
        else
          console.log(
            `::warning title=CI over budget::${quiet(`${run.name} / ${m.job}: median ${m.median.toFixed(1)} minutes, budget ${m.budget}`, 300)}`,
          );
      }
      // Every other open issue of this workflow's: its job is back under budget, or, once the
      // record has seen enough runs, never runs where times are held (a pull request's own job).
      const overTitles = new Set(over.map((m) => `${prefix}${m.job}`));
      const measuredUnder = new Map(
        measured
          .filter((m) => !overTitles.has(`${prefix}${m.job}`))
          .map((m) => [`${prefix}${m.job}`, m]),
      );
      const stale = open.filter((issue) => {
        if (!issue.title.startsWith(prefix) || overTitles.has(issue.title))
          return false;
        if (measuredUnder.has(issue.title)) return true;
        return (
          warm(ledger) && !(issue.title.slice(prefix.length) in ledger.jobs)
        );
      });
      for (const issue of stale.slice(0, CLOSES_PER_RUN)) {
        const under = measuredUnder.get(issue.title);
        say(
          closeIssue(
            repository,
            issue,
            under
              ? `Back under budget: median ${under.median.toFixed(1)} minutes over its last ${under.samples.length} runs, against ${under.budget}. Latest: ${where}.`
              : `Not over budget on main: this job does not run there, and budgets are held to the median of a job's last ${WINDOW} runs there, not to one run. Latest: ${where}.`,
            dryRun,
          ),
        );
      }
      if (!over.length)
        say(
          `Every job and the whole run within budget, over their last ${WINDOW} runs since their budget or their job last changed.`,
        );
    }

    // The job count, on a pull request's run: no more than its workflow files allow a push.
    if (run.event === "pull_request") {
      const tree = treeArgumentDir() ?? ROOT;
      const treeBudgets = budgetsWithLimits(tree);
      const ran = started(jobs);
      // The window job's log is read only when it could change the verdict: a run that started no
      // more jobs than its files allow with no release leg at all is within whatever its window
      // says (a release matrix counts min(releases, ceiling) legs, never fewer than none).
      const fewest = treeBudgets
        ? total(
            pullRequestJobs(
              join(tree, ".github/workflows"),
              repository,
              treeBudgets,
              Object.fromEntries(
                Object.values(
                  treeBudgets.limits["release legs"]?.matrices ?? {},
                ).map((output) => [output, 0]),
              ),
            ),
            run.name,
          )
        : 0;
      const { window, note } =
        treeBudgets && !(ran <= fewest)
          ? await runWindow(repository, jobs, treeBudgets)
          : {};
      if (note) say(note);
      const count = treeBudgets
        ? pullRequestJobs(
            join(tree, ".github/workflows"),
            repository,
            treeBudgets,
            window,
          )
        : undefined;
      const most = count ? total(count, run.name) : 0;
      if (!count) {
        say(
          "This pull request's branch has no budget limits in its .github/ci-budgets.json (it predates them), so its job count is not checked.",
        );
      } else if (most > 0 && ran > most) {
        const over = `${ran} jobs started, against the ${most} its workflow files allow one push to a pull request: ${where}.`;
        const issue = upsertIssue(
          repository,
          "ci-budget",
          `CI job count over budget: ${run.name}`,
          COUNT_BODY,
          over,
          dryRun,
        );
        say(issue);
        // The default branch's policy, never the pull request's own: a branch cannot excuse itself.
        const mode =
          budgetsWithLimits(ROOT)?.limits["job count over budget"] ?? "fail";
        if (mode === "report") {
          // Reported, not failed: in this repository CI watch's result shows on main's newest
          // commit, so failing it would mark main red for a pull request's run.
          const number = /#(\d+)/.exec(issue)?.[1];
          say(
            commentOnPullRequest(
              repository,
              run,
              `**CI job count over budget: ${run.name}.** ${over}${number ? ` Tracked in #${number}.` : ""}\n\nA matrix known only once the run starts gave this run more legs than .github/ci-budgets.json allows (\`matrix legs\`, \`release legs\`). Start fewer, or raise the cap in this pull request and say why.`,
              dryRun,
            ),
          );
          console.log(
            `::warning title=CI job count over budget::${quiet(`${run.name}: ${ran} jobs started, budget ${most}`, 300)}`,
          );
        } else failed = true;
      } else {
        say(
          `${ran} jobs started, within the ${most} a push to a pull request may start.`,
        );
      }
    }
  }
  // Read by the CI sweep, which fails with it (scripts/ci-sweep.ts), and by another repository's
  // `ci budget` job (.github/actions/ci-watch). Empty once measured and within budget, so a sweep
  // that read an earlier run over budget and then this one takes this one's word: the newest.
  const verdict = overRun.length ? overRunText(run.name, overRun) : "";
  if (verdict) say(verdict);
  if ((verdict || measuredBudgets) && process.env.GITHUB_OUTPUT)
    appendFileSync(process.env.GITHUB_OUTPUT, `over_budget=${verdict}\n`);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary.join("\n")}\n`);
  }
  if (failed) {
    console.error(
      "Over budget: see the ci-budget issues above, and .github/ci-budgets.json.",
    );
    process.exit(1);
  }
}

if (import.meta.main) {
  try {
    await main();
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    console.log(
      `::warning title=CI watch stopped::GitHub's API did not answer, so this run checked nothing more: ${quiet(error.message, 300)}`,
    );
    process.exit(0);
  }
}
