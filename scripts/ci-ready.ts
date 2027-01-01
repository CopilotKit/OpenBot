/** Final, read-only PR gate. A deferred run cannot become a ready validation by waiting. */
import { appendFileSync, readFileSync } from "node:fs";
import {
  attemptOrder,
  checkedAttempt,
  completeList,
  eventScope,
  exactPull,
  type Job,
  possiblePull,
  prActivity,
  type Pull,
  type Run,
  sameAttempt,
  SHA,
  stamp,
  successfulJob,
  validationEvent,
  workflowPath,
} from "./ci-evidence";
import { GH } from "./gh";
export type { Pull, Run } from "./ci-evidence";

export type Need = { result: string; outputs?: Record<string, string> };
export type Needs = Record<string, Need>;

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
  return required;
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
      (own.pull_requests[0]?.number !== event.number ||
        (own.pull_requests[0]?.base?.ref !== undefined &&
          own.pull_requests[0].base.ref !== event.base.ref))) ||
    runs.some((run) => run.id > runId && possiblePull(event, run))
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

type TimelineEvent = { event: string; created_at?: string };
const transitions = new Set([
  "ready_for_review",
  "convert_to_draft",
  "converted_to_draft",
  "closed",
  "reopened",
  "base_ref_changed",
  "head_ref_force_pushed",
  "head_ref_deleted",
  "head_ref_restored",
]);

/** The payload was captured before GitHub created the run, even for reruns. */
export function validationOrigin(run: Run, updatedAt?: string) {
  const created = Date.parse(run.created_at ?? "");
  const origin = Date.parse(
    (run.event === "workflow_dispatch" ? run.created_at : updatedAt) ?? "",
  );
  if (!Number.isFinite(origin) || !Number.isFinite(created) || origin > created)
    throw new Error("Validation has no reliable originating event time.");
  return origin;
}

export function predatesLifecycle(
  history: TimelineEvent[],
  timestamp?: string | number,
) {
  const origin =
    typeof timestamp === "number" ? timestamp : Date.parse(timestamp ?? "");
  return history.some(
    (item) =>
      transitions.has(item.event) && Date.parse(item.created_at ?? "") > origin,
  );
}

export function requireLifecycle(
  origin: number,
  history: TimelineEvent[],
  action?: string,
) {
  const sameEvent = action === "edited" ? "base_ref_changed" : action;
  let simultaneous = 0;
  for (const item of history) {
    if (!transitions.has(item.event)) continue;
    const changed = Date.parse(item.created_at ?? "");
    if (
      !Number.isFinite(changed) ||
      changed > origin ||
      (changed === origin && (item.event !== sameEvent || ++simultaneous > 1))
    )
      throw new Error(
        "PR lifecycle changed since validation, or its order is ambiguous.",
      );
  }
}

export function lifecycle(path: string, get = api) {
  const result: TimelineEvent[] = [];
  for (let page = 1; page <= 3; page++) {
    const items = get<TimelineEvent[]>(
      `${path}/timeline?per_page=100&page=${page}`,
    );
    if (!Array.isArray(items)) break;
    result.push(...items);
    if (items.length < 100) return result;
  }
  throw new Error(
    "PR lifecycle history is missing or exceeds the bounded lookup.",
  );
}

const metadataStep = "Metadata-only PR edit";
const validationStep = "Require current ready validation";
const REPORTS: Record<string, string[]> = {
  changes: ["changes"],
  budget: ["budget (cost of a push)"],
  watched: ["watched workflows"],
  server: ["server serves this commit"],
  static: ["format, lint, types"],
  api: ["API spec"],
  mobile: ["native types"],
  "app-browser": ["app (real browser)"],
  "app-browser-desktop": ["app (real browser, desktop setup window)"],
  "app-browser-soak": ["app (real browser, memory soak)"],
  test: [1, 2, 3].map((shard) => `tests (shard ${shard} of 3)`),
  "test-total": ["tests"],
  "changed-tests": ["tests (changed files)"],
  startup: ["startup (macos-latest)", "startup (windows-latest)"],
  "langgraph-ts": ["typescript langgraph engine"],
  "python-harness": ["python harnesses"],
  "python-harness-compose": ["compose config"],
  build: ["build"],
  "component-list": ["component list"],
  "component-dockerfiles": ["component dockerfiles"],
};

export function reportCoverage(required: Set<string>, engines: string[]) {
  return [...required].flatMap((job) => {
    if (job === "app-browser-webkit") {
      if (
        engines[0] !== "Chromium" ||
        engines.length > 2 ||
        (engines.length === 2 && engines[1] !== "WebKit")
      )
        throw new Error("Missing or invalid browser matrix selection.");
      return engines.flatMap((engine) =>
        Array.from(
          { length: 8 },
          (_, i) => `app (real browser, ${engine}) (shard ${i + 1} of 8)`,
        ),
      );
    }
    if (!REPORTS[job])
      throw new Error(`No report name for required job ${job}.`);
    return REPORTS[job];
  });
}

const apiSteps = [
  "The generated clients match the spec",
  "The live channels' breaking-change check works",
];

export function metadataAttempt(jobs: Job[], guards = false) {
  if (validationEvent(jobs)?.kind === "metadata") {
    if (
      !guards &&
      jobs.some((job) => job.name === "changes" && job.conclusion !== "skipped")
    )
      throw new Error("Metadata attempt unexpectedly admitted a code plan.");
    return true;
  }
  const verify = jobs.filter(
    (job) => job.name === (guards ? "guards on main's tip" : "verify"),
  );
  const marker =
    verify.length === 1 &&
    verify[0]?.steps?.filter((step) => step.name === metadataStep);
  return (
    !!marker &&
    marker.length === 1 &&
    (marker[0]?.status === "in_progress" ||
      (marker[0]?.status === "completed" &&
        marker[0].conclusion === "success")) &&
    (guards ||
      jobs.some(
        (job) => job.name === "changes" && job.conclusion === "skipped",
      ))
  );
}

export function readyProof(
  run: Run,
  jobs: Job[],
  pull: Pull,
  sameRepository: boolean,
) {
  if (run.status !== "completed" || run.conclusion !== "success")
    throw new Error(
      "The newest code validation did not pass in its current attempt.",
    );
  const planner = successfulJob(jobs, "changes");
  const checkout = stamp(planner, "Tested checkout ");
  const action = prActivity(stamp(planner, "Ready CI plan: "), pull);
  const event = eventScope(jobs, pull);
  const verify = successfulJob(jobs, "verify");
  if (
    !checkout ||
    !SHA.test(checkout) ||
    !action ||
    !event ||
    event.kind !== "ready" ||
    event.action !== action ||
    stamp(verify, "CI validation: ") !==
      `${action} PR ${pull.number} into ${pull.base.ref} checkout ${checkout}` ||
    stamp(verify, validationStep) !== ""
  )
    throw new Error(
      "Ready CI proof has missing or conflicting plan, checkout or gate evidence.",
    );
  const raw = stamp(verify, "CI coverage: ");
  const selected: unknown = raw && JSON.parse(raw);
  const required = reportCoverage(
    new Set([
      "changes",
      "budget",
      "watched",
      ...(sameRepository ? ["server"] : []),
    ]),
    [],
  );
  if (
    !Array.isArray(selected) ||
    new Set(selected).size !== selected.length ||
    selected.some(
      (name) => typeof name !== "string" || !successfulJob(jobs, name),
    ) ||
    required.some((name) => !selected.includes(name))
  )
    throw new Error(
      "Ready CI attempt lacks successful jobs from its selected plan.",
    );
  const api = successfulJob(jobs, "API spec");
  if (
    selected.includes("API spec") &&
    apiSteps.some((step) => stamp(api, step) !== "")
  )
    throw new Error(
      "The API spec job did not complete all the ready-only checks.",
    );
  return {
    action,
    checkout,
    selected: selected as string[],
    updatedAt: event.updatedAt,
  };
}

function guardProof(run: Run, jobs: Job[], pull: Pull, sweep: boolean) {
  const guard = successfulJob(jobs, "guards on main's tip");
  const provenance = stamp(guard, "Guard checkout: ")?.split(" ");
  const action = prActivity(
    stamp(guard, `Guard validation: ${pull.draft} `),
    pull,
  );
  const event = sweep ? undefined : eventScope(jobs, pull);
  if (
    run.status !== "completed" ||
    run.conclusion !== "success" ||
    stamp(guard, "The guards") !== "" ||
    stamp(guard, "The pull request on main's tip") !== "" ||
    provenance?.length !== 3 ||
    provenance[0] !== pull.head.sha ||
    provenance.some((sha) => !SHA.test(sha)) ||
    (sweep
      ? stamp(guard, "Guard sweep: ") !==
        `${pull.draft} PR ${pull.number} into main`
      : !action ||
        event?.kind !== (pull.draft ? "draft" : "ready") ||
        event.action !== action ||
        stamp(guard, "Require current guard validation") !== "")
  )
    throw new Error(
      "The newest guard attempt lacks passing tests and matching PR, target and checkout evidence.",
    );
  return { action: sweep ? undefined : action, updatedAt: event?.updatedAt };
}

if (import.meta.main) {
  const event = JSON.parse(
    readFileSync(process.env.GITHUB_EVENT_PATH as string, "utf8"),
  ) as {
    action?: string;
    changes?: { base?: unknown };
    pull_request: Pull & { labels: { name: string }[]; updated_at?: string };
  };
  const repository = process.env.GITHUB_REPOSITORY as string;
  const pull = event.pull_request;
  const guards = process.argv[2] === "guards";
  const metadata = event.action === "edited" && !event.changes?.base;
  if (!guards && pull.draft !== false)
    throw new Error("Draft validation is deferred.");
  const sameRepository = pull.head.repo.full_name === repository;
  const required =
    metadata || guards
      ? undefined
      : requireJobs(
          readNeeds(process.env),
          sameRepository,
          pull.labels.some((label) => label.name === "full-ci"),
        );
  if (required) {
    const checkout = Bun.spawnSync([
      "git",
      "rev-list",
      "--parents",
      "-n",
      "1",
      "HEAD",
    ]);
    const [sha, , head, extra] = checkout.stdout.toString().trim().split(" ");
    if (
      checkout.exitCode !== 0 ||
      sha !== process.env.GITHUB_SHA ||
      head !== pull.head.sha ||
      extra
    )
      throw new Error(
        "Ready validation did not check out the PR merge and its two parents.",
      );
  }

  const path = `repos/${repository}`;
  const runId = Number(process.env.GITHUB_RUN_ID);
  const runPath = (id: number) => `${path}/actions/runs/${id}`;
  const pullPath = `${path}/pulls/${pull.number}`;
  const own = api<Run>(runPath(runId));
  if (
    own.id !== runId ||
    workflowPath(own) !==
      (guards ? ".github/workflows/guards.yml" : ".github/workflows/ci.yml") ||
    !Number.isSafeInteger(own.workflow_id) ||
    own.run_attempt !== Number(process.env.GITHUB_RUN_ATTEMPT)
  )
    throw new Error("Cannot identify this CI workflow and attempt.");

  const checkIdentity = (current: Pull, id: number, evidence: Run[]) => {
    // Guard reports are required on drafts too. Only the CI gate needs ready evidence.
    if (guards && pull.draft !== current.draft)
      throw new Error("PR draft state changed.");
    requireCurrent(
      guards ? { ...pull, draft: false } : pull,
      guards ? { ...current, draft: false } : current,
      id,
      evidence,
    );
  };
  const list = (event: string) => {
    const { workflow_runs: runs, total_count } = api<{
      workflow_runs: Run[];
      total_count: number;
    }>(
      `${path}/actions/workflows/${own.workflow_id}/runs?head_sha=${pull.head.sha}&event=${event}&per_page=100`,
    );
    return completeList(runs, total_count, "same-head validation history");
  };
  const history = () => lifecycle(`${path}/issues/${pull.number}`);
  const completed = new Map<string, Job[]>();
  const jobsOf = (run: Run) => {
    const key = `${run.id}/${run.run_attempt}`;
    const known = completed.get(key);
    if (known) return known;
    const jobs = checkedAttempt(
      run,
      api(`${runPath(run.id)}/attempts/${run.run_attempt}/jobs?per_page=100`),
    );
    if (run.status === "completed") completed.set(key, jobs);
    return jobs;
  };

  // Order by attempt start. A rerun can become current without changing its run ID.
  const latest = (timeline: TimelineEvent[]) => {
    const runs = list("pull_request").filter((run) => possiblePull(pull, run));
    if (guards && pull.base.ref === "main" && sameRepository)
      runs.push(
        ...list("workflow_dispatch").filter(
          (run) => !run.head_branch || run.head_branch === pull.head.ref,
        ),
      );
    const ordered = attemptOrder([
      ...runs.filter((run) => run.id !== runId),
      own,
    ]);
    for (const run of ordered) {
      if (run.id === runId) {
        if (!metadata) return;
        continue;
      }
      // A run created before a transition could only have originated before it.
      if (predatesLifecycle(timeline, run.created_at)) continue;
      if (
        workflowPath(run) !== workflowPath(own) ||
        run.workflow_id !== own.workflow_id
      )
        throw new Error(
          "Likely-current run has conflicting workflow identity.",
        );
      const jobs = jobsOf(run);
      const source =
        run.event === "pull_request" ? eventScope(jobs, pull) : undefined;
      if (
        source &&
        predatesLifecycle(timeline, validationOrigin(run, source.updatedAt))
      )
        continue;
      if (!metadataAttempt(jobs, guards)) return { run, jobs };
    }
  };
  const deadline = Date.now() + (metadata ? 11 * 60_000 : 60_000);
  while (true) {
    const current = api<Pull>(pullPath);
    checkIdentity(current, runId, [own]);
    const timeline = history();
    if (!metadata)
      requireLifecycle(
        validationOrigin(own, pull.updated_at),
        timeline,
        event.action,
      );
    const evidence = latest(timeline);

    if (!metadata && !evidence) break;
    if (!evidence) throw new Error("No current code validation to follow.");
    const { run: candidate, jobs } = evidence;
    if (candidate.status === "completed") {
      if (!metadata)
        throw new Error("This run was superseded by a newer code attempt.");
      const sweep = guards && candidate.event === "workflow_dispatch";
      if (
        sweep
          ? candidate.head_sha !== pull.head.sha ||
            candidate.head_branch !== pull.head.ref ||
            candidate.head_repository?.full_name !== repository
          : !exactPull(pull, candidate)
      )
        throw new Error(
          "Likely-current validation source, pull request or target is incomplete or conflicting.",
        );
      const proof = guards
        ? guardProof(candidate, jobs, pull, sweep)
        : readyProof(candidate, jobs, pull, sameRepository);
      const origin = validationOrigin(candidate, proof.updatedAt);
      requireLifecycle(origin, timeline, proof.action);
      const fresh = api<Run>(runPath(candidate.id));
      const refreshed = history();
      const currentEvidence = latest(refreshed)?.run;
      if (
        !sameAttempt(candidate, fresh) ||
        !currentEvidence ||
        !sameAttempt(candidate, currentEvidence)
      )
        throw new Error("Validation changed while its evidence was read.");
      checkIdentity(api<Pull>(pullPath), runId, [own]);
      requireLifecycle(origin, refreshed, proof.action);
      break;
    }
    if (Date.now() >= deadline)
      throw new Error(
        "Current validation evidence did not become available in time.",
      );
    await Bun.sleep(15_000);
  }
  if (required && process.env.GITHUB_OUTPUT) {
    const engines = required.has("app-browser-webkit")
      ? (JSON.parse(process.env.BROWSER_ENGINES ?? "[]") as string[])
      : [];
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      `coverage=${JSON.stringify(reportCoverage(required, engines))}\n`,
    );
  }
  console.log("Current validation and every selected dependency passed.");
}
