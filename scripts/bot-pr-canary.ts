#!/usr/bin/env bun
/**
 * The live check that a bot's pull request starts main's required checks by itself.
 *
 * The release PR, the merge back, the main images move, the main-red revert and the model lock
 * refresh are pushed and opened with the CopilotKit CI App's token, because a push or pull request
 * GITHUB_TOKEN makes starts no workflow, and a ruleset never counts a dispatched run
 * (scripts/bot-prs.test.ts). That rests on GitHub, on the App's installation and on its key, which
 * no test of our files can see. So this does what those jobs do, the same way: an empty commit on
 * main, on a branch of its own, pushed and opened as a pull request with the App's token. It then
 * waits for the `release freeze` check, one main requires, to start on that commit from a
 * pull_request run, and says how long that took. Then it cancels every run the pull request
 * started, and waits until each has ended and no new one has come, before it closes the pull request
 * and deletes the branch: a run that queued after a single sweep was left running (11 Dec 2026).
 * No check within five minutes, or a run still going after the settle limit, fails the
 * run.
 *
 * Usage: `bun scripts/bot-pr-canary.ts`. Env: GH_TOKEN (the App's token: contents and pull requests
 * write), READ_TOKEN (this run's GITHUB_TOKEN: actions write, checks and pull requests read), GITHUB_REPOSITORY,
 * GITHUB_RUN_ID.
 */
import { appendFileSync } from "node:fs";
import { GH } from "./gh";

const CHECK = "release freeze";
const LIMIT_MS = 5 * 60_000;
const EVERY_MS = 10_000;
/** No run counts as the last before this long after the pull request opened. */
export const SETTLE_FLOOR_MS = 60_000;
/** Polls in a row that must see the same runs, all ended. */
export const QUIET_POLLS = 3;
const SETTLE_LIMIT_MS = 4 * 60_000;

export interface CanaryRun {
  id: number;
  status: string;
}

/** The runs to cancel: every one not yet ended. */
export function stillGoing(runs: CanaryRun[]): number[] {
  return runs.filter((run) => run.status !== "completed").map((run) => run.id);
}

/**
 * Whether every run the pull request started has ended and none is still to come: past the floor,
 * the last QUIET_POLLS polls saw the same runs, and each had ended.
 */
export function settled(polls: CanaryRun[][], sinceOpenedMs: number): boolean {
  if (sinceOpenedMs < SETTLE_FLOOR_MS || polls.length < QUIET_POLLS)
    return false;
  const recent = polls.slice(-QUIET_POLLS);
  const ids = (runs: CanaryRun[]) =>
    runs
      .map((run) => run.id)
      .sort((a, b) => a - b)
      .join(",");
  const last = recent.at(-1) as CanaryRun[];
  return (
    last.length > 0 &&
    recent.every((runs) => ids(runs) === ids(last)) &&
    stillGoing(last).length === 0
  );
}

function gh(args: string[], token: string, input?: string): string {
  const result = Bun.spawnSync([...GH, ...args], {
    env: { ...process.env, GH_TOKEN: token },
    stdin: input === undefined ? "ignore" : new TextEncoder().encode(input),
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.exitCode === 0) return result.stdout.toString().trim();
  throw new Error(
    `gh ${args.slice(0, 3).join(" ")} failed: ${`${result.stdout}${result.stderr}`.trim()}`,
  );
}

async function main() {
  const repository = process.env.GITHUB_REPOSITORY ?? "";
  const runId = process.env.GITHUB_RUN_ID ?? `${Date.now()}`;
  const app = process.env.GH_TOKEN ?? "";
  const read = process.env.READ_TOKEN ?? "";
  if (!repository || !app || !read)
    throw new Error(
      "GITHUB_REPOSITORY, GH_TOKEN (the App's) and READ_TOKEN are required.",
    );
  const repo = `repos/${repository}`;
  const branch = `bot-pr-canary/${runId}`;

  const main = JSON.parse(gh(["api", `${repo}/commits/main`], read)) as {
    sha: string;
    commit: { tree: { sha: string } };
  };
  const commit = JSON.parse(
    gh(
      ["api", "-X", "POST", `${repo}/git/commits`, "--input", "-"],
      app,
      JSON.stringify({
        message:
          "Bot pull request canary: an empty commit (scripts/bot-pr-canary.ts)",
        tree: main.commit.tree.sha,
        parents: [main.sha],
      }),
    ),
  ) as { sha: string };
  gh(
    [
      "api",
      "-X",
      "POST",
      `${repo}/git/refs`,
      "-f",
      `ref=refs/heads/${branch}`,
      "-f",
      `sha=${commit.sha}`,
    ],
    app,
  );
  let url = "";
  let problem = "";
  let seconds = -1;
  let opened = Date.now();
  try {
    url = gh(
      [
        "pr",
        "create",
        "--repo",
        repository,
        "--base",
        "main",
        "--head",
        branch,
        "--title",
        "Bot pull request canary (closes itself)",
        "--body",
        "Opened with the CopilotKit CI App's token by scripts/bot-pr-canary.ts, to check that a bot's pull request starts main's required checks by itself. It closes itself and deletes its branch.\n\n## Changelog\n\nnone",
      ],
      app,
    );
    const number = url.match(/(\d+)$/)?.[1] ?? "";
    opened = Date.parse(
      JSON.parse(gh(["api", `${repo}/pulls/${number}`], read))
        .created_at as string,
    );
    const deadline = Date.now() + LIMIT_MS;
    while (Date.now() < deadline) {
      const runs = JSON.parse(
        gh(
          [
            "api",
            `${repo}/commits/${commit.sha}/check-runs?check_name=${encodeURIComponent(CHECK)}`,
          ],
          read,
        ),
      ) as { check_runs: { started_at: string }[] };
      const first = runs.check_runs
        .map((r) => Date.parse(r.started_at))
        .filter((t) => !Number.isNaN(t))
        .sort((a, b) => a - b)[0];
      if (first !== undefined) {
        seconds = Math.max(0, Math.round((first - opened) / 1000));
        break;
      }
      await Bun.sleep(EVERY_MS);
    }
    if (seconds < 0)
      problem = `No "${CHECK}" check started on ${url} within ${LIMIT_MS / 60_000} minutes of its opening.`;
  } catch (error) {
    problem = error instanceof Error ? error.message : String(error);
  } finally {
    // Only the start was under test: every run the pull request started is cancelled, including one
    // that queues late, and only once they have all ended do the pull request and branch go.
    try {
      const polls: CanaryRun[][] = [];
      const until = Date.now() + SETTLE_LIMIT_MS;
      while (!settled(polls, Date.now() - opened) && Date.now() < until) {
        const runs = JSON.parse(
          gh(
            [
              "api",
              `${repo}/actions/runs?head_sha=${commit.sha}&per_page=100`,
              "--jq",
              "[.workflow_runs[] | {id, status}]",
            ],
            read,
          ),
        ) as CanaryRun[];
        polls.push(runs);
        // Force: a plain cancel leaves a run's always() jobs going (CI's push budget ran on through
        // four minutes of cancels, 11 Dec 2026). Force-cancel "bypasses conditions that would
        // otherwise cause a workflow execution to continue", as supersede.yml does
        // (https://docs.github.com/en/rest/actions/workflow-runs#force-cancel-a-workflow-run).
        for (const id of stillGoing(runs))
          try {
            gh(
              ["api", "-X", "POST", `${repo}/actions/runs/${id}/force-cancel`],
              read,
            );
          } catch {
            // A run that ended meanwhile cannot be cancelled.
          }
        if (!settled(polls, Date.now() - opened)) await Bun.sleep(EVERY_MS);
      }
      const going = stillGoing(polls.at(-1) ?? []);
      if (!settled(polls, Date.now() - opened))
        problem ||= `Runs still going on ${commit.sha} after ${SETTLE_LIMIT_MS / 60_000} minutes of cancelling: ${going.join(", ") || "new ones kept coming"}.`;
      if (url) gh(["pr", "close", url, "--repo", repository], app);
      gh(["api", "-X", "DELETE", `${repo}/git/refs/heads/${branch}`], app);
    } catch (error) {
      console.log(
        `::warning::Cleaning up ${branch}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  const measured =
    seconds >= 0 ? ` "${CHECK}" started ${seconds}s after ${url} opened.` : "";
  const line = problem
    ? `::error title=Bot pull request canary::${problem}${measured}`
    : `A pull request opened with the CI App's token started "${CHECK}" ${seconds}s after it opened (${url}).`;
  console.log(line);
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `${line.replace(/^::error[^:]*::/, "")}\n`,
    );
  if (problem) process.exit(1);
}

if (import.meta.main) await main();
