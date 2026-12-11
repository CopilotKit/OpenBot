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
 * pull_request run, and says how long that took. Then it cancels the runs, closes the pull request
 * and deletes the branch. No check within five minutes fails the run.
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
    const opened = Date.parse(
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
    // Only the start was under test: its runs are cancelled, and the pull request and branch go.
    try {
      const ids = gh(
        [
          "api",
          `${repo}/actions/runs?head_sha=${commit.sha}&per_page=100`,
          "--jq",
          '.workflow_runs[] | select(.status != "completed") | .id',
        ],
        read,
      )
        .split("\n")
        .filter(Boolean);
      for (const id of ids)
        try {
          gh(["api", "-X", "POST", `${repo}/actions/runs/${id}/cancel`], read);
        } catch {
          // A run that finished meanwhile cannot be cancelled.
        }
      if (url) gh(["pr", "close", url, "--repo", repository], app);
      gh(["api", "-X", "DELETE", `${repo}/git/refs/heads/${branch}`], app);
    } catch (error) {
      console.log(
        `::warning::Cleaning up ${branch}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  const line = problem
    ? `::error title=Bot pull request canary::${problem}`
    : `A pull request opened with the CI App's token started "${CHECK}" ${seconds}s after it opened (${url}).`;
  console.log(line);
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `${line.replace(/^::error[^:]*::/, "")}\n`,
    );
  if (problem) process.exit(1);
}

await main();
