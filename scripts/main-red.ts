#!/usr/bin/env bun
/**
 * A SCHEDULED RUN ON MAIN FAILED, and the agents hear it the same day: one issue, labelled
 * `main-red`, that lists every workflow whose newest scheduled run on main failed, or failed to
 * start (`startup_failure`: GitHub refused the workflow file, or a required input or secret).
 *
 * FOUND 11 DECEMBER 2026. Nightlies went red, and only a person reading the Actions tab saw it: a red
 * push on main reaches its culprit (scripts/main-red-revert.ts), a red schedule reached nobody. The
 * CI sweep (.github/workflows/ci-sweep.yml) runs this every tick, for a few requests: the open
 * issue, and every scheduled run on main of the last LOOKBACK_HOURS, a page of 100 at a time. It
 * reconciles the issue:
 *
 * - a workflow red now and not before opens the issue, or is added to it with a comment naming the
 *   jobs that failed;
 * - a workflow green again comes off it; when none is left, the issue closes;
 * - a workflow still red is not said again. One whose newest run has left the listing stays as it was.
 *
 * Its record of what it last saw is a comment in the issue's body, so a dropped tick loses nothing.
 * Keyed by the workflow's file: a run-name can change from run to run.
 *
 * A RUN WHOSE JOB HIT ITS TIME LIMIT IS RED. Found 12 December 2026: GitHub concludes such a run
 * `cancelled`, not `timed_out`, and this passed over it as it passes over a cancel, so Date bomb's
 * nightly of 11 December, whose shards ran out their 25 minutes, reached nobody (scripts/timed-out.ts
 * says why we missed it, and the rule). Now a cancelled run newer than every run of its workflow that
 * passed or failed, and not replaced while it waited, has its jobs read; one whose job's annotation
 * says it exceeded its time limit is the verdict, red, named by its job. The issue records it
 * (`timedOut` in its state), so it stays red on every later tick, with no request, until a newer run
 * passes or fails. The listing takes every status, so a run still going shows what it replaced.
 *
 * Usage: bun scripts/main-red.ts [--dry-run]
 * Env: GH_TOKEN, GITHUB_REPOSITORY.
 */
import { GH } from "./gh";
import { byNewest } from "./run-order";
import {
  type Annotation,
  cancelledToRead,
  type ListedJob,
  type TimedOut,
  timedOutJob,
  timedOutText,
} from "./timed-out";

export const LABEL = "main-red";
const TITLE = "Main is red: a scheduled run on main failed";

/** How far back the scheduled runs are read: a day's nightlies, with room for a late one. */
export const LOOKBACK_HOURS = 26;
/** At most this many pages of 100 (about 300 scheduled runs a day today). */
export const MAX_PAGES = 6;

/**
 * A finished run's conclusions that mean it failed. A cancel says nothing. GitHub gives a run whose
 * job hit its time limit `cancelled`; `verdicts` gives it `timed_out` (scripts/timed-out.ts).
 */
export const RED = new Set(["failure", "timed_out", "startup_failure"]);

export interface Run {
  id: number;
  name: string;
  event: string;
  status: string;
  conclusion: string | null;
  head_sha: string;
  html_url: string;
  /** `.github/workflows/<file>`, with `@<ref>` on some runs. */
  path?: string;
  created_at?: string;
  updated_at?: string;
  /** A cancelled run whose job hit its time limit: the job (`verdicts` sets it). */
  timedOut?: TimedOut;
}

export interface State {
  red: Record<string, { sha: string; url: string }>;
  /**
   * Each workflow whose verdict is a run that hit its time limit: the run and its job. GitHub says
   * `cancelled` of it, so it is red only because this remembers it, with no request on a later tick.
   */
  timedOut?: Record<string, TimedOut & { run: number; url: string }>;
}

const fileOf = (run: Run) =>
  (run.path ?? "").split("@")[0]?.split("/").at(-1) ?? "";

/** A finished run that says pass or fail by its own conclusion. */
const decisive = (run: Run) =>
  run.conclusion !== null &&
  run.conclusion !== "cancelled" &&
  run.conclusion !== "skipped";

/**
 * Each workflow file's newest finished scheduled run, from a listing that comes newest first, passing
 * over runs cancelled by hand or replaced while they waited. A cancelled run in `timedOut` (its job
 * hit its time limit: scripts/timed-out.ts) is a verdict, red, as `timed_out`.
 */
export function verdicts(
  runs: Run[],
  timedOut: Map<number, TimedOut> = new Map(),
): Record<string, Run> {
  const latest: Record<string, Run> = {};
  // Sorted, not taken in the listing's order: runs created in one second come in no fixed order.
  for (const run of byNewest(runs)) {
    if (run.event !== "schedule" || run.status !== "completed") continue;
    const hung = decisive(run) ? undefined : timedOut.get(run.id);
    if (!decisive(run) && !hung) continue;
    const file = fileOf(run);
    if (file && !(file in latest))
      latest[file] = hung
        ? { ...run, conclusion: "timed_out", timedOut: hung }
        : run;
  }
  return latest;
}

/** How many cancelled runs of one workflow have their jobs read in a tick: one request each. */
export const PROBED_PER_WORKFLOW = 3;
/** How many in all, across every workflow, in one tick. */
export const PROBED_RUNS = 8;

/**
 * The cancelled scheduled runs that hit a time limit, among those that could be a workflow's verdict:
 * newer than its newest run that passed or failed (or that `known` already holds), and not replaced
 * while they waited (scripts/timed-out.ts). `known` comes from the issue, so a run found once is not
 * read again. Returns `known` with what this tick found added.
 */
export function findTimedOut(
  runs: Run[],
  known: Map<number, TimedOut>,
  read: {
    jobs: (run: Run) => ListedJob[];
    annotations: (checkRun: string) => Annotation[];
  },
): Map<number, TimedOut> {
  const found = new Map(known);
  const byFile: Record<string, Run[]> = {};
  for (const run of runs)
    if (run.event === "schedule" && fileOf(run))
      byFile[fileOf(run)] = [...(byFile[fileOf(run)] ?? []), run];
  let budget = PROBED_RUNS;
  for (const ofFile of Object.values(byFile)) {
    const toRead = cancelledToRead(
      ofFile,
      (run) => decisive(run as Run) || found.has(run.id),
      PROBED_PER_WORKFLOW,
    ) as Run[];
    for (const run of toRead) {
      if (budget-- <= 0) return found;
      const hung = timedOutJob(read.jobs(run), read.annotations);
      if (hung) {
        found.set(run.id, hung);
        break;
      }
    }
  }
  return found;
}

/** The runs the issue says hit their time limit, by run id: `findTimedOut`'s `known`. */
export function knownTimedOut(state: State): Map<number, TimedOut> {
  return new Map(
    Object.values(state.timedOut ?? {}).map(({ run, job, message }) => [
      run,
      { job, message },
    ]),
  );
}

export interface Change {
  state: State;
  newlyRed: Run[];
  recovered: string[];
}

export function reconcile(before: State, latest: Record<string, Run>): Change {
  const state: State = { red: {} };
  const newlyRed: Run[] = [];
  const recovered: string[] = [];
  const timedOut: NonNullable<State["timedOut"]> = {};
  // A workflow on the issue whose newest run has left the listing stays as recorded.
  for (const [file, red] of Object.entries(before.red))
    if (!(file in latest)) {
      state.red[file] = red;
      const held = before.timedOut?.[file];
      if (held) timedOut[file] = held;
    }
  for (const [file, run] of Object.entries(latest)) {
    const was = before.red[file];
    // A verdict that hit its time limit is remembered, so it stays red with no request.
    if (run.timedOut)
      timedOut[file] = { run: run.id, url: run.html_url, ...run.timedOut };
    if (RED.has(run.conclusion ?? "")) {
      state.red[file] = was ?? { sha: run.head_sha, url: run.html_url };
      if (!was) newlyRed.push(run);
    } else if (was) recovered.push(file);
  }
  if (Object.keys(timedOut).length) state.timedOut = timedOut;
  return { state, newlyRed, recovered };
}

const MARKER = /<!-- main-red-state (\{[\s\S]*?\}) -->/;

export function readState(body: string | undefined | null): State {
  const found = body ? MARKER.exec(body) : null;
  if (!found?.[1]) return { red: {} };
  try {
    const parsed = JSON.parse(found[1]) as State;
    return parsed.timedOut
      ? { red: parsed.red ?? {}, timedOut: parsed.timedOut }
      : { red: parsed.red ?? {} };
  } catch {
    return { red: {} };
  }
}

export function issueBody(state: State): string {
  return [
    "A scheduled run on main failed, or failed to start. A scheduled workflow is a check nobody else runs: until it is green, what it checks is unchecked.",
    "",
    ...Object.entries(state.red).flatMap(([file, red]) => {
      const hung = state.timedOut?.[file];
      return [
        `- **${file}** red since ${red.sha.slice(0, 9)}: ${red.url}`,
        ...(hung
          ? [
              `  - Timed out: ${timedOutText(hung)}, in ${hung.url} (GitHub shows it as cancelled).`,
            ]
          : []),
      ];
    }),
    "",
    "This issue closes itself when every workflow above passes again on main (scripts/main-red.ts).",
    "",
    `<!-- main-red-state ${JSON.stringify(state)} -->`,
  ].join("\n");
}

export function redComment(run: Run, failedJobs: string[]): string {
  const how = run.timedOut
    ? // GitHub shows a run that hit its time limit as cancelled: say so, and which job.
      `timed out: ${timedOutText(run.timedOut)}. GitHub shows the run as cancelled`
    : run.conclusion === "startup_failure"
      ? "failed to start"
      : `failed${failedJobs.length ? `: ${failedJobs.slice(0, 6).join(", ")}${failedJobs.length > 6 ? `, and ${failedJobs.length - 6} more` : ""}` : ""}`;
  return `${run.name}'s scheduled run on main ${how} (${run.head_sha.slice(0, 9)}). Run: ${run.html_url}`;
}

export type Gh = (args: string[], input?: string) => string;

const realGh: Gh = (args, input) => {
  const result = Bun.spawnSync([...GH, ...args], {
    stdin: input === undefined ? "ignore" : new TextEncoder().encode(input),
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.exitCode !== 0)
    throw new Error(
      `gh ${args.join(" ")} failed: ${result.stderr.toString().trim()}`,
    );
  return result.stdout.toString();
};

/** One tick: what it did, for the log. */
export function watch(
  repository: string,
  gh: Gh = realGh,
  dryRun = false,
  now = new Date(),
) {
  const repo = `repos/${repository}`;
  const api = <T>(path: string): T => JSON.parse(gh(["api", path])) as T;
  const open = api<{ number: number; body: string | null }[]>(
    `${repo}/issues?labels=${LABEL}&state=open&per_page=1`,
  )[0];
  // The last day and a bit, every page: the sweep and the freeze check run every few minutes, so
  // one page of 100 held only the last few hours and missed the morning's nightlies.
  const since = new Date(now.getTime() - LOOKBACK_HOURS * 3_600_000)
    .toISOString()
    .slice(0, 19);
  // Every status, not only finished runs: a run still going or waiting is no verdict, but it is what
  // replaced the run waiting before it, which tells that cancelled run from one that hit its time
  // limit for no request (scripts/timed-out.ts).
  const runs: Run[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const batch = api<{ workflow_runs: Run[] }>(
      `${repo}/actions/runs?branch=main&event=schedule&created=${encodeURIComponent(`>=${since}Z`)}&per_page=100&page=${page}`,
    ).workflow_runs;
    runs.push(...batch);
    if (batch.length < 100) break;
  }
  const before = readState(open?.body);
  // A cancelled run that may have hit its time limit has its jobs read; one the issue already
  // records is not read again.
  const timedOut = findTimedOut(runs, knownTimedOut(before), {
    jobs: (run) =>
      api<{ jobs: ListedJob[] }>(
        `${repo}/actions/runs/${run.id}/jobs?filter=latest&per_page=100`,
      ).jobs,
    annotations: (checkRun) =>
      api<Annotation[]>(`${checkRun}/annotations?per_page=100`),
  });
  const latest = verdicts(runs, timedOut);
  const change = reconcile(before, latest);
  const red = Object.keys(change.state.red);
  const said = {
    red,
    newlyRed: change.newlyRed.map((run) => run.name),
    recovered: change.recovered,
  };
  if (dryRun) return said;

  if (!red.length) {
    if (open)
      gh([
        "issue",
        "close",
        String(open.number),
        "--repo",
        repository,
        "--comment",
        `Green again on main: ${change.recovered.join(", ")}.`,
      ]);
    return said;
  }
  const body = issueBody(change.state);
  let number = open?.number;
  if (number === undefined) {
    gh([
      "label",
      "create",
      LABEL,
      "--repo",
      repository,
      "--color",
      "B60205",
      "--description",
      "A scheduled run on main failed",
      "--force",
    ]);
    const url = gh(
      [
        "issue",
        "create",
        "--repo",
        repository,
        "--label",
        LABEL,
        "--title",
        TITLE,
        "--body-file",
        "-",
      ],
      body,
    ).trim();
    number = Number(url.split("/").at(-1));
  } else if (
    change.newlyRed.length ||
    change.recovered.length ||
    // A run that hit its time limit is recorded, or let go, as soon as it is seen.
    JSON.stringify(change.state.timedOut ?? {}) !==
      JSON.stringify(before.timedOut ?? {})
  ) {
    gh(
      [
        "issue",
        "edit",
        String(number),
        "--repo",
        repository,
        "--body-file",
        "-",
      ],
      body,
    );
  }
  for (const run of change.newlyRed) {
    const failed =
      // Failed to start, or hit its time limit (its job is already known): no jobs to read.
      run.conclusion === "startup_failure" || run.timedOut
        ? []
        : api<{ jobs: { name: string; conclusion: string | null }[] }>(
            `${repo}/actions/runs/${run.id}/jobs?filter=latest&per_page=100`,
          )
            .jobs.filter((job) => RED.has(job.conclusion ?? ""))
            .map((job) => job.name);
    gh([
      "issue",
      "comment",
      String(number),
      "--repo",
      repository,
      "--body",
      redComment(run, failed),
    ]);
  }
  return said;
}

if (import.meta.main) {
  const repository = process.env.GITHUB_REPOSITORY ?? "";
  if (!/^[^/]+\/[^/]+$/.test(repository)) {
    console.error("GITHUB_REPOSITORY must be owner/name.");
    process.exit(2);
  }
  try {
    console.log(
      JSON.stringify(
        watch(repository, realGh, process.argv.includes("--dry-run")),
      ),
    );
  } catch (error) {
    console.error(
      `::error title=Main red::${error instanceof Error ? error.message : String(error)}`,
    );
    process.exit(1);
  }
}
