#!/usr/bin/env bun
/**
 * NOTHING MERGES INTO A RED MAIN BUT ITS FIX. Every pull request into main gets the check "main is
 * green" (.github/workflows/main-is-green.yml): it fails while main is red, and passes again once
 * main is green. A pull request labelled `fixes-main-red` passes while main is red: it is the fix.
 * Required by a ruleset on main with nobody on its bypass list, so an admin merge is held too.
 *
 * FOUND 13 DECEMBER 2026. "No merge while main is red" lived only in a local merge script, which a
 * person or an agent could skip or could not run, and two pull requests merged by hand into a red
 * main. GitHub holds it now, for everyone.
 * Chromium's commit queue does the same: it commits nothing while the tree is closed, except a change
 * marked `No-Tree-Checks: true`, meant for the revert that reopens it
 * (https://chromium.googlesource.com/chromium/src/+/main/docs/infra/cq.md).
 *
 * RED, as main-red-revert judges it: a workflow in WATCHED whose newest finished push run on main
 * failed, timed out or failed to start. A run still going is no verdict: the newest finished one
 * stands until it is replaced. A cancelled or skipped run says nothing either way. A workflow outside
 * WATCHED never holds main.
 *
 * WATCHED is this repository's list, below; a repository that runs this file from here names its own
 * with MAIN_IS_GREEN_WATCHED, the path of a module that exports WATCHED ({ file, name }[]).
 *
 * AND A CHECK THAT RUNS OUTSIDE THIS REPOSITORY (15 Dec 2026). The server's end-to-end journeys run
 * on each commit of main once it lands, and post the commit status `journeys on main` to it
 * (WATCHED_STATUSES). OpenBot PR 4005 broke a journey and nothing held main here until a person
 * noticed. RED also when the newest commit of main with a decided status of a watched context
 * (success or failure; pending and error decide nothing) is failure. Chromium's tree closes the same
 * way on its post-submit builders' failures.
 *
 * When main changes colour, the sweep (.github/workflows/main-is-green-sweep.yml, on each watched
 * workflow's finished run on main) runs the check again on each open pull request whose last answer
 * no longer holds, as the release freeze's sweep does (scripts/release-freeze.ts).
 *
 * Usage (GH_TOKEN, GITHUB_REPOSITORY):
 *   bun scripts/main-is-green.ts check <number>   the check for one pull request: exits 1 when held
 *   bun scripts/main-is-green.ts sweep            run the check again where its answer changed
 *   bun scripts/main-is-green.ts status           read only: is main red, and by which runs
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { GH, RATE_LIMITED } from "./gh";

// Newer first: created later, or in the same second, the higher id (the rule in
// scripts/run-order.ts). Written here, not imported: a pull request behind main runs this file from
// main with its own workflow's list of files, which names no run-order.ts, and other repositories
// fetch it alone (scripts/workflow-script-commit.test.ts).
const newerFirst = (
  a: { created_at?: string | null; id?: number | null },
  b: { created_at?: string | null; id?: number | null },
) =>
  (Date.parse(b.created_at ?? "") || 0) -
    (Date.parse(a.created_at ?? "") || 0) || (b.id ?? 0) - (a.id ?? 0);
const isNewer = (
  a: { created_at?: string | null; id?: number | null },
  b: { created_at?: string | null; id?: number | null },
) => newerFirst(a, b) < 0;

export const CHECK_NAME = "main is green";
export const CHECK_WORKFLOW = "main-is-green.yml";
/** The label that marks a pull request as the fix for main's red. */
export const FIX_LABEL = "fixes-main-red";

export type Watched = { file: string; name: string };

/**
 * The workflows whose push runs on main say whether main is green: CI (verify, the check every pull
 * request needs) and Desktop. Exactly main-red-revert.yml's, so a red that opens a revert is a red
 * that holds main (scripts/main-is-green.test.ts).
 */
export const WATCHED: readonly Watched[] = [
  { file: "ci.yml", name: "CI" },
  { file: "desktop.yml", name: "Desktop" },
];

/** A commit status, posted on main's commits by a check that runs elsewhere, by its context. */
export type WatchedStatus = { context: string };

/**
 * The commit statuses on main's commits that say whether main is green: `journeys on main`, posted
 * by OpenBot's server once the end-to-end journeys a commit can break have run on it. This
 * repository's list; one that names its own WATCHED (MAIN_IS_GREEN_WATCHED) names its own here too,
 * or none.
 */
export const WATCHED_STATUSES: readonly WatchedStatus[] = [
  { context: "journeys on main" },
];

/**
 * How many of main's newest commits are read for a watched status, a page at a time until each
 * watched one is decided. GitHub's list has a merged branch's own commits among main's, none of them
 * with a status, and one pull request can bring more than a page of them.
 */
export const STATUS_COMMITS = 100;
export const STATUS_PAGES = 5;

/** Main's newest commits with their statuses, as STATUS_QUERY returns them. */
export type StatusCommit = {
  oid: string;
  status: {
    contexts: { context: string; state: string; createdAt: string }[];
  } | null;
};

export const STATUS_QUERY = `query($owner: String!, $name: String!, $after: String) {
  repository(owner: $owner, name: $name) {
    ref(qualifiedName: "refs/heads/main") {
      target { ... on Commit { history(first: ${STATUS_COMMITS}, after: $after) { pageInfo { hasNextPage endCursor } nodes { oid status { contexts { context state createdAt } } } } } }
    }
  }
}`;

/**
 * Each watched status's verdict, as a run of main would give it: the newest commit whose status of
 * that context is success or failure. Pending (still running) and error (did not finish) decide
 * nothing, as a run in progress or a cancelled one; the commit before them stands.
 */
export function statusVerdicts(
  repository: string,
  commits: StatusCommit[],
  watched: readonly WatchedStatus[],
): Map<string, Run> {
  const out = new Map<string, Run>();
  for (const { context } of watched) {
    for (const commit of commits) {
      const status = commit.status?.contexts.find((s) => s.context === context);
      if (status?.state !== "SUCCESS" && status?.state !== "FAILURE") continue;
      out.set(`status:${context}`, {
        id: 0,
        name: context,
        event: "push",
        status: "completed",
        conclusion: status.state === "SUCCESS" ? "success" : "failure",
        head_branch: "main",
        head_sha: commit.oid,
        html_url: `https://github.com/${repository}/commit/${commit.oid}`,
        created_at: status.createdAt,
      });
      break;
    }
  }
  return out;
}

/** A finished run's conclusions that mean main is red (scripts/main-red.ts has the same). */
export const RED = new Set(["failure", "timed_out", "startup_failure"]);
/** The conclusions that decide: red, or passed. A cancel, a skip or a neutral says nothing. */
const DECISIVE = new Set([...RED, "success"]);

export type Run = {
  id: number;
  name: string;
  path?: string;
  event: string;
  status: string;
  conclusion: string | null;
  head_branch?: string | null;
  head_sha: string;
  html_url: string;
  created_at: string;
  run_attempt?: number;
};

export type Pull = {
  number: number;
  draft?: boolean;
  head: { ref: string; sha: string; repo: { full_name: string } | null };
  labels: { name: string }[];
};

/** `.github/workflows/ci.yml@refs/heads/main` -> `ci.yml`. */
export const fileOf = (run: Run) =>
  (run.path ?? "").split("@")[0]?.split("/").at(-1) ?? "";

/**
 * Each watched workflow's verdict: its newest finished push run on main that passed or failed, from
 * runs as GitHub lists them (newest first, any status). Absent when none is in the runs given.
 */
export function verdicts(
  runs: Run[],
  watched: readonly Watched[],
): Map<string, Run> {
  const files = new Set(watched.map((w) => w.file));
  const out = new Map<string, Run>();
  // Newest by creation, then id: runs created in one second are listed in no fixed order
  // (scripts/run-order.ts).
  const newestFirst = [...runs].sort(newerFirst);
  for (const run of newestFirst) {
    const file = fileOf(run);
    if (!files.has(file) || out.has(file)) continue;
    if (run.event !== "push" || (run.head_branch ?? "main") !== "main")
      continue;
    if (run.status !== "completed" || !DECISIVE.has(run.conclusion ?? ""))
      continue;
    out.set(file, run);
  }
  return out;
}

/** The watched workflows red on main now, each with the run that says so. */
export function redRuns(verdict: Map<string, Run>): Run[] {
  return [...verdict.values()].filter((run) => RED.has(run.conclusion ?? ""));
}

/** The check's answer for one pull request, given main's red runs. */
export function answer(
  pull: Pick<Pull, "number" | "labels">,
  red: Run[],
): { pass: boolean; message: string } {
  if (!red.length)
    return {
      pass: true,
      message:
        "Main is green: the newest finished push run on main of every watched workflow passed.",
    };
  const runs = red
    .map(
      (run) =>
        `${run.name} ${run.conclusion} on main at ${run.head_sha.slice(0, 9)}: ${run.html_url}`,
    )
    .join("; ");
  if (pull.labels.some((label) => label.name === FIX_LABEL))
    return {
      pass: true,
      message: `Main is red (${runs}). #${pull.number} is labelled \`${FIX_LABEL}\`, so it may merge as the fix.`,
    };
  return {
    pass: false,
    message: `Main is red (${runs}). Only the fix for that red merges until main is green again: fix main, or label the fix \`${FIX_LABEL}\`. This check runs again by itself once main is green.`,
  };
}

/**
 * The runs of the check to start again: each open pull request's latest finished run whose result is
 * not what the check would say now (main changed colour, or a label changed since). A run waiting for
 * approval never ran, and is passed over.
 */
export function stale(
  pulls: Pull[],
  runs: Run[],
  red: Run[],
): { pull: Pull; run: Run }[] {
  const latest = new Map<string, Run>();
  for (const run of runs) {
    if (run.conclusion === "action_required") continue;
    const seen = latest.get(run.head_sha);
    if (!seen || isNewer(run, seen)) latest.set(run.head_sha, run);
  }
  const out: { pull: Pull; run: Run }[] = [];
  for (const pull of pulls) {
    const run = latest.get(pull.head.sha);
    if (run?.status !== "completed") continue;
    const now = answer(pull, red).pass ? "success" : "failure";
    if (run.conclusion !== now) out.push({ pull, run });
  }
  return out;
}

// ---- GitHub, through scripts/gh.sh ----

class RateLimited extends Error {}

function api<T>(path: string, method = "GET"): T {
  const run = spawnSync(
    GH[0] as string,
    [...GH.slice(1), "api", "-X", method, path],
    { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 },
  );
  if (run.status === RATE_LIMITED)
    throw new RateLimited(`${method} ${path}: GitHub's rate limit.`);
  if (run.status !== 0)
    throw new Error(
      `${method} ${path}: ${(run.stderr ?? "").trim() || `gh exited ${run.status}`}`,
    );
  return (run.stdout.trim() ? JSON.parse(run.stdout) : null) as T;
}

/**
 * Main's verdict, for few requests: one page of main's newest push runs, which holds every watched
 * workflow that ran on the last pushes, then one request for each watched workflow not in it (one
 * that runs only on some paths, such as Desktop).
 */
export function readMain(
  repository: string,
  watched: readonly Watched[],
  get: <T>(path: string) => T = api,
): Map<string, Run> {
  const runs = get<{ workflow_runs: Run[] }>(
    `repos/${repository}/actions/runs?branch=main&event=push&status=completed&per_page=100`,
  ).workflow_runs;
  const found = verdicts(runs, watched);
  for (const workflow of watched) {
    if (found.has(workflow.file)) continue;
    const own = get<{ workflow_runs: Run[] }>(
      `repos/${repository}/actions/workflows/${workflow.file}/runs?branch=main&event=push&status=completed&per_page=20`,
    ).workflow_runs;
    const verdict = verdicts(own, watched).get(workflow.file);
    if (verdict) found.set(workflow.file, verdict);
  }
  return found;
}

/** GitHub's GraphQL API, through scripts/gh.sh. */
function graphql<T>(query: string, variables: Record<string, string>): T {
  const run = spawnSync(
    GH[0] as string,
    [
      ...GH.slice(1),
      "api",
      "graphql",
      ...Object.entries(variables).flatMap(([key, value]) => [
        "-f",
        `${key}=${value}`,
      ]),
      "-f",
      `query=${query}`,
    ],
    { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  if (run.status === RATE_LIMITED)
    throw new RateLimited("graphql: GitHub's rate limit.");
  if (run.status !== 0)
    throw new Error(
      `graphql: ${(run.stderr ?? "").trim() || `gh exited ${run.status}`}`,
    );
  return JSON.parse(run.stdout) as T;
}

/**
 * The watched statuses' verdicts, in one request unless a merge brought more commits than a page
 * (STATUS_COMMITS); none and no request when none is watched.
 */
export function readStatuses(
  repository: string,
  watched: readonly WatchedStatus[],
  query: <T>(query: string, variables: Record<string, string>) => T = graphql,
): Map<string, Run> {
  if (!watched.length) return new Map();
  const [owner = "", name = ""] = repository.split("/");
  const commits: StatusCommit[] = [];
  let after: string | undefined;
  for (let page = 1; ; page++) {
    const answer = query<{
      data?: {
        repository?: {
          ref?: {
            target?: {
              history?: {
                nodes: StatusCommit[];
                pageInfo: { hasNextPage: boolean; endCursor: string | null };
              };
            };
          } | null;
        } | null;
      };
    }>(STATUS_QUERY, { owner, name, ...(after && { after }) });
    const history = answer.data?.repository?.ref?.target?.history;
    if (!history)
      throw new Error(`Could not read ${repository} main's commits.`);
    commits.push(...history.nodes);
    const verdicts = statusVerdicts(repository, commits, watched);
    after = history.pageInfo.endCursor ?? undefined;
    if (
      verdicts.size === watched.length ||
      !history.pageInfo.hasNextPage ||
      !after ||
      page === STATUS_PAGES
    )
      return verdicts;
  }
}

/**
 * The repository's watched workflows and statuses: this file's, or those of the module
 * MAIN_IS_GREEN_WATCHED names (its WATCHED_STATUSES, or none).
 */
async function watchedList(): Promise<{
  workflows: readonly Watched[];
  statuses: readonly WatchedStatus[];
}> {
  const path = process.env.MAIN_IS_GREEN_WATCHED;
  if (!path) return { workflows: WATCHED, statuses: WATCHED_STATUSES };
  const mod = (await import(resolve(path))) as {
    WATCHED?: readonly Watched[];
    WATCHED_STATUSES?: readonly WatchedStatus[];
  };
  if (!mod.WATCHED?.length)
    throw new Error(`${path} exports no WATCHED list of workflows.`);
  return {
    workflows: mod.WATCHED.map(({ file, name }) => ({ file, name })),
    statuses: (mod.WATCHED_STATUSES ?? []).map(({ context }) => ({ context })),
  };
}

/** Main's red runs, and its red watched statuses as runs. */
function redOnMain(
  repository: string,
  watched: Awaited<ReturnType<typeof watchedList>>,
): Run[] {
  return redRuns(
    new Map([
      ...readMain(repository, watched.workflows),
      ...readStatuses(repository, watched.statuses),
    ]),
  );
}

/** The pull request from the event that started this run (no request), or through the API. */
function readPull(repository: string, number: string): Pull {
  const path = process.env.GITHUB_EVENT_PATH;
  const event = path
    ? (JSON.parse(readFileSync(path, "utf8")) as { pull_request?: Pull })
    : {};
  if (event.pull_request?.number === Number(number)) return event.pull_request;
  return api<Pull>(`repos/${repository}/pulls/${number}`);
}

function openPulls(repository: string): Pull[] {
  const pulls: Pull[] = [];
  for (let page = 1; ; page++) {
    const batch = api<Pull[]>(
      `repos/${repository}/pulls?state=open&base=main&per_page=100&page=${page}`,
    );
    pulls.push(...batch);
    if (batch.length < 100) return pulls;
  }
}

/** The check's recent runs, enough pages to reach every open pull request's head. */
function checkRuns(repository: string, heads: Set<string>): Run[] {
  const runs: Run[] = [];
  const found = new Set<string>();
  for (let page = 1; page <= 5 && found.size < heads.size; page++) {
    const batch = api<{ workflow_runs: Run[] }>(
      `repos/${repository}/actions/workflows/${CHECK_WORKFLOW}/runs?per_page=100&page=${page}`,
    ).workflow_runs;
    for (const run of batch) {
      runs.push(run);
      if (heads.has(run.head_sha)) found.add(run.head_sha);
    }
    if (batch.length < 100) break;
  }
  return runs;
}

function say(red: Run[]) {
  return red.length
    ? `main is red: ${red.map((run) => `${run.name} (${run.html_url})`).join(", ")}`
    : "main is green";
}

async function main(command: string | undefined, rest: string[]) {
  const repository = process.env.GITHUB_REPOSITORY ?? "";
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository))
    throw new Error("GITHUB_REPOSITORY is not set.");
  const watched = await watchedList();
  if (command === "check" && rest.length === 1) {
    const pull = readPull(repository, rest[0] as string);
    const red = redOnMain(repository, watched);
    const result = answer(pull, red);
    for (const run of red)
      console.log(
        `::${result.pass ? "warning" : "error"} title=Main is red::${run.name} ${run.conclusion} on main at ${run.head_sha.slice(0, 9)}: ${run.html_url}`,
      );
    console.log(result.message);
    if (process.env.GITHUB_STEP_SUMMARY)
      Bun.write(
        process.env.GITHUB_STEP_SUMMARY,
        `${result.pass ? "Passes" : "Held"}: ${result.message}\n`,
      );
    if (!result.pass) process.exit(1);
  } else if (command === "sweep" && rest.length === 0) {
    const red = redOnMain(repository, watched);
    const pulls = openPulls(repository);
    const runs = checkRuns(repository, new Set(pulls.map((p) => p.head.sha)));
    const again = stale(pulls, runs, red);
    for (const { pull, run } of again) {
      api(`repos/${repository}/actions/runs/${run.id}/rerun`, "POST");
      console.log(
        `${repository}#${pull.number}: its check said ${run.conclusion}, and ${say(red)}, so it runs again.`,
      );
    }
    console.log(
      `${repository}: ${again.length} of ${pulls.length} open pull requests' checks run again (${say(red)}).`,
    );
  } else if (command === "status" && rest.length === 0) {
    console.log(say(redOnMain(repository, watched)));
  } else {
    throw new Error("Usage: main-is-green.ts check <number> | sweep | status");
  }
}

if (import.meta.main) {
  const [command, ...rest] = process.argv.slice(2);
  try {
    await main(command, rest);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // GitHub's quota, not main's colour. The check fails, saying so, and a rerun decides it; the
    // sweep warns and the next one tries again.
    if (error instanceof RateLimited && command === "sweep") {
      console.log(`::warning::${message} The next sweep tries again.`);
      process.exit(0);
    }
    console.log(
      `::error::${message}${error instanceof RateLimited ? " Could not read main's runs; run the check again." : ""}`,
    );
    process.exit(1);
  }
}
