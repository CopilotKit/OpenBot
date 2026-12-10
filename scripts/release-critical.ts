/**
 * WHETHER A PULL REQUEST'S RUN IS RELEASE-CRITICAL, and so takes the reserved runner
 * (OPENBOT_PRIORITY_RUNNER, scripts/runner-class.test.ts), without anyone remembering a label.
 *
 * A pull request is release-critical when the release in flight lists it, by number or by branch, in
 * .github/release-plan.json, or when it carries `release` or `release-blocker`. Both are read when the
 * run starts, not from the event: a re-run replays the event its run started with (GitHub stores the
 * original payload, https://github.blog/changelog/2019-09-30-github-actions-deterministic-re-runs-for-workflows),
 * so a label added or a plan written since would otherwise never count. The plan is read from the
 * BASE branch, never the pull request's own tree, which it could edit to list itself.
 *
 *   bun scripts/release-critical.ts           in a pull request's `changes` job: writes priority=true|false
 *   bun scripts/release-critical.ts rerun     after the plan changes on main: restarts each listed open
 *                                             pull request's unfinished runs, so they move at once
 *
 * A read that fails is not critical, with a warning: the run keeps the shared pool, as before.
 */
import { appendFileSync, existsSync, readFileSync } from "node:fs";

export const PLAN_PATH = ".github/release-plan.json";
export const LABELS = ["release", "release-blocker"];

export type Plan = { release?: string; pulls?: number[]; branches?: string[] };

/** The decision itself, from what the run read. */
export function releaseCritical(input: {
  plan: Plan;
  number: number;
  branch: string;
  labels: string[];
}): { critical: boolean; why: string } {
  if (input.plan.pulls?.includes(input.number))
    return {
      critical: true,
      why: `${PLAN_PATH} lists #${input.number} for ${input.plan.release || "the release in flight"}`,
    };
  if (input.plan.branches?.includes(input.branch))
    return {
      critical: true,
      why: `${PLAN_PATH} lists the branch ${input.branch}`,
    };
  const label = input.labels.find((name) => LABELS.includes(name));
  if (label) return { critical: true, why: `labelled \`${label}\`` };
  return {
    critical: false,
    why: "not in the release plan, and no release label",
  };
}

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

type Context = {
  api: string;
  repository: string;
  token: string;
  fetch: Fetch;
};

const headers = (token: string, accept = "application/vnd.github+json") => ({
  authorization: `Bearer ${token}`,
  accept,
  "x-github-api-version": "2022-11-28",
});

/** The release plan on a branch: an empty one when there is no plan file. */
export async function readPlan(c: Context, ref: string): Promise<Plan> {
  const response = await c.fetch(
    `${c.api}/repos/${c.repository}/contents/${PLAN_PATH}?ref=${encodeURIComponent(ref)}`,
    { headers: headers(c.token, "application/vnd.github.raw+json") },
  );
  if (response.status === 404) return {};
  if (!response.ok)
    throw new Error(
      `reading ${PLAN_PATH} on ${ref} answered ${response.status}`,
    );
  return JSON.parse(await response.text()) as Plan;
}

/** A pull request's labels now, not as its event recorded them. */
export async function readLabels(
  c: Context,
  number: number,
): Promise<string[]> {
  const response = await c.fetch(
    `${c.api}/repos/${c.repository}/issues/${number}/labels?per_page=100`,
    { headers: headers(c.token) },
  );
  if (!response.ok)
    throw new Error(`reading #${number}'s labels answered ${response.status}`);
  return ((await response.json()) as { name: string }[]).map((l) => l.name);
}

type PullRequestEvent = {
  pull_request?: {
    number: number;
    base: { ref: string };
    head: { ref: string };
  };
};

/** The decision for this run: false for anything but a pull request (the event decides those). */
export async function decide(
  c: Context,
  eventName: string,
  event: PullRequestEvent,
): Promise<{ critical: boolean; why: string }> {
  const pull = event.pull_request;
  if (eventName !== "pull_request" || !pull)
    return { critical: false, why: "not a pull request" };
  const [plan, labels] = await Promise.all([
    readPlan(c, pull.base.ref),
    readLabels(c, pull.number),
  ]);
  return releaseCritical({
    plan,
    number: pull.number,
    branch: pull.head.ref,
    labels,
  });
}

type Run = {
  id: number;
  status: string;
  conclusion: string | null;
  event: string;
};

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * After the plan changes on main: each listed open pull request's runs that have not finished are
 * stopped and run again, so their jobs re-decide and move to the reserved runner now. A run that
 * already finished is left alone. Returns what it restarted.
 */
export async function rerunListed(
  c: Context,
  plan: Plan,
  wait = (ms: number) => pause(ms),
): Promise<number[]> {
  const restarted: number[] = [];
  for (const number of plan.pulls ?? []) {
    const pull = await c.fetch(
      `${c.api}/repos/${c.repository}/pulls/${number}`,
      {
        headers: headers(c.token),
      },
    );
    if (!pull.ok) continue;
    const { state, head } = (await pull.json()) as {
      state: string;
      head: { sha: string };
    };
    if (state !== "open") continue;
    const listed = await c.fetch(
      `${c.api}/repos/${c.repository}/actions/runs?head_sha=${head.sha}&event=pull_request&per_page=50`,
      { headers: headers(c.token) },
    );
    if (!listed.ok) continue;
    const runs = (
      (await listed.json()) as { workflow_runs: Run[] }
    ).workflow_runs.filter((run) => run.status !== "completed");
    for (const run of runs)
      await c.fetch(
        `${c.api}/repos/${c.repository}/actions/runs/${run.id}/force-cancel`,
        {
          method: "POST",
          headers: headers(c.token),
        },
      );
    for (const run of runs) {
      // A run can be re-run only once it has completed.
      for (let look = 0; look < 12; look++) {
        const now = await c.fetch(
          `${c.api}/repos/${c.repository}/actions/runs/${run.id}`,
          {
            headers: headers(c.token),
          },
        );
        if (now.ok && ((await now.json()) as Run).status === "completed") break;
        await wait(10_000);
      }
      const rerun = await c.fetch(
        `${c.api}/repos/${c.repository}/actions/runs/${run.id}/rerun`,
        {
          method: "POST",
          headers: headers(c.token),
        },
      );
      if (rerun.ok) restarted.push(run.id);
    }
  }
  return restarted;
}

function context(): Context {
  return {
    api: process.env.GITHUB_API_URL ?? "https://api.github.com",
    repository: process.env.GITHUB_REPOSITORY ?? "",
    token: process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN ?? "",
    fetch: (url, init) => fetch(url, init),
  };
}

if (import.meta.main) {
  const c = context();
  if (process.argv[2] === "rerun") {
    const plan = existsSync(PLAN_PATH)
      ? (JSON.parse(readFileSync(PLAN_PATH, "utf8")) as Plan)
      : {};
    const restarted = await rerunListed(c, plan);
    console.log(
      restarted.length
        ? `Restarted ${restarted.length} run(s) of the listed pull requests: ${restarted.join(", ")}`
        : "No listed pull request had a run in progress.",
    );
  } else {
    const path = process.env.GITHUB_EVENT_PATH;
    const event = (
      path && existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {}
    ) as PullRequestEvent;
    let result: { critical: boolean; why: string };
    try {
      result = await decide(c, process.env.GITHUB_EVENT_NAME ?? "", event);
    } catch (error) {
      result = {
        critical: false,
        why: `could not tell (${(error as Error).message})`,
      };
      console.log(
        `::warning::Release-critical: ${result.why}; this run keeps the shared runners.`,
      );
    }
    const out = process.env.GITHUB_OUTPUT;
    if (out) appendFileSync(out, `priority=${result.critical}\n`);
    const summary = process.env.GITHUB_STEP_SUMMARY;
    if (summary)
      appendFileSync(
        summary,
        `Runner class: ${result.critical ? "release-critical, the reserved runners" : "standard"} (${result.why}).\n`,
      );
    console.log(`priority=${result.critical} (${result.why})`);
  }
}
