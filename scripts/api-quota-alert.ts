#!/usr/bin/env bun
/**
 * Says so when the Actions token's API quota runs low, the way main going red is said
 * (scripts/main-red-revert.ts): one issue, labelled `api-quota`, opened once and left open while the
 * quota is low, closed once it is back. An early step of the CI sweep (.github/workflows/ci-sweep.yml),
 * every tick.
 *
 * WHY. A repository's workflow token has 1,000 REST requests an hour and 1,000 GraphQL points,
 * shared by every workflow (https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api).
 * In another repository running this CI, they ran out about 50 minutes into every hour for a day
 * before anybody saw why checks and gates failed: nothing watched the count. Now a count under
 * LOW_PERCENT of its limit opens the issue the same day, and the sweeps' own reserve
 * (scripts/gh.sh, scripts/fetch-retry.ts) has already stopped them spending into it.
 *
 * Requests: `rate_limit` (free), one list of the open `api-quota` issues, and only on a change, the
 * label, the issue, or its comment and close.
 *
 * Env: GITHUB_REPOSITORY, GH_TOKEN (issues: write). `--dry-run` says what it would do.
 */
import { appendFileSync } from "node:fs";
import { GH } from "./gh";

export const LABEL = "api-quota";
/** Under this share of a limit, the issue opens. */
export const LOW_PERCENT = 20;
/** Over this share of every limit, it closes. */
export const BACK_PERCENT = 50;

export type Bucket = { remaining: number; limit: number; reset: number };
export type Buckets = Record<string, Bucket>;

/** What to do: open the issue, close it, or nothing, from the counts and whether one is open. */
export function decide(
  buckets: Buckets,
  open: boolean,
): "open" | "close" | "none" {
  const shares = Object.values(buckets)
    .filter((b) => b.limit > 0)
    .map((b) => (b.remaining * 100) / b.limit);
  if (shares.some((share) => share < LOW_PERCENT))
    return open ? "none" : "open";
  if (open && shares.every((share) => share > BACK_PERCENT)) return "close";
  return "none";
}

const at = (epoch: number) =>
  new Date(epoch * 1000).toISOString().slice(11, 16).concat("Z");

export function describe(buckets: Buckets): string {
  return Object.entries(buckets)
    .map(
      ([name, b]) =>
        `${name}: ${b.remaining} of ${b.limit} left (${Math.round((b.remaining * 100) / b.limit)}%), resets ${at(b.reset)}`,
    )
    .join("; ");
}

function gh(args: string[], input?: string): string {
  const result = Bun.spawnSync([...GH, ...args], {
    stdin: input === undefined ? "ignore" : new TextEncoder().encode(input),
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.exitCode !== 0)
    throw new Error(
      `gh ${args[0]} ${args[1] ?? ""}: ${result.stderr.toString().trim()}`,
    );
  return result.stdout.toString().trim();
}

async function main() {
  const dryRun = process.argv.includes("--dry-run");
  const repository = process.env.GITHUB_REPOSITORY ?? "";
  if (!/^[^/]+\/[^/]+$/.test(repository)) {
    console.error("GITHUB_REPOSITORY is not set.");
    process.exit(2);
  }
  const { resources } = JSON.parse(gh(["api", "rate_limit"])) as {
    resources: Buckets;
  };
  const buckets: Buckets = {};
  for (const name of ["core", "graphql"])
    if (resources[name]) buckets[name] = resources[name] as Bucket;
  const counts = describe(buckets);
  console.log(`The token's quota: ${counts}.`);
  const issues = JSON.parse(
    gh([
      "api",
      `repos/${repository}/issues?labels=${LABEL}&state=open&per_page=10`,
    ]),
  ) as { number: number; pull_request?: unknown }[];
  const issue = issues.find((one) => !one.pull_request);
  const action = decide(buckets, issue !== undefined);
  const summary = (line: string) => {
    console.log(line);
    if (process.env.GITHUB_STEP_SUMMARY)
      appendFileSync(
        process.env.GITHUB_STEP_SUMMARY,
        `### API quota\n\n${line}\n`,
      );
  };
  if (action === "open") {
    console.log(
      `::warning title=API quota low::The Actions token is under ${LOW_PERCENT}% of its hourly API quota: ${counts}.`,
    );
    if (dryRun) return summary(`Would open the ${LABEL} issue.`);
    gh([
      "label",
      "create",
      LABEL,
      "--repo",
      repository,
      "--color",
      "B60205",
      "--description",
      "The Actions token's API quota ran low: CI's checks and gates may fail for GitHub's sake",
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
        `The Actions token's API quota is under ${LOW_PERCENT}%`,
        "--body-file",
        "-",
      ],
      `The workflow token's API quota is low: ${counts}.\n\nEvery workflow in this repository shares it, so a required check, a gate or a deploy can fail on a rate limit until it resets. The scheduled sweeps already stop at ${30}% (scripts/gh.sh, scripts/fetch-retry.ts). Find what spends it: each CI sweep tick's \`API spend\` notice ranks the workflows by what their runs since the tick before declare (\`per run\` in .github/api-budgets.json) beside the measured count, and says when the measured is past the declared; .github/api-budgets.json also holds each script to its calls. The CI sweep closes this once every count is over ${BACK_PERCENT}% again.`,
    );
    return summary(`Opened ${url}.`);
  }
  if (action === "close" && issue) {
    if (dryRun) return summary(`Would close #${issue.number}.`);
    gh([
      "issue",
      "close",
      String(issue.number),
      "--repo",
      repository,
      "--comment",
      `Back over ${BACK_PERCENT}%: ${counts}.`,
    ]);
    return summary(`Closed #${issue.number}: the quota is back.`);
  }
  summary(
    issue
      ? `#${issue.number} stays open: ${counts}.`
      : `Nothing to say: ${counts}.`,
  );
}

if (import.meta.main) {
  try {
    await main();
  } catch (error) {
    // An alert that cannot read or write is a warning, never a red sweep.
    console.log(
      `::warning title=API quota alert::${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
