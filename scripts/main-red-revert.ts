#!/usr/bin/env bun
/**
 * MAIN WENT RED: FIND THE CHANGE THAT BROKE IT, AND OPEN ITS REVERT.
 *
 * With no merge queue, a pull request merges on its own run, so two that each passed can break main
 * together, or one can pass on a base older than a guard that just landed. Main's own run is where
 * that shows. This runs from main-red-revert.yml each time a watched workflow's push run on main
 * fails, and does what Chromium's culprit finder (Findit, now LUCI Bisection) and Google's TAP do:
 *
 * 1. Rule out a flake first. The first attempt of a red run reruns its failed jobs, once, and
 *    nothing else (POST .../rerun-failed-jobs). If the culprit is already known, its pull request
 *    hears now that main went red, and that a `fix-forward` label stops the revert.
 * 2. Red again: find the culprit from the runs per commit. The last commit whose run passed is the
 *    green base. Every commit after it up to the first red one is a suspect: a cancelled run
 *    (by hand, or superseded by a newer push before it started) tested nothing, so its commit stays
 *    a suspect. A cancelled run whose job hit its time limit is red, not untested: GitHub concludes
 *    it `cancelled` (scripts/timed-out.ts, found 12 December 2026). One suspect is the culprit. More than one is not guessed at: Findit reverts only a
 *    culprit it is sure of, and the first red commit is often not it (on 11 December 2026 a
 *    superseded commit broke main and the next one's run was the first to show it).
 * 3. A pinned culprit without the `fix-forward` label: a revert pull request, labelled
 *    `main-red-revert`, with the failed jobs and their logs. Always: one issue with the same label,
 *    assigned to the author(s), and a comment on the culprit's pull request. The revert is not merged
 *    unless AUTO_MERGE is "true" (one line in the workflow).
 *
 * Every pure rule is exported and tested on runs read from the GitHub API
 * (main-red-revert.test.ts).
 *
 * Usage: bun scripts/main-red-revert.ts --phase rerun|act [--dry-run]
 * Env: GH_TOKEN, GITHUB_REPOSITORY, RUN_ID, AUTO_MERGE ("true" merges the revert once its checks pass),
 * BOT_PR_TOKEN (the CI App's token, which opens the revert so its checks start).
 */
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { GH } from "./gh";
import { byNewest, isNewer, newest } from "./run-order";
import {
  type Annotation,
  type ListedJob,
  replacedWhileWaiting,
  timedOutJob,
} from "./timed-out";

/**
 * A finished run's conclusions that mean it failed. Cancelled and skipped say nothing, but for a
 * cancelled run whose job hit its time limit, which the culprit search counts red (`timedOutBetween`).
 */
export const RED = new Set(["failure", "timed_out", "startup_failure"]);
export const LABEL = "main-red-revert";
export const FIX_FORWARD = "fix-forward";

export interface Run {
  id: number;
  name: string;
  event: string;
  head_branch: string | null;
  head_sha: string;
  run_attempt?: number;
  status: string;
  conclusion: string | null;
  html_url: string;
  created_at: string;
  updated_at?: string;
  workflow_id: number;
}

export interface Job {
  id: number;
  name: string;
  conclusion: string | null;
  html_url: string;
}

export interface Commit {
  sha: string;
  parents: { sha: string }[];
}

export type Decision =
  | { action: "ignore"; why: string }
  | { action: "rerun"; why: string }
  | { action: "act"; why: string };

const short = (sha: string) => sha.slice(0, 9);

/** A push run on main of the same workflow. */
const onMain = (run: Run) => run.event === "push" && run.head_branch === "main";

/**
 * What to do about a finished run: nothing unless it is a red push run on main; nothing if a newer
 * push run of the workflow already passed (main is green again); a first attempt reruns its failed
 * jobs; a later attempt still red acts.
 */
export function decide(run: Run, mainRuns: Run[]): Decision {
  if (!onMain(run)) return { action: "ignore", why: "not a push run on main" };
  if (run.status !== "completed" || !RED.has(run.conclusion ?? ""))
    return {
      action: "ignore",
      why: `the run is ${run.conclusion ?? run.status}, not red`,
    };
  const greenSince = mainRuns.find(
    (other) =>
      onMain(other) &&
      other.workflow_id === run.workflow_id &&
      isNewer(other, run) &&
      other.conclusion === "success",
  );
  if (greenSince)
    return {
      action: "ignore",
      why: `main is green again at ${short(greenSince.head_sha)} (${greenSince.html_url})`,
    };
  if ((run.run_attempt ?? 1) < 2)
    return {
      action: "rerun",
      why: "first attempt: its failed jobs run once more to rule out a flake",
    };
  return {
    action: "act",
    why: `red on attempt ${run.run_attempt}: not a flake`,
  };
}

/** The last push run on main of the workflow that passed, before the red one. */
export function greenBase(red: Run, mainRuns: Run[]): Run | undefined {
  return newest(
    mainRuns.filter(
      (run) =>
        onMain(run) &&
        run.workflow_id === red.workflow_id &&
        isNewer(red, run) &&
        run.conclusion === "success",
    ),
  );
}

/**
 * Main's own commits among a range's, oldest first: from the range's tip (the one commit that is no
 * other's parent), each commit's first parent, as `git log --first-parent` walks. A pull request
 * lands as a merge commit, so GitHub's compare also lists its branch's own commits.
 */
export function firstParentLine(commits: Commit[]): Commit[] {
  const bySha = new Map(commits.map((commit) => [commit.sha, commit]));
  const parents = new Set(commits.flatMap((c) => c.parents.map((p) => p.sha)));
  const line: Commit[] = [];
  let at = commits.findLast((commit) => !parents.has(commit.sha));
  while (at) {
    line.push(at);
    at = bySha.get(at.parents[0]?.sha ?? "");
  }
  return line.reverse();
}

/**
 * Every commit of GitHub's compare of two commits. One answer holds at most 250, the oldest, and the
 * tip only on the last page
 * (https://docs.github.com/en/rest/commits/commits#compare-two-commits).
 */
export function comparedCommits(
  get: (path: string) => { ahead_by: number; commits: Commit[] },
  compare: string,
): Commit[] {
  const commits: Commit[] = [];
  for (let page = 1; ; page++) {
    const answer = get(`${compare}?per_page=100&page=${page}`);
    commits.push(...answer.commits);
    if (commits.length >= answer.ahead_by) return commits;
    if (answer.commits.length === 0)
      throw new Error(
        `${compare} gave ${commits.length} of its ${answer.ahead_by} commits`,
      );
  }
}

export type Culprit =
  | { kind: "pinned"; sha: string; green: string; firstRed: string }
  | { kind: "suspects"; suspects: string[]; green: string; firstRed: string }
  | { kind: "unknown"; why: string };

/**
 * The culprit, from the commits after the green base (oldest first, as GitHub's compare lists them,
 * up to and including the red run's commit) and each commit's runs of the workflow. A commit with a
 * passing run starts the search again after it; one with no finished verdict (no run, cancelled,
 * superseded, still going) is a suspect; the first red one ends it. One suspect is the culprit.
 *
 * Only main's own commits count (`firstParentLine`). A merge commit brings its branch's commits into
 * the compare, and none of them has a push run on main: each would be one more suspect, and no merged
 * pull request would ever be pinned.
 *
 * A run in `timedOut` is red: its job hit its time limit, which GitHub concludes `cancelled`
 * (scripts/timed-out.ts; found 12 December 2026, when this read such a commit as untested).
 * `timedOutBetween` finds them.
 */
export function findCulprit(
  red: Run,
  mainRuns: Run[],
  commits: Commit[],
  timedOut: ReadonlySet<number> = new Set(),
): Culprit {
  const green = greenBase(red, mainRuns);
  if (!green)
    return {
      kind: "unknown",
      why: "no earlier push run of this workflow on main passed, among the runs read",
    };
  const verdict = (sha: string): "green" | "red" | "untested" => {
    const runs = mainRuns.filter(
      (run) =>
        onMain(run) &&
        run.workflow_id === red.workflow_id &&
        run.head_sha === sha &&
        run.status === "completed",
    );
    if (runs.some((run) => run.conclusion === "success")) return "green";
    if (
      runs.some((run) => RED.has(run.conclusion ?? "") || timedOut.has(run.id))
    )
      return "red";
    return "untested";
  };
  let suspects: string[] = [];
  for (const commit of firstParentLine(commits)) {
    const state = verdict(commit.sha);
    if (state === "green") {
      suspects = [];
      continue;
    }
    suspects.push(commit.sha);
    if (state === "red") {
      const firstRed = commit.sha;
      const only = suspects[0];
      if (suspects.length === 1 && only)
        return { kind: "pinned", sha: only, green: green.head_sha, firstRed };
      return { kind: "suspects", suspects, green: green.head_sha, firstRed };
    }
  }
  return {
    kind: "unknown",
    why: `no commit between ${short(green.head_sha)} and ${short(red.head_sha)} has a red run`,
  };
}

/** How many cancelled runs between the green base and the red run have their jobs read. */
export const PROBED_RUNS = 5;

/**
 * The cancelled push runs of the workflow between the green base and the red run that hit their time
 * limit (scripts/timed-out.ts): those not replaced while they waited, newest first, at most
 * PROBED_RUNS, each one request for its jobs and one for each cancelled job's annotations. A run past
 * the cap stays untested, which only adds a suspect: the culprit search never pins a commit on a
 * verdict it did not read.
 */
export function timedOutBetween(
  red: Run,
  green: Run | undefined,
  mainRuns: Run[],
  read: {
    jobs: (run: Run) => ListedJob[];
    annotations: (checkRun: string) => Annotation[];
  },
): Set<number> {
  const runs = byNewest(
    mainRuns.filter(
      (run) => onMain(run) && run.workflow_id === red.workflow_id,
    ),
  );
  const between = runs
    .filter(
      (run) =>
        isNewer(red, run) &&
        (!green || isNewer(run, green)) &&
        run.status === "completed" &&
        run.conclusion === "cancelled" &&
        // Replaced while it waited: it never started, so it has no jobs to read.
        !replacedWhileWaiting(run, runs),
    )
    .slice(0, PROBED_RUNS);
  return new Set(
    between
      .filter((run) => timedOutJob(read.jobs(run), read.annotations))
      .map((run) => run.id),
  );
}

/** The jobs that failed, in the attempt read. */
export const failedJobs = (jobs: Job[]) =>
  jobs.filter((job) => RED.has(job.conclusion ?? ""));

/** Says, in the issue's and the revert's body, which red this is: one issue per culprit. */
export const marker = (workflowId: number, key: string) =>
  `<!-- main-red-revert ${workflowId}:${key} -->`;

export function revertBody(o: {
  run: Run;
  jobs: Job[];
  culpritSha: string;
  pr?: { number: number; title: string };
  green: string;
}): string {
  const failed = failedJobs(o.jobs);
  return [
    `Main went red: **${o.run.name}** failed on ${short(o.run.head_sha)}, again after its failed jobs ran once more, so it is not a flake.`,
    "",
    `This reverts ${o.pr ? `#${o.pr.number} (${short(o.culpritSha)})` : short(o.culpritSha)}, the one commit after ${short(o.green)}, the last commit whose run passed.`,
    "",
    "Failed jobs:",
    ...failed.map((job) => `- [${job.name}](${job.html_url})`),
    "",
    `Run: ${o.run.html_url}`,
    "",
    `To fix forward instead, close this and label the original pull request \`${FIX_FORWARD}\`.`,
    "",
    marker(o.run.workflow_id, o.culpritSha),
  ].join("\n");
}

export function issueBody(o: {
  run: Run;
  jobs: Job[];
  culprit: Culprit;
  prs: { sha: string; number?: number; author?: string }[];
  revertUrl?: string;
  revertProblem?: string;
}): string {
  const failed = failedJobs(o.jobs);
  const c = o.culprit;
  const who = (sha: string) => {
    const pr = o.prs.find((p) => p.sha === sha);
    return pr?.number
      ? `#${pr.number} by @${pr.author} (${short(sha)})`
      : short(sha);
  };
  const lines = [
    `**${o.run.name}** is red on main at ${short(o.run.head_sha)}, again after its failed jobs ran once more.`,
    "",
    "Failed jobs:",
    ...failed.map((job) => `- [${job.name}](${job.html_url})`),
    "",
    `Run: ${o.run.html_url}`,
    "",
  ];
  if (c.kind === "pinned") {
    lines.push(
      `Culprit: ${who(c.sha)}, the one commit after ${short(c.green)}, whose run passed.`,
    );
    if (o.revertUrl) lines.push(`Revert: ${o.revertUrl}`);
    if (o.revertProblem)
      lines.push(
        `No revert pull request: ${o.revertProblem}. Revert by hand: \`git revert ${c.sha}\`.`,
      );
  } else if (c.kind === "suspects") {
    lines.push(
      `No revert: ${c.suspects.length} commits since ${short(c.green)} (the last that passed) have no verdict of their own (cancelled or superseded runs), so the culprit is one of:`,
      ...c.suspects.map((sha) => `- ${who(sha)}`),
      "",
      "Find which one (rerun the failed job's test on each), then revert it or fix forward.",
    );
  } else {
    lines.push(`No culprit found: ${c.why}.`);
  }
  lines.push(
    "",
    marker(
      o.run.workflow_id,
      c.kind === "pinned"
        ? c.sha
        : c.kind === "suspects"
          ? c.green
          : o.run.head_sha,
    ),
  );
  return lines.join("\n");
}

// --- GitHub ------------------------------------------------------------------------------------

function run(
  cmd: string[],
  input?: string,
  env?: Record<string, string>,
): { ok: boolean; out: string } {
  const result = Bun.spawnSync(cmd, {
    env: env ? { ...process.env, ...env } : undefined,
    stdin: input === undefined ? "ignore" : new TextEncoder().encode(input),
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    ok: result.exitCode === 0,
    out: (result.exitCode === 0 ? result.stdout : result.stderr)
      .toString()
      .trim(),
  };
}

/** Through scripts/gh.sh, which tries a blip again and waits out a rate limit as GitHub says. */
function gh(
  args: string[],
  input?: string,
  env?: Record<string, string>,
): string {
  const result = run([...GH, ...args], input, env);
  if (result.ok) return result.out;
  throw new Error(`gh ${args.join(" ")} failed: ${result.out}`);
}

const api = <T>(path: string): T => JSON.parse(gh(["api", path])) as T;

/** The red run, from the workflow_run event that started this (no request), else the API. */
function redRun(repo: string, runId: string): Run {
  const path = process.env.GITHUB_EVENT_PATH;
  if (path && existsSync(path)) {
    const event = JSON.parse(readFileSync(path, "utf8")) as {
      workflow_run?: Run;
    };
    if (String(event.workflow_run?.id) === runId)
      return event.workflow_run as Run;
  }
  return api<Run>(`${repo}/actions/runs/${runId}`);
}

function git(args: string[]) {
  const result = run(["git", ...args]);
  if (!result.ok) throw new Error(`git ${args.join(" ")}: ${result.out}`);
  return result.out;
}

interface Pull {
  number: number;
  title: string;
  user: { login: string } | null;
  labels: { name: string }[];
  merged_at: string | null;
}

async function main() {
  const phase = process.argv[process.argv.indexOf("--phase") + 1];
  const dryRun = process.argv.includes("--dry-run");
  const repository = process.env.GITHUB_REPOSITORY ?? "";
  const runId = process.env.RUN_ID ?? "";
  if (!/^[^/]+\/[^/]+$/.test(repository) || !/^\d+$/.test(runId))
    throw new Error("GITHUB_REPOSITORY (owner/name) and RUN_ID are required.");
  if (phase !== "rerun" && phase !== "act")
    throw new Error("--phase rerun|act is required.");
  const repo = `repos/${repository}`;

  const red = redRun(repo, runId);
  const mainRuns = api<{ workflow_runs: Run[] }>(
    `${repo}/actions/workflows/${red.workflow_id}/runs?branch=main&event=push&per_page=100`,
  ).workflow_runs;
  const decision = decide(red, mainRuns);
  console.log(
    `${red.name} ${red.html_url}: ${decision.action}, ${decision.why}.`,
  );
  if (decision.action !== phase) return;

  const green = greenBase(red, mainRuns);
  const commits = green
    ? comparedCommits(
        (path) => api<{ ahead_by: number; commits: Commit[] }>(path),
        `${repo}/compare/${green.head_sha}...${red.head_sha}`,
      )
    : [];
  // A cancelled run between the two may have hit its time limit: red, not untested.
  const timedOut = green
    ? timedOutBetween(red, green, mainRuns, {
        jobs: (run) =>
          api<{ jobs: ListedJob[] }>(
            `${repo}/actions/runs/${run.id}/jobs?filter=latest&per_page=100`,
          ).jobs,
        annotations: (checkRun) =>
          api<Annotation[]>(`${checkRun}/annotations?per_page=100`),
      })
    : new Set<number>();
  const culprit = findCulprit(red, mainRuns, commits, timedOut);
  console.log(`Culprit: ${JSON.stringify(culprit)}`);

  const pullOf = (sha: string): Pull | undefined =>
    api<Pull[]>(`${repo}/commits/${sha}/pulls`).find((p) => p.merged_at);
  const pinnedPull =
    culprit.kind === "pinned" ? pullOf(culprit.sha) : undefined;

  if (phase === "rerun") {
    if (!dryRun)
      gh([
        "api",
        "-X",
        "POST",
        `${repo}/actions/runs/${red.id}/rerun-failed-jobs`,
      ]);
    console.log(`Reran the failed jobs of ${red.html_url}.`);
    if (pinnedPull && !dryRun)
      gh([
        "pr",
        "comment",
        String(pinnedPull.number),
        "--repo",
        repository,
        "--body",
        `Main went red after this merged: **${red.name}** failed at ${short(red.head_sha)} (${red.html_url}). Its failed jobs are running once more to rule out a flake. If they fail again, a revert pull request opens. To fix forward instead, add the \`${FIX_FORWARD}\` label to this pull request now.`,
      ]);
    return;
  }

  // act
  const key =
    culprit.kind === "pinned"
      ? culprit.sha
      : culprit.kind === "suspects"
        ? culprit.green
        : red.head_sha;
  const open = api<{ number: number; body: string | null; html_url: string }[]>(
    `${repo}/issues?labels=${LABEL}&state=open&per_page=100`,
  ).find((issue) => issue.body?.includes(marker(red.workflow_id, key)));
  if (open) {
    console.log(`Already filed: ${open.html_url}.`);
    return;
  }
  const jobs = api<{ jobs: Job[] }>(
    `${repo}/actions/runs/${red.id}/jobs?filter=latest&per_page=100`,
  ).jobs;

  const suspects =
    culprit.kind === "pinned"
      ? [culprit.sha]
      : culprit.kind === "suspects"
        ? culprit.suspects
        : [];
  const prs = suspects.map((sha) => {
    const pull = culprit.kind === "pinned" ? pinnedPull : pullOf(sha);
    return { sha, number: pull?.number, author: pull?.user?.login };
  });

  if (!dryRun)
    for (const [name, color, description] of [
      [
        LABEL,
        "B60205",
        "Main went red: the revert, or the issue naming the culprit",
      ],
      [
        FIX_FORWARD,
        "0E8A16",
        "Main went red after this merged: fix forward, do not revert",
      ],
    ] as const)
      gh([
        "label",
        "create",
        name,
        "--repo",
        repository,
        "--color",
        color,
        "--description",
        description,
        "--force",
      ]);

  let revertUrl: string | undefined;
  let revertProblem: string | undefined;
  if (culprit.kind === "pinned") {
    const labels = pinnedPull?.labels.map((l) => l.name) ?? [];
    if (labels.includes(FIX_FORWARD)) {
      revertProblem = `#${pinnedPull?.number} is labelled \`${FIX_FORWARD}\``;
    } else if (!dryRun) {
      const branch = `main-red-revert/${short(culprit.sha)}`;
      const commit = commits.find((c) => c.sha === culprit.sha);
      try {
        git(["config", "user.name", "github-actions[bot]"]);
        git([
          "config",
          "user.email",
          "41898282+github-actions[bot]@users.noreply.github.com",
        ]);
        // Through scripts/retry.sh: one stalled connection to github.com must not cost the revert.
        const fetched = run([
          "bash",
          `${import.meta.dir}/retry.sh`,
          "git",
          "fetch",
          "--quiet",
          "--depth=100",
          "origin",
          "main",
        ]);
        if (!fetched.ok)
          throw new Error(`Could not fetch origin/main: ${fetched.out}`);
        git(["checkout", "--quiet", "-B", branch, "origin/main"]);
        git([
          "revert",
          "--no-edit",
          ...((commit?.parents.length ?? 1) > 1 ? ["-m", "1"] : []),
          culprit.sha,
        ]);
        // Pushed and opened with the CI App's token (BOT_PR_TOKEN; the workflow puts it in git's
        // credentials too): a push or pull request GITHUB_TOKEN makes starts no checks, and a revert
        // that waits for a person keeps main red.
        git(["push", "--force", "origin", `HEAD:refs/heads/${branch}`]);
        const botToken = process.env.BOT_PR_TOKEN ?? "";
        if (!botToken)
          console.log(
            "::error::BOT_PR_TOKEN is empty: the revert is opened with GITHUB_TOKEN, so its checks start only when a person closes and reopens it.",
          );
        const title = pinnedPull
          ? `Revert "${pinnedPull.title}" (#${pinnedPull.number}): main is red`
          : `Revert ${short(culprit.sha)}: main is red`;
        revertUrl = gh(
          [
            "pr",
            "create",
            "--repo",
            repository,
            "--base",
            "main",
            "--head",
            branch,
            "--label",
            LABEL,
            "--title",
            title,
            "--body-file",
            "-",
          ],
          revertBody({
            run: red,
            jobs,
            culpritSha: culprit.sha,
            pr: pinnedPull,
            green: culprit.green,
          }),
          botToken ? { GH_TOKEN: botToken } : undefined,
        );
        if (process.env.AUTO_MERGE === "true")
          gh([
            "pr",
            "merge",
            revertUrl,
            "--repo",
            repository,
            "--auto",
            // The repository allows merge commits only.
            "--merge",
          ]);
      } catch (error) {
        revertProblem = `the revert did not apply or push (${error instanceof Error ? error.message.split("\n")[0] : String(error)})`;
        console.log(`::warning::${revertProblem}`);
      }
    }
  }

  const body = issueBody({
    run: red,
    jobs,
    culprit,
    prs,
    revertUrl,
    revertProblem,
  });
  const title =
    culprit.kind === "pinned"
      ? `Main is red: ${red.name} broke at ${short(culprit.sha)}${pinnedPull ? ` (#${pinnedPull.number})` : ""}`
      : `Main is red: ${red.name} failed at ${short(red.head_sha)}`;
  const authors = [
    ...new Set(prs.map((p) => p.author).filter(Boolean)),
  ] as string[];
  if (dryRun) {
    console.log(`Issue: ${title}\n${body}`);
    return;
  }
  const create = (withAssignees: boolean) =>
    gh(
      [
        "issue",
        "create",
        "--repo",
        repository,
        "--label",
        LABEL,
        "--title",
        title,
        "--body-file",
        "-",
        ...(withAssignees ? authors.flatMap((a) => ["--assignee", a]) : []),
      ],
      body,
    );
  let issueUrl: string;
  try {
    issueUrl = create(authors.length > 0);
  } catch {
    // An author who cannot be assigned (a bot, someone gone) leaves the issue unassigned.
    issueUrl = create(false);
  }
  console.log(
    `Issue: ${issueUrl}${revertUrl ? `; revert: ${revertUrl}` : ""}.`,
  );
  if (pinnedPull)
    gh([
      "pr",
      "comment",
      String(pinnedPull.number),
      "--repo",
      repository,
      "--body",
      `Main is still red after a rerun: **${red.name}** (${red.html_url}). ${revertUrl ? `Revert: ${revertUrl}. ` : ""}Issue: ${issueUrl}`,
    ]);
  const out = process.env.GITHUB_OUTPUT;
  if (out)
    appendFileSync(out, `issue=${issueUrl}\nrevert=${revertUrl ?? ""}\n`);
}

if (import.meta.main) {
  main().catch((error) => {
    console.error(
      `::error::${error instanceof Error ? error.message : String(error)}`,
    );
    process.exit(1);
  });
}
