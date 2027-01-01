/** GitHub Actions evidence shared by the read-only PR checks and the reuse planner. */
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
  display_title?: string;
  head_branch?: string | null;
  head_repository?: { full_name?: string } | null;
  event: string;
  pull_requests?: { number: number; base?: { ref?: string; sha?: string } }[];
  created_at?: string;
  run_started_at?: string;
  run_attempt?: number;
  status?: string;
  conclusion?: string | null;
  path?: string;
  workflow_id?: number;
};
export type Job = {
  id?: number;
  run_id?: number;
  run_attempt?: number;
  head_sha?: string;
  name: string;
  status?: string;
  conclusion: string | null;
  steps?: { name: string; conclusion: string | null; status?: string }[];
};

export const SHA = /^[a-f0-9]{40}$/;
const EVENT_SCHEMA = "Validation event schema v2";
const EVENT_PREFIX = "Validation event: ";
const eventMarker = (job: { name?: string }) =>
  job.name === EVENT_SCHEMA || job.name?.startsWith(EVENT_PREFIX);

export function validationEvent(
  jobs: { name?: string; status?: string; conclusion?: string | null }[],
  run?: Pick<Run, "display_title" | "event">,
) {
  const markers = jobs.filter(eventMarker);
  const marker = markers.length === 1 ? markers[0] : undefined;
  if (marker?.status !== "completed" || marker.conclusion !== "skipped") return;
  // A plain PR title can also look like a receipt. Require the static marker
  // from these exact attempt jobs before reading the workflow-defined run-name.
  const receipt =
    marker.name === EVENT_SCHEMA
      ? run?.event === "pull_request"
        ? run.display_title
        : undefined
      : marker.name;
  const match = receipt?.match(
    /^Validation event: (ready|draft|metadata) ([a-z_]+) PR ([1-9]\d*) at (\S+) into (\S+) base ([a-f0-9]{40})$/,
  );
  if (
    !match ||
    !Number.isFinite(Date.parse(match[4] ?? "")) ||
    (match[1] === "metadata" && match[2] !== "edited")
  )
    return;
  return {
    kind: match[1],
    action: match[2],
    number: Number(match[3]),
    target: match[5],
    base: match[6],
    updatedAt: match[4],
  };
}

export function eventScope(run: Run, jobs: Job[], pull: Pull) {
  const event = validationEvent(jobs, run);
  if (
    jobs.some(eventMarker) &&
    (!event || event.number !== pull.number || event.target !== pull.base.ref)
  )
    throw new Error("Likely-current run has conflicting PR event evidence.");
  return event;
}

export function workflowPath(run: Run) {
  return run.path?.split("@")[0];
}

export function attemptOrder(runs: Run[]) {
  if (new Set(runs.map((run) => run.id)).size !== runs.length)
    throw new Error("Likely-current validation has duplicate run identities.");
  const at = (run: Run) => {
    const date = Date.parse(
      (run.run_attempt ?? 0) > 1
        ? (run.run_started_at ?? "")
        : (run.created_at ?? ""),
    );
    if (
      !Number.isSafeInteger(run.id) ||
      run.id < 1 ||
      !Number.isSafeInteger(run.run_attempt) ||
      (run.run_attempt ?? 0) < 1 ||
      !Number.isFinite(date)
    )
      throw new Error(
        "Likely-current validation has no reliable attempt identity or time.",
      );
    return date;
  };
  return runs
    .map((run) => ({ run, at: at(run) }))
    .sort((a, b) => b.at - a.at || b.run.id - a.run.id)
    .map(({ run }) => run);
}

/** Missing identity blocks selection. Only a positively different source is excluded. */
export function possiblePull(pull: Pull, run: Run, sha = pull.head.sha) {
  return (
    (!run.event || run.event === "pull_request") &&
    (!run.head_sha || run.head_sha === sha) &&
    (!run.head_branch || run.head_branch === pull.head.ref) &&
    (!run.head_repository?.full_name ||
      run.head_repository.full_name === pull.head.repo.full_name) &&
    !(
      run.pull_requests?.length === 1 &&
      Number.isSafeInteger(run.pull_requests[0]?.number) &&
      run.pull_requests[0]?.number !== pull.number
    )
  );
}

export function exactPull(pull: Pull, run: Run, sha = pull.head.sha) {
  const link = run.pull_requests?.[0];
  return (
    run.event === "pull_request" &&
    run.head_sha === sha &&
    run.head_branch === pull.head.ref &&
    run.head_repository?.full_name === pull.head.repo.full_name &&
    Array.isArray(run.pull_requests) &&
    (run.pull_requests.length === 0 ||
      (run.pull_requests.length === 1 &&
        link?.number === pull.number &&
        link.base?.ref === pull.base.ref))
  );
}

export function sameAttempt(left: Run, right: Run) {
  const identity = (run: Run) => [
    run.id,
    run.run_attempt,
    run.run_started_at,
    run.created_at,
    run.workflow_id,
    workflowPath(run),
    run.event,
    run.head_sha,
    run.display_title,
    run.head_branch,
    run.head_repository?.full_name,
    run.pull_requests?.map((pr) => [pr.number, pr.base?.ref, pr.base?.sha]),
    run.status,
    run.conclusion,
  ];
  return JSON.stringify(identity(left)) === JSON.stringify(identity(right));
}

export function completeList<T>(items: T[], count: number, label: string) {
  if (!Array.isArray(items) || items.length !== count)
    throw new Error(`Incomplete ${label}.`);
  return items;
}

export function checkedAttempt(
  run: Run,
  response: { jobs: Job[]; total_count: number },
) {
  const jobs = completeList(
    response.jobs,
    response.total_count,
    "attempt job list",
  );
  const ids = new Set<number>();
  for (const job of jobs) {
    if (
      !Number.isSafeInteger(job.id) ||
      (job.id ?? 0) < 1 ||
      ids.has(job.id as number) ||
      job.run_id !== run.id ||
      job.run_attempt !== run.run_attempt ||
      job.head_sha !== run.head_sha
    )
      throw new Error(
        "Job identity does not match the validation run and attempt.",
      );
    ids.add(job.id as number);
    if (
      run.status === "completed" &&
      (job.status !== "completed" || !job.conclusion)
    )
      throw new Error("Completed validation has unfinished job evidence.");
    if (
      run.conclusion === "success" &&
      !["success", "skipped"].includes(job.conclusion ?? "")
    )
      throw new Error("Successful validation has conflicting job results.");
  }
  return jobs;
}

export function successfulJob(jobs: Job[], name: string) {
  const matches = jobs.filter((job) => job.name === name);
  return matches.length === 1 &&
    matches[0]?.status === "completed" &&
    matches[0].conclusion === "success"
    ? matches[0]
    : undefined;
}

export function stamp(job: Job | undefined, prefix: string) {
  const steps = job?.steps?.filter((step) => step.name.startsWith(prefix));
  const step = steps?.length === 1 ? steps[0] : undefined;
  return step?.status === "completed" && step.conclusion === "success"
    ? step.name.slice(prefix.length)
    : undefined;
}

export function prActivity(value: string | undefined, pull: Pull) {
  const activity = value?.match(/^([a-z_]+) PR /)?.[1];
  return activity &&
    value === `${activity} PR ${pull.number} into ${pull.base.ref}`
    ? activity
    : undefined;
}
