/**
 * Stop a pull request's checks at the first failure (.github/workflows/ci-stop.yml).
 *
 * A job that fails on a pull request from this repository leaves a mark on its run: its last step,
 * .github/actions/stop-on-failure, uploads an artifact named STOP_ARTIFACT. This watches the pull
 * request's runs of the workflows it is given and, the moment one carries the mark, cancels that run.
 * When the marked run is the primary workflow's (CI, whose `verify` is the required check), it
 * cancels the pull request's other watched runs on the same commit too, since the pull request
 * cannot merge anyway. A mark on any other run cancels only that run: those checks are not required,
 * so their failure must not turn the required one red.
 *
 * Why a watcher in a workflow of its own, rather than `gh run cancel` in the failing job: cancelling
 * needs `actions: write`, and CI is also called by the release (publish-release.yml), whose call
 * grants `actions: read`. A called job cannot ask for more than its caller grants, so a CI job that
 * asked for it would stop the release's call of CI from starting at all.
 *
 * The token's requests: GITHUB_TOKEN's requests are an hourly budget for the whole repository,
 * shared by every run. Every poll is a conditional request (If-None-Match), which costs nothing when GitHub
 * answers 304 Not Modified, and the mark is read by its artifact's name, which does not change until
 * a job fails. So a watch spends a handful of requests, whatever the run's length. When the
 * repository's remaining requests fall under RESERVE, it stops watching and leaves the runs alone.
 *
 * Usage: bun scripts/ci-stop.ts
 *
 * Env: GITHUB_REPOSITORY, GH_TOKEN (actions: write), HEAD_SHA (the pull request's head commit),
 * WORKFLOWS (the workflow files to watch, comma separated, the primary one first).
 */

/** The artifact a failing job uploads. .github/actions/stop-on-failure names it. */
export const STOP_ARTIFACT = "stop-on-failure";

/** How long after the watch starts a watched workflow's run may still appear. */
export const DISCOVERY_SECONDS = 90;

/** How often the marks are read. A 304 is free, so this is what sets how soon a failure stops. */
export const POLL_SECONDS = 5;

/** How often a run's status is read, to know when the watch is over. */
export const STATUS_SECONDS = 30;

/**
 * How long a marked run's failing job is given to finish before the run is cancelled. Cancelling
 * while it still runs its last steps would record it as cancelled rather than failed, and the pull
 * request would show no red job naming the failure. Its last steps take seconds.
 */
export const SETTLE_SECONDS = 45;

/** The repository's requests this leaves for everything else. */
export const RESERVE = 200;

/** A watch never outlives this, whatever the runs do. */
export const MAX_MINUTES = 85;

export type Run = {
  id: number;
  path: string;
  event: string;
  status: string;
  head_sha: string;
};

/**
 * The runs to watch: for each watched workflow, its newest pull request run at this commit. A
 * workflow file's path can carry the ref it ran from (".github/workflows/ci.yml@refs/pull/1/merge").
 */
export function watchedRuns(
  runs: Run[],
  workflows: string[],
  headSha: string,
): Run[] {
  const newest = new Map<string, Run>();
  for (const run of runs) {
    const path = run.path.split("@")[0];
    if (
      run.event !== "pull_request" ||
      run.head_sha !== headSha ||
      !workflows.includes(path)
    )
      continue;
    const seen = newest.get(path);
    if (!seen || run.id > seen.id) newest.set(path, run);
  }
  return workflows.flatMap((path) => newest.get(path) ?? []);
}

export type Job = {
  name: string;
  status: string;
  conclusion: string | null;
  steps?: { conclusion: string | null }[];
};

/** A job with a failed step that is still running its last steps, so not yet recorded as failed. */
export function stillFinishing(jobs: Job[]): boolean {
  return jobs.some(
    (job) =>
      job.status !== "completed" &&
      (job.steps ?? []).some((step) => step.conclusion === "failure"),
  );
}

/**
 * The jobs that failed, by name, for the log. A job that has just left its mark is usually still
 * running (the mark is its last step), so a failed step counts as well as a failed job.
 */
export function failedJobs(jobs: Job[]): string[] {
  return jobs
    .filter(
      (job) =>
        job.conclusion === "failure" ||
        (job.steps ?? []).some((step) => step.conclusion === "failure"),
    )
    .map((job) => job.name);
}

/**
 * What a mark cancels: the marked run, and when it is the primary workflow's, every watched run
 * still going. Runs already over, and runs this already cancelled, are left out.
 */
export function toCancel(
  marked: Run,
  watched: Run[],
  primary: string,
  cancelled: Set<number>,
): Run[] {
  const live = (run: Run) =>
    run.status !== "completed" && !cancelled.has(run.id);
  const targets =
    marked.path.split("@")[0] === primary
      ? watched
      : watched.filter((run) => run.id === marked.id);
  return targets.filter(live);
}

/**
 * The watch is over once every watched run is over or cancelled, and no new one can still appear.
 * A watch that found no run at all is over too: none of the watched workflows ran on this commit.
 */
export function watchIsOver(
  watched: Run[],
  cancelled: Set<number>,
  secondsSinceStart: number,
): boolean {
  return (
    secondsSinceStart >= DISCOVERY_SECONDS &&
    watched.every((run) => run.status === "completed" || cancelled.has(run.id))
  );
}

// ---------------------------------------------------------------------------------------------

type Answer<T> = { status: number; body?: T };

function client(repository: string, token: string) {
  const etags = new Map<string, string>();
  const bodies = new Map<string, unknown>();
  let remaining = Number.POSITIVE_INFINITY;
  let counted = 0;

  async function request<T>(
    method: string,
    path: string,
    conditional = true,
  ): Promise<Answer<T>> {
    const url = `https://api.github.com/repos/${repository}/${path}`;
    const headers: Record<string, string> = {
      authorization: `Bearer ${token}`,
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
    };
    const etag = etags.get(url);
    if (conditional && etag) headers["if-none-match"] = etag;
    const response = await fetch(url, { method, headers });
    const left = response.headers.get("x-ratelimit-remaining");
    if (left !== null) remaining = Number(left);
    if (response.status === 304)
      return { status: 200, body: bodies.get(url) as T };
    counted++;
    const text = await response.text();
    if (!response.ok) return { status: response.status };
    const body = text ? (JSON.parse(text) as T) : undefined;
    const tag = response.headers.get("etag");
    if (conditional && tag && method === "GET") {
      etags.set(url, tag);
      bodies.set(url, body);
    }
    return { status: response.status, body };
  }

  return {
    request,
    get remaining() {
      return remaining;
    },
    get counted() {
      return counted;
    },
  };
}

async function main() {
  const repository = process.env.GITHUB_REPOSITORY ?? "";
  const token = process.env.GH_TOKEN ?? "";
  const headSha = process.env.HEAD_SHA ?? "";
  const workflows = (process.env.WORKFLOWS ?? "")
    .split(",")
    .map((path) => path.trim())
    .filter(Boolean);
  if (!repository || !token || !headSha || workflows.length === 0) {
    console.error(
      "GITHUB_REPOSITORY, GH_TOKEN, HEAD_SHA and WORKFLOWS must be set.",
    );
    process.exit(2);
  }
  const primary = workflows[0];
  const api = client(repository, token);
  const started = Date.now();
  const elapsed = () => (Date.now() - started) / 1000;
  const cancelled = new Set<number>();
  const summary: string[] = [];
  let watched: Run[] = [];
  let lastStatus = Number.NEGATIVE_INFINITY;
  let lastDiscovery = Number.NEGATIVE_INFINITY;

  while (elapsed() < MAX_MINUTES * 60) {
    if (api.remaining < RESERVE) {
      console.log(
        `::notice::The repository has ${api.remaining} API requests left this hour, under the ${RESERVE} this leaves for everything else, so the checks run to the end.`,
      );
      break;
    }

    // New runs: only while one can still appear, every few polls.
    if (
      elapsed() < DISCOVERY_SECONDS + POLL_SECONDS &&
      elapsed() - lastDiscovery >= 15
    ) {
      lastDiscovery = elapsed();
      const listed = await api.request<{ workflow_runs: Run[] }>(
        "GET",
        `actions/runs?head_sha=${headSha}&event=pull_request&per_page=100`,
      );
      const found = watchedRuns(
        listed.body?.workflow_runs ?? [],
        workflows,
        headSha,
      );
      for (const run of found)
        if (!watched.some((known) => known.id === run.id))
          console.log(`Watching run ${run.id} (${run.path}).`);
      // A run already known keeps the status read most recently.
      watched = found.map(
        (run) => watched.find((known) => known.id === run.id) ?? run,
      );
    }

    // Each run still going: read its status now and then, and its mark every poll.
    const readStatus = elapsed() - lastStatus >= STATUS_SECONDS;
    if (readStatus) lastStatus = elapsed();
    for (const run of watched) {
      if (run.status === "completed" || cancelled.has(run.id)) continue;
      if (readStatus) {
        const now = await api.request<Run>("GET", `actions/runs/${run.id}`);
        if (now.body) run.status = now.body.status;
        if (run.status === "completed") continue;
      }
      const marks = await api.request<{ total_count: number }>(
        "GET",
        `actions/runs/${run.id}/artifacts?name=${STOP_ARTIFACT}&per_page=1`,
      );
      if (!marks.body?.total_count) continue;

      const readJobs = async () =>
        (
          await api.request<{ jobs: Job[] }>(
            "GET",
            `actions/runs/${run.id}/jobs?filter=latest&per_page=100`,
            false,
          )
        ).body?.jobs ?? [];
      let jobs = await readJobs();
      const settle = Date.now() + SETTLE_SECONDS * 1000;
      while (stillFinishing(jobs) && Date.now() < settle) {
        await Bun.sleep(3000);
        jobs = await readJobs();
      }
      const names = failedJobs(jobs);
      const why = names.length ? names.join(", ") : "a job";
      for (const target of toCancel(run, watched, primary, cancelled)) {
        const answer = await api.request(
          "POST",
          `actions/runs/${target.id}/cancel`,
          false,
        );
        cancelled.add(target.id);
        const line =
          answer.status === 202
            ? `Cancelled run ${target.id} (${target.path}): ${why} failed in run ${run.id}.`
            : answer.status === 409
              ? `Run ${target.id} (${target.path}) was already over.`
              : `Could not cancel run ${target.id} (${target.path}): HTTP ${answer.status}.`;
        console.log(line);
        summary.push(`- ${line}`);
      }
      cancelled.add(run.id);
    }

    if (watchIsOver(watched, cancelled, elapsed())) break;
    await Bun.sleep(POLL_SECONDS * 1000);
  }

  console.log(
    `Done after ${Math.round(elapsed())}s, ${api.counted} counted requests, ${api.remaining} left this hour.`,
  );
  const file = process.env.GITHUB_STEP_SUMMARY;
  if (file)
    await Bun.write(
      file,
      summary.length
        ? `Stopped at the first failure:\n\n${summary.join("\n")}\n`
        : "Nothing failed, so nothing was stopped.\n",
    );
}

if (import.meta.main) await main();
