/** Final, read-only PR gate. A deferred run cannot become a ready validation by waiting. */
import { readFileSync } from "node:fs";
import { GH } from "./gh";

export type Need = { result: string; outputs?: Record<string, string> };
export type Needs = Record<string, Need>;
export type Pull = {
  number: number;
  state: string;
  draft: boolean;
  head: { sha: string; ref: string; repo: { full_name: string } };
  base: { ref: string; sha: string };
};
export type Run = {
  id: number;
  head_sha: string;
  head_branch: string | null;
  head_repository: { full_name: string } | null;
  event: string;
  pull_requests: { number: number }[];
};

// Keep the selection decision intact: false means unchanged inputs already passed or no
// applicable paths. True means this run owes a successful job, never a skipped one.
export const selectedJobs: Record<string, string[]> = {
  static: ["static"],
  api: ["api", "release_policy"],
  mobile: ["mobile"],
  "app-browser": ["app_browser"],
  "app-browser-webkit": ["app_browser_webkit"],
  "app-browser-desktop": ["app_browser"],
  "app-browser-soak": ["app_browser_webkit"],
  test: ["suite"],
  "test-total": ["suite"],
  "changed-tests": ["partial"],
  startup: ["startup"],
  "langgraph-ts": ["langgraph_ts"],
  "python-harness": ["python_harness"],
  "python-harness-compose": ["python_harness"],
  build: ["build"],
  "component-list": ["components"],
  "component-dockerfiles": ["components"],
};

export function requireJobs(
  needs: Needs,
  sameRepository: boolean,
  full: boolean,
) {
  const outputs = needs.changes?.outputs ?? {};
  if (outputs.draft !== "false")
    throw new Error("This run deferred draft validation.");
  const required = new Set(["changes", "budget", "watched"]);
  if (sameRepository) required.add("server");
  for (const [job, flags] of Object.entries(selectedJobs)) {
    for (const flag of flags)
      if (!["true", "false"].includes(outputs[flag] ?? ""))
        throw new Error(`Missing selection output: ${flag}`);
    if (
      flags.some((flag) => outputs[flag] === "true") ||
      (full && job.startsWith("component-"))
    )
      required.add(job);
    if (!needs[job]) throw new Error(`Missing dependency: ${job}`);
  }
  for (const job of ["settle", "server", ...required]) {
    if (!needs[job]) throw new Error(`Missing dependency: ${job}`);
  }
  for (const [job, need] of Object.entries(needs)) {
    if (
      required.has(job)
        ? need.result !== "success"
        : !["success", "skipped"].includes(need.result)
    )
      throw new Error(
        `${job} reported ${need.result}; selected checks must succeed.`,
      );
  }
}

export function requireCurrent(
  event: Pull,
  current: Pull,
  runId: number,
  runs: Run[],
) {
  if (
    event.draft !== false ||
    current.draft !== false ||
    current.state !== "open"
  )
    throw new Error(
      "This must be an open, ready pull request and a ready event.",
    );
  if (
    !event.head.sha ||
    !event.head.ref ||
    !event.head.repo?.full_name ||
    !event.base.ref ||
    current.number !== event.number ||
    current.head.sha !== event.head.sha ||
    current.head.ref !== event.head.ref ||
    current.head.repo?.full_name !== event.head.repo.full_name ||
    current.base.ref !== event.base.ref
  )
    throw new Error(
      "The pull request head or target changed; wait for its current validation.",
    );
  // The checkout is the event's merge tree, recorded by changes. Main's moving tip is guarded
  // separately; do not turn the repository's non-strict rules into a rebase requirement here.
  const own = runs.find((run) => run.id === runId);
  const matchesHead = (run: Run) =>
    run.event === "pull_request" &&
    run.head_sha === event.head.sha &&
    run.head_branch === event.head.ref &&
    run.head_repository?.full_name === event.head.repo.full_name;
  if (
    !own ||
    !matchesHead(own) ||
    !Array.isArray(own.pull_requests) ||
    own.pull_requests.length > 1 ||
    (own.pull_requests.length === 1 &&
      own.pull_requests[0]?.number !== event.number) ||
    runs.some((run) => {
      if (run.id <= runId || (run.event && run.event !== "pull_request"))
        return false;
      if (run.head_sha && run.head_sha !== event.head.sha) return false;
      if (run.head_branch && run.head_branch !== event.head.ref) return false;
      if (
        run.head_repository?.full_name &&
        run.head_repository.full_name !== event.head.repo.full_name
      )
        return false;
      // GitHub can omit associations for fork runs. The current run's ID is bound
      // to its event. A newer possible match must hold the gate if identity is unclear.
      return (
        !Array.isArray(run.pull_requests) ||
        run.pull_requests.length === 0 ||
        run.pull_requests.some(
          (pr) =>
            !Number.isSafeInteger(pr?.number) || pr.number === event.number,
        )
      );
    })
  )
    throw new Error(
      "This run is superseded or cannot be found; wait for the latest CI run.",
    );
}

/** Only bounded result/selection scalars cross the process environment, never test file lists. */
export function readNeeds(env: Record<string, string | undefined>): Needs {
  const needs: Needs = {};
  const outputs: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (key.startsWith("RESULT_"))
      needs[key.slice(7).toLowerCase().replaceAll("_", "-")] = {
        result: value ?? "",
      };
    if (key.startsWith("SELECT_"))
      outputs[key.slice(7).toLowerCase()] = value ?? "";
  }
  if (needs.changes) needs.changes.outputs = outputs;
  return needs;
}

function api<T>(path: string): T {
  const result = Bun.spawnSync([...GH, "api", path], {
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.exitCode !== 0)
    throw new Error(`Could not read current validation metadata: ${path}`);
  return JSON.parse(result.stdout.toString()) as T;
}

if (import.meta.main) {
  const event = JSON.parse(
    readFileSync(process.env.GITHUB_EVENT_PATH as string, "utf8"),
  ) as {
    pull_request: Pull & { labels: { name: string }[] };
  };
  const repository = process.env.GITHUB_REPOSITORY as string;
  const pull = event.pull_request;
  requireJobs(
    readNeeds(process.env),
    pull.head.repo.full_name === repository,
    pull.labels.some((label) => label.name === "full-ci"),
  );
  const runId = Number(process.env.GITHUB_RUN_ID);
  const own = api<{ workflow_id: number }>(
    `repos/${repository}/actions/runs/${runId}`,
  );
  // Bounded read. If a very old attempt falls off this page, it cannot pass.
  const runs = api<{ workflow_runs: Run[] }>(
    `repos/${repository}/actions/workflows/${own.workflow_id}/runs?head_sha=${pull.head.sha}&event=pull_request&per_page=100`,
  ).workflow_runs;
  const current = api<Pull>(`repos/${repository}/pulls/${pull.number}`);
  requireCurrent(pull, current, runId, runs);
  console.log("Current ready validation and every selected dependency passed.");
}
