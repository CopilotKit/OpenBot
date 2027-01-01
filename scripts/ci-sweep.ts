#!/usr/bin/env bun
/**
 * CI's housekeeping, on a timer (.github/workflows/ci-sweep.yml), rather than one workflow run per
 * event: CI watch, Flaky tests and Contributor CI used to start a run of their own on every run of
 * CI and Desktop (two thirds of the repository's runs in a week of December 2026), each waiting for
 * a runner like CI itself. Every tick, this reads the runs of CI and Desktop that completed since
 * the last tick, and for each one, once:
 *
 * - CI WATCH (scripts/ci-watch.ts), exactly as the `workflow_run` event ran it: the run is handed
 *   to it as the event's `workflow_run`, and a run from this repository has its own commit's
 *   .github read as data (`--tree`), never run: a pull request's job count is held to it, and each
 *   budget counts only the runs held to what it holds them to today. Only a run that can show it a
 *   flake or a budget breach is handed over (`watchFor`, decided from the tick's own listing with no
 *   request); the rest are counted in the tick's summary and left. Runs from forks are left alone.
 * - FLAKY TESTS (scripts/flaky-tests-watch.ts) on a run of a push (main): the notes its test steps
 *   left.
 *
 * Then, after every run is read, it fails when any run's workflow was over its run-level budget
 * (`::error title=CI over budget::`, the line CI watch's `ci budget` job failed with) or CI watch
 * failed on a run (a pull request's job count over budget).
 *
 * EXACTLY ONCE. A tick reads the runs whose latest attempt completed (`updated_at`) in
 * [where the previous tick stopped, when this tick started). Where a tick stopped is its own
 * notice, `CI sweep window: Swept to <time>.`, read back through the API from the tick before;
 * none found (the first tick, or a tick that crashed before saying), the window is the last
 * FIRST_WINDOW_MINUTES. Windows meet without overlapping, so a run is read once, and a re-run's new
 * attempt once more, as `workflow_run` fired once per completed attempt. A run is keyed by its id
 * and attempt, so a run listed twice is read once.
 *
 * The Actions token's requests are shared by every workflow in the repository: before each run it
 * checks what is left this hour (`rate_limit`, which costs none), and when what the run may take
 * would leave less than RESERVE_PERCENT of the hour's limit (scripts/fetch-retry.ts: the one rule
 * Flaky tests and scripts/gh.sh keep too), it stops, green, and says where it stopped, so the next
 * tick starts there and nothing is lost or read twice. A run whose CI watch met the reserve or a
 * rate limit (GH_LIMITED_FILE, scripts/gh.sh) is the last of the tick the same way. It never waits
 * for a rate limit: the next tick is ten minutes away, and a check people wait on needs the hour
 * more.
 *
 * As each tick starts and ends it says the token's REST and GraphQL counts (`rate_limit`, free), so
 * what the hour really spent can be read from its runs.
 *
 * CI watch is handed each run as its event, with the failed runs of the same workflow and commit
 * this tick already listed (`earlier_failed_runs`), so it reads neither the run nor that list again.
 * And every process of the tick shares one tick (scripts/ci-tick.ts, CI_WATCH_TICK): the runs' jobs
 * and test notes read up front in GraphQL (`ci-watch.ts --prefetch`), each label's issues listed
 * once, and each record and each issue's comments written once as the tick ends (`--flush`).
 *
 * Env: GITHUB_REPOSITORY, GITHUB_RUN_ID (this tick's run), GH_TOKEN (actions: read, checks: read,
 * issues: write, pull-requests: read). `--run <id>` reads that one run and no window; `--dry-run`
 * says what it would do and does nothing.
 */
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ciRoot,
  type Run,
  readBudgets,
  steady,
  treeAt,
  watchedBudgets,
} from "./ci-budget";
import type { PrefetchRun } from "./ci-tick";
import {
  belowReserve,
  fetchWithRetry,
  type Quota,
  RESERVE_PERCENT,
  reserveText,
} from "./fetch-retry";
import {
  type Carried,
  carriedFrom,
  carriedText,
  perRunOf,
  spendOf,
} from "./api-spend";
import { type FinishedRun, GitHub, watchRun } from "./flaky-tests-watch";
import { isNewer, newerFirst } from "./run-order";

/** This workflow's file, whose earlier runs say where they stopped. */
export const SWEEP_WORKFLOW = "ci-sweep.yml";

/** The workflows swept. */
export const WATCHED = ["ci.yml", "desktop.yml"];

/** The jobs that run tests, whose "Flaky tests" notes are read: CI's, and Desktop's Rust tests. */
export const FLAKY_JOBS =
  /^(tests \(|app \(real browser|API spec$|startup \(|compose config$|python harness(es$| \()|live \(|app \/ app \()/;

/** The notice each tick leaves, and the next tick reads. */
export const NOTE_TITLE = "CI sweep window";

/** The window of a tick that finds no earlier tick's notice. */
export const FIRST_WINDOW_MINUTES = 30;

/** The longest window: after a day without ticks, older runs are left. */
export const LONGEST_WINDOW_HOURS = 24;

/** How long before it completes a run may have been created and still be found (a late re-run). */
export const RUN_HOURS = 6;

/** The requests one run may take: CI watch's few, a flaky job's logs, Flaky tests' at most 25. */
export const REQUESTS_PER_RUN = 40;

/** How many earlier ticks are looked at for a notice. */
const EARLIER_TICKS = 6;

/** A run as the Actions API lists it: what CI watch and Flaky tests read, and when it completed. */
export type SweptRun = Run &
  FinishedRun & {
    status: string;
    updated_at: string;
    run_started_at?: string;
    /** The workflow's file, `.github/workflows/ci.yml`. */
    path?: string;
    /** Its check suite, as GraphQL names it: what the tick reads its jobs by (scripts/ci-tick.ts). */
    check_suite_node_id?: string;
  };

/** What CI watch can find in a repository's runs, from its budgets and workflow files. */
export type Holds = {
  /** The workflows, by name, that hold a pull request's run to a budget (`pull requests`). */
  pullRequests: Set<string>;
  /**
   * The workflow files whose job count is known only once the run starts: those with a matrix
   * under `matrix legs` or `release legs`, and every workflow that calls one.
   */
  varying: Set<string>;
};

export function holdsOf(root: string): Holds {
  const file = readBudgets(root);
  const pullRequests = new Set(
    Object.entries(watchedBudgets(file))
      .filter(([, budget]) => budget["pull requests"] !== undefined)
      .map(([name]) => name),
  );
  const varying = new Set(
    [
      ...Object.keys(file.limits?.["matrix legs"] ?? {}),
      ...Object.keys(file.limits?.["release legs"]?.matrices ?? {}),
    ].map((where) => where.split("/")[0] as string),
  );
  // ci-reads: .github/workflows/**
  const directory = join(root, ".github/workflows");
  const calls = new Map(
    (existsSync(directory) ? readdirSync(directory) : [])
      .filter((name) => /\.ya?ml$/.test(name))
      .map((name) => {
        const workflow = Bun.YAML.parse(
          readFileSync(join(directory, name), "utf8"),
        ) as { jobs?: Record<string, { uses?: string }> } | null;
        const called = Object.values(workflow?.jobs ?? {}).flatMap((job) => {
          const local = /^[.$]\/\.github\/workflows\/(.+)$/.exec(
            job?.uses ?? "",
          );
          return local ? [local[1] as string] : [];
        });
        return [name, called] as const;
      }),
  );
  for (let grew = true; grew; ) {
    grew = false;
    for (const [name, called] of calls)
      if (!varying.has(name) && called.some((one) => varying.has(one))) {
        varying.add(name);
        grew = true;
      }
  }
  return { pullRequests, varying };
}

/**
 * Why CI watch reads a run, decided from the tick's own listing with no request of its own, or
 * undefined when the run can show neither a flake nor a budget breach:
 * - a flake: it ended green, and it is a re-run, or the listing has an earlier failed run of its
 *   workflow on its commit;
 * - a budget: a timed run on main (each job's median, the whole run's); a pull request's run of a
 *   workflow that holds pull requests to a budget; or a pull request's run whose job count is known
 *   only once it starts.
 * A run from a fork is left alone, as CI watch leaves it.
 */
export function watchFor(
  run: SweptRun,
  listed: SweptRun[],
  holds: Holds,
  repository: string,
): "flake" | "budget" | undefined {
  if (run.head_repository && run.head_repository.full_name !== repository)
    return undefined;
  if (
    run.conclusion === "success" &&
    (run.run_attempt > 1 || earlierFailed(run, listed).length > 0)
  )
    return "flake";
  if (steady(run)) return "budget";
  if (run.event !== "pull_request") return undefined;
  const file = run.path?.split("/").pop();
  if (
    holds.pullRequests.has(run.name) ||
    file === undefined ||
    holds.varying.has(file)
  )
    return "budget";
  return undefined;
}

export type Annotation = { title: string | null; message: string };

/** The time a tick's notice says it swept up to, or undefined. */
export function sweptTo(annotations: Annotation[]): string | undefined {
  for (const annotation of annotations) {
    if (annotation.title !== NOTE_TITLE) continue;
    const at = /^Swept to ([^\s;]+?)\.?(?:;.*)?$/.exec(
      annotation.message.trim(),
    )?.[1];
    if (at && !Number.isNaN(Date.parse(at))) return at;
  }
  return undefined;
}

/** The token's counts the tick before left in its notice (scripts/api-spend.ts), or undefined. */
export function carriedIn(annotations: Annotation[]): Carried | undefined {
  for (const annotation of annotations)
    if (annotation.title === NOTE_TITLE) return carriedFrom(annotation.message);
  return undefined;
}

/** The notice a tick leaves: where the next one starts, and the token's count as it ended. */
export function noteFor(to: string, count?: Carried): string {
  return `::notice title=${NOTE_TITLE}::Swept to ${to}${count ? `; ${carriedText(count)}` : ""}.`;
}

export type Window = { from: string; to: string };

/**
 * This tick's window: from where the previous tick stopped (or FIRST_WINDOW_MINUTES back), to when
 * this one started. Never longer than LONGEST_WINDOW_HOURS, never backwards.
 */
export function windowOf(started: string, previous?: string): Window {
  const to = Date.parse(started);
  const earliest = to - LONGEST_WINDOW_HOURS * 3_600_000;
  const from = previous
    ? Math.min(Math.max(Date.parse(previous), earliest), to)
    : to - FIRST_WINDOW_MINUTES * 60_000;
  return { from: iso(from), to: iso(to) };
}

const iso = (ms: number) => new Date(ms).toISOString().replace(".000Z", "Z");

/**
 * The runs to read this tick: completed in the window, each attempt once, oldest completion first
 * (ties by id), so a tick that stops early stops at a time.
 */
export function due(runs: SweptRun[], window: Window): SweptRun[] {
  const from = Date.parse(window.from);
  const to = Date.parse(window.to);
  const seen = new Map<string, SweptRun>();
  for (const run of runs) {
    if (run.status !== "completed") continue;
    const at = Date.parse(run.updated_at);
    if (!(at >= from && at < to)) continue;
    seen.set(`${run.id}/${run.run_attempt}`, run);
  }
  return [...seen.values()].sort(
    (a, b) =>
      Date.parse(a.updated_at) - Date.parse(b.updated_at) || a.id - b.id,
  );
}

/** Flaky tests reads a push's runs (main's); a pull request's own change may be what fails. */
export function flakyWatched(run: SweptRun): boolean {
  return run.event === "push";
}

/**
 * One line per workflow over its run-level budget: the newest run's verdict for each, read oldest
 * first. A later run within budget (an empty verdict) clears an earlier one's: on 11 December 2026
 * one tick read a run over (median 133.7, budget 125), then runs that brought the median back under
 * and closed the issue, and still failed on the first run's word.
 */
export function verdicts(found: { workflow: string; verdict: string }[]) {
  const by = new Map<string, string>();
  for (const { workflow, verdict } of found) by.set(workflow, verdict);
  return [...by.values()].filter(Boolean);
}

// ---------------------------------------------------------------------------------------------

/** GitHub's API refused or failed a request. */
class ApiError extends Error {}

function api() {
  const token =
    process.env.GH_TOKEN ||
    Bun.spawnSync(["gh", "auth", "token"]).stdout.toString().trim();
  const base = (process.env.GITHUB_API_URL || "https://api.github.com").replace(
    /\/+$/,
    "",
  );
  const get = async <T>(path: string): Promise<T> => {
    const response = await fetchWithRetry(
      `${base}/${path}`,
      {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github+json",
        },
      },
      // A sweep never waits out a rate limit: it stops, and the next tick takes up its window.
      { maxRateLimitWaitMs: 0 },
    );
    if (!response.ok)
      throw new ApiError(`GET ${path}: HTTP ${response.status}`);
    return (await response.json()) as T;
  };
  /** The hour's count; reading it costs none (https://docs.github.com/en/rest/rate-limit). */
  const left = async (): Promise<Quota> =>
    (await get<{ resources: { core: Quota } }>("rate_limit")).resources.core;
  /** The REST and GraphQL counts, from the same free read. */
  const counts = async () =>
    (await get<{ resources: Record<string, Partial<Count>> }>("rate_limit"))
      .resources;
  return { token, base, get, left, counts };
}

type Count = { limit: number; used: number; remaining: number; reset: number };

/** One line of the token's counts, so a tick's runs show what the hour really spent. */
export function countsText(resources: Record<string, Partial<Count>>): string {
  const one = (name: string, label: string) => {
    const count = resources[name];
    if (!count) return `${label} not given`;
    const reset =
      count.reset === undefined
        ? "?"
        : new Date(count.reset * 1000).toISOString().replace(".000Z", "Z");
    return `${label} ${count.used ?? "?"} used of ${count.limit ?? "?"}, ${count.remaining ?? "?"} left, resets ${reset}`;
  };
  return `${one("core", "REST")}; ${one("graphql", "GraphQL")}`;
}

/** Under the reserve once a group of runs takes what it may: stop before them. */
export function stopBefore(quota: Quota, runs: number): boolean {
  return belowReserve({
    ...quota,
    remaining: quota.remaining - REQUESTS_PER_RUN * runs,
  });
}

/** The failed runs of a run's workflow and commit, created before it, from this tick's list. */
export function earlierFailed(run: SweptRun, listed: SweptRun[]): SweptRun[] {
  return listed.filter(
    (r) =>
      r.id !== run.id &&
      r.workflow_id === run.workflow_id &&
      r.head_sha === run.head_sha &&
      r.conclusion === "failure" &&
      isNewer(run, r),
  );
}

/** A run as the tick reads it up front (scripts/ci-tick.ts): by its check suite. */
export function prefetchOf(run: SweptRun): PrefetchRun {
  return {
    id: run.id,
    run_attempt: run.run_attempt,
    check_suite_node_id: run.check_suite_node_id,
  };
}

/** Where the tick before this one stopped, from its notice. */
async function previousStop(
  get: ReturnType<typeof api>["get"],
  repository: string,
  own: SweptRun,
  ticks: SweptRun[],
): Promise<{ at: string; carried?: Carried } | undefined> {
  const earlier = ticks
    .filter((tick) => tick.id !== own.id && isNewer(own, tick))
    .sort(newerFirst)
    .slice(0, EARLIER_TICKS);
  for (const tick of earlier) {
    const { jobs } = await get<{ jobs: { id: number }[] }>(
      `repos/${repository}/actions/runs/${tick.id}/jobs?per_page=10`,
    );
    for (const job of jobs) {
      const annotations = await get<Annotation[]>(
        `repos/${repository}/check-runs/${job.id}/annotations?per_page=50`,
      );
      const at = sweptTo(annotations);
      if (at) return { at, carried: carriedIn(annotations) };
    }
  }
  return undefined;
}

/** The workflow file of every run created since `since`, for the tick's spend report. */
async function createdSince(
  get: ReturnType<typeof api>["get"],
  repository: string,
  since: string,
): Promise<string[]> {
  const paths: string[] = [];
  for (let page = 1; page <= 20; page++) {
    const { workflow_runs } = await get<{
      workflow_runs: { path?: string; name?: string }[];
    }>(
      `repos/${repository}/actions/runs?created=%3E%3D${since}&per_page=100&page=${page}`,
    );
    paths.push(...workflow_runs.map((run) => run.path ?? run.name ?? "?"));
    if (workflow_runs.length < 100) break;
  }
  return paths;
}

/** Every completed run of the watched workflows created since `since`. */
async function completedSince(
  get: ReturnType<typeof api>["get"],
  repository: string,
  since: string,
): Promise<SweptRun[]> {
  const runs: SweptRun[] = [];
  for (const file of WATCHED) {
    for (let page = 1; page <= 20; page++) {
      const { workflow_runs } = await get<{ workflow_runs: SweptRun[] }>(
        `repos/${repository}/actions/workflows/${file}/runs?status=completed&created=%3E%3D${since}&per_page=100&page=${page}`,
      );
      runs.push(...workflow_runs);
      if (workflow_runs.length < 100) break;
    }
  }
  return runs;
}

async function main() {
  const dryRun = process.argv.includes("--dry-run");
  const repository = process.env.GITHUB_REPOSITORY ?? "";
  if (!repository) {
    console.error("GITHUB_REPOSITORY is not set.");
    process.exit(2);
  }
  const root = ciRoot();
  const { token, base, get, left, counts } = api();
  const work = mkdtempSync(join(tmpdir(), "ci-sweep-"));
  const said: string[] = [];
  const say = (line: string) => {
    console.log(line);
    said.push(`- ${line}`);
  };
  // The token's counts, read free (https://docs.github.com/en/rest/rate-limit), as the tick starts
  // and as it ends: what the hour really spent, read from the runs.
  const sayCounts = async (when: string) => {
    try {
      const resources = await counts();
      say(`GitHub API ${when}: ${countsText(resources)}.`);
      return resources;
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      say(`GitHub API ${when}: not read (${error.message}).`);
      return undefined;
    }
  };
  await sayCounts("as this tick starts");
  const holds = holdsOf(root);

  const runArgument = process.argv.indexOf("--run");
  let runs: SweptRun[];
  /** Every run this tick listed, for each run's earlier failed runs. */
  let listed: SweptRun[] | undefined;
  let window: Window | undefined;
  /** The token's count the tick before ended with. */
  let carried: Carried | undefined;
  if (runArgument > 0) {
    runs = [
      await get<SweptRun>(
        `repos/${repository}/actions/runs/${process.argv[runArgument + 1]}`,
      ),
    ];
  } else {
    const ownId = Number(process.env.GITHUB_RUN_ID);
    const ticks = (
      await get<{ workflow_runs: SweptRun[] }>(
        `repos/${repository}/actions/workflows/${SWEEP_WORKFLOW}/runs?per_page=20`,
      )
    ).workflow_runs;
    const own =
      ticks.find((tick) => tick.id === ownId) ??
      (await get<SweptRun>(`repos/${repository}/actions/runs/${ownId}`));
    const previous = await previousStop(get, repository, own, ticks);
    carried = previous?.carried;
    window = windowOf(own.run_started_at ?? own.created_at, previous?.at);
    const since = iso(Date.parse(window.from) - RUN_HOURS * 3_600_000);
    listed = await completedSince(get, repository, since);
    runs = due(listed, window);
    say(
      `Window ${window.from} to ${window.to}${previous ? "" : ` (no earlier tick said where it stopped: the last ${FIRST_WINDOW_MINUTES} minutes)`}: ${runs.length} completed run(s) of CI and Desktop.`,
    );
  }

  // One tick's reads and writes, shared by every CI watch and Flaky tests it starts
  // (scripts/ci-tick.ts): the runs' jobs and test notes read up front in a few GraphQL queries, each
  // label's issues listed once, each record written once and each issue's comments posted as one,
  // at the tick's end. On 12 Dec 2026 a tick read 138 runs at about 3.3 REST requests each, and
  // Flaky tests 13 more for each run of main, against the token's 5,000 an hour.
  const watchEnv: Record<string, string | undefined> = {
    ...process.env,
    CI_ROOT: root,
    // Its `gh` calls keep the sweep's reserve and never wait (scripts/gh.sh).
    GH_RESERVE_PERCENT: String(RESERVE_PERCENT),
    GH_RATE_LIMIT_MAX_WAIT: "0",
  };
  const tickDir = listed ? join(work, "tick") : undefined;
  if (tickDir && listed) {
    mkdirSync(tickDir);
    process.env.CI_WATCH_TICK = tickDir;
    watchEnv.CI_WATCH_TICK = tickDir;
    const ahead = runs.flatMap((run) => {
      const reason = watchFor(run, listed as SweptRun[], holds, repository);
      const notes = flakyWatched(run);
      if (!reason && !notes) return [];
      return [
        { ...prefetchOf(run), notes },
        ...(reason
          ? earlierFailed(run, listed as SweptRun[]).map(prefetchOf)
          : []),
      ];
    });
    const file = join(work, "prefetch.json");
    writeFileSync(file, JSON.stringify(ahead));
    Bun.spawnSync(
      ["bun", join(import.meta.dir, "ci-watch.ts"), "--prefetch", file],
      { env: watchEnv, stdout: "inherit", stderr: "inherit" },
    );
  }

  let stoppedAt: string | undefined;
  const overRun: { workflow: string; verdict: string }[] = [];
  const failedRuns: SweptRun[] = [];
  /** Why the tick stops at the next completion time: a watch met the reserve or a rate limit. */
  let limited: string | undefined;
  let quota: Quota | undefined;
  /** Runs handed to CI watch, and runs it could find nothing in, so were left. */
  let handed = 0;
  let skipped = 0;
  for (let i = 0; i < runs.length; i++) {
    const run = runs[i] as SweptRun;
    // Stop only between completion times, so the next tick's window takes up exactly the rest.
    const first = i === 0 || runs[i - 1]?.updated_at !== run.updated_at;
    if (first && window) {
      const group = runs.filter((r) => r.updated_at === run.updated_at).length;
      let why: string | undefined = limited;
      if (!why)
        try {
          quota = await left();
          if (stopBefore(quota, group))
            why = `${reserveText(quota)} (a run may take ${REQUESTS_PER_RUN})`;
        } catch (error) {
          if (!(error instanceof ApiError)) throw error;
          why = `GitHub's API did not answer (${error.message})`;
        }
      if (why) {
        stoppedAt = run.updated_at;
        say(`Stopped before run ${run.id}: ${why}. The next tick starts here.`);
        console.log(
          `::warning title=CI sweep::Stopped with ${runs.length - i} run(s) left for the next tick: ${why}.`,
        );
        break;
      }
    }

    // CI watch, as the workflow_run event ran it, on a run that can show it something; `--run`
    // asks for its one run whatever it is.
    const reason = listed ? watchFor(run, listed, holds, repository) : "asked";
    if (!reason) skipped += 1;
    else {
      handed += 1;
      const name = `${run.id}-${run.run_attempt}`;
      const event = join(work, `${name}.event.json`);
      const output = join(work, `${name}.output`);
      const limitedFile = join(work, `${name}.limited`);
      // The event as `workflow_run` gave it, and the failed runs of its commit this tick already
      // listed, so CI watch reads neither again (scripts/ci-watch.ts, `earlier_failed_runs`).
      writeFileSync(
        event,
        JSON.stringify({
          workflow_run: run,
          ...(listed
            ? { earlier_failed_runs: earlierFailed(run, listed) }
            : {}),
        }),
      );
      writeFileSync(output, "");
      writeFileSync(limitedFile, "");
      const args = [join(import.meta.dir, "ci-watch.ts")];
      if (dryRun) args.push("--dry-run");
      // The run's own .github, as data: a pull request's job count is held to it, and every run's
      // times are stamped with what it was held to (scripts/ci-budget.ts, configOf).
      if (run.head_repository?.full_name === repository) {
        const tree = treeAt(root, run.head_sha, token, work);
        if (tree) args.push("--tree", tree);
        else
          say(
            `Run ${run.id}: its commit's .github could not be fetched; its job count is held to main's, and its times are not counted.`,
          );
      }
      const watched = Bun.spawnSync(["bun", ...args], {
        env: {
          ...watchEnv,
          GITHUB_EVENT_PATH: event,
          GITHUB_OUTPUT: output,
          GH_LIMITED_FILE: limitedFile,
        },
        stdout: "inherit",
        stderr: "inherit",
      });
      if (watched.exitCode !== 0) failedRuns.push(run);
      const quotaSaid = readFileSync(limitedFile, "utf8").trim();
      if (quotaSaid && !limited)
        limited = `CI watch on run ${run.id} met GitHub's quota (${quotaSaid.split("\n")[0]})`;
      const verdict = /^over_budget=(.*)$/m.exec(
        readFileSync(output, "utf8"),
      )?.[1];
      // Empty: measured and within budget. Kept, so a later run's word replaces an earlier one's.
      if (verdict !== undefined) overRun.push({ workflow: run.name, verdict });
    }

    // Flaky tests, on a push's run: its own GitHub client, so its own cap of requests.
    if (flakyWatched(run)) {
      const github = new GitHub(base, token);
      // The count the sweep last read, so the watch keeps the reserve from its first request.
      github.quota = quota;
      let lines: string[];
      try {
        lines = await watchRun(github, repository, run, {
          jobs: FLAKY_JOBS,
          dryRun,
          now: new Date(),
        });
      } catch (error) {
        const message = (error as Error).message;
        lines = [`Stopped: ${message}.`];
        console.log(`::warning title=Flaky tests watch::Stopped: ${message}.`);
      }
      quota = github.quota ?? quota;
      if (belowReserve(quota) && !limited)
        limited = `Flaky tests on run ${run.id}: ${reserveText(quota as Quota)}`;
      for (const line of lines) say(`Flaky tests, run ${run.id}: ${line}`);
    }
  }

  say(
    `CI watch read ${handed} run(s); ${skipped} could show neither a flake nor a budget breach, so were left.`,
  );
  // What the tick's runs put off, written once each: before the notice, so a tick that stopped for
  // the reserve still writes the runs it read. A few requests, so past the reserve (scripts/gh.sh).
  if (tickDir)
    Bun.spawnSync(
      [
        "bun",
        join(import.meta.dir, "ci-watch.ts"),
        "--flush",
        ...(dryRun ? ["--dry-run"] : []),
      ],
      {
        env: { ...watchEnv, GH_RESERVE_PERCENT: "" },
        stdout: "inherit",
        stderr: "inherit",
      },
    );
  // What the hour went on since the tick before (scripts/api-spend.ts): measured, and by workflow.
  let spendTable: string | undefined;
  let endCount: Carried | undefined;
  if (window) {
    try {
      const listedAt = Date.now();
      const created = await createdSince(get, repository, window.from);
      const core = (await sayCounts("as this tick ends"))?.core;
      if (
        core?.used !== undefined &&
        core.limit !== undefined &&
        core.reset !== undefined
      ) {
        const count = { used: core.used, limit: core.limit, reset: core.reset };
        endCount = { used: count.used, reset: count.reset };
        const spend = spendOf({
          now: listedAt,
          count,
          previous: carried,
          runs: created,
          perRun: perRunOf(root),
        });
        console.log(`::notice title=API spend::${spend.line}`);
        said.push(`- API spend: ${spend.line}`);
        spendTable = spend.table;
      }
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      say(`API spend not read: ${error.message}.`);
    }
  } else await sayCounts("as this tick ends");

  // Where the next tick starts. Not on a dry run or a single run, which sweep no window.
  if (window && !dryRun) console.log(noteFor(stoppedAt ?? window.to, endCount));

  const lines = verdicts(overRun);
  for (const line of lines) {
    // The line CI watch's `ci budget` job failed with.
    console.log(`::error title=CI over budget::${line}`);
    said.push(`- ${line}`);
  }
  for (const run of failedRuns)
    console.log(
      `::error title=CI watch failed::Run ${run.id} (${run.name}, attempt ${run.run_attempt}): see its lines above, and the ci-budget issues.`,
    );
  if (process.env.GITHUB_OUTPUT && lines.length)
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      `over_budget=${lines.join(" ")}\n`,
    );
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `### CI sweep\n\n${said.join("\n")}\n${spendTable ? `\n#### API spend since the last tick\n\n${spendTable}\n` : ""}`,
    );
  if (lines.length || failedRuns.length) process.exit(1);
}

if (import.meta.main) {
  try {
    await main();
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    // Nothing said where this tick stopped: the next one takes up its window.
    console.log(
      `::warning title=CI sweep stopped::GitHub's API did not answer, so this tick read nothing more; the next takes up its window: ${error.message}`,
    );
    process.exit(0);
  }
}
