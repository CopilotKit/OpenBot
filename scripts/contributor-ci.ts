/**
 * Contributor CI goes second (a step of .github/workflows/ci-sweep.yml, every 10 minutes, with
 * --watch).
 *
 * CI from a pull request opened from a fork runs on the shared standard runners, one run at a time
 * (CI's and Desktop's `concurrency` put every fork run in one group). When CopilotKit's own runs (a
 * branch of this repository, or main) have a job waiting for a runner, this cancels the fork runs in
 * progress or queued and says so on each pull request, once. When nothing of CopilotKit's is waiting
 * and no fork run of that workflow is active, it re-runs the oldest fork run that was cancelled on its
 * pull request's current commit and has not run since, one per workflow at a time, so they drain one
 * after another. That also picks up a fork run GitHub dropped from the shared group's pending slot.
 *
 * A fork's pull request that CopilotKit vouches for (not a draft, and its author has write access to
 * this repository, or a maintainer with write access approved it as their latest review) is the
 * team's own: its runs are never paused, and one cancelled is re-run before any other, even while a
 * team job waits. GitHub leaves `pull_requests` empty on a fork's run, so the pull request is found
 * by the fork's owner and branch (16 Dec 2026: #4071, a maintainer's fork, was paused three times
 * and never re-run, because every fork run looked like it had no pull request).
 *
 * With --watch, it does not stop at a team job
 * that has queued but not yet waited WAIT_MINUTES while a contributor run is active: it looks again
 * every POLL_SECONDS until the job starts or has waited long enough to pause the contributor runs.
 *
 * Usage: bun scripts/contributor-ci.ts [--dry-run] [--watch]
 *
 * Env: GITHUB_REPOSITORY and GH_TOKEN (actions: write, pull-requests: write).
 */
import {
  type Job as EvidenceJob,
  checkedAttempt,
  workflowPath,
  validationEvent,
} from "./ci-evidence";
import { lifecycle, requireLifecycle, validationOrigin } from "./ci-ready";
import { GH, RATE_LIMITED } from "./gh";
import { isNewer, olderFirst } from "./run-order";

/** How long a CopilotKit job may wait for a runner before contributor CI makes way. */
export const WAIT_MINUTES = 3;

/** How far back a cancelled contributor run is still re-run. */
export const RESUME_HOURS = 24;

/**
 * How old a CopilotKit run may be and still count as waiting. A run stuck in `queued` for days with
 * no jobs (GitHub will not cancel some of them) is not a team member waiting for a runner.
 */
export const WAITING_RUN_HOURS = 3;

/** The comment's marker, so a pull request is told once per run. */
export const PAUSED_MARKER = "<!-- contributor-ci: paused";

/** How often --watch looks again at a team job that has queued but not yet waited long enough. */
export const POLL_SECONDS = 30;

/** This workflow. Its own runs, queued behind one another, are never the team waiting. */
export const OWN_WORKFLOW = ".github/workflows/ci-sweep.yml";

/** The workflows whose fork runs this pauses and re-runs. */
export const WORKFLOWS = [
  ".github/workflows/ci.yml",
  ".github/workflows/desktop.yml",
];

export type Run = {
  id: number;
  path: string;
  event: string;
  status: string;
  conclusion: string | null;
  head_sha: string;
  display_title?: string;
  created_at: string;
  run_started_at?: string;
  run_attempt?: number;
  head_branch?: string | null;
  head_repository?: {
    full_name?: string;
    owner?: { login?: string } | null;
  } | null;
  /** Empty on a run from a fork: GitHub lists only pull requests whose head is in this repository. */
  pull_requests?: { number: number; base?: { ref?: string } }[];
};

export type Job = {
  status: string;
  created_at: string;
  name?: string;
  conclusion?: string | null;
};

/** A pull request, as GET /repos/{repo}/pulls lists it. */
export type Pull = {
  number: number;
  state: string;
  draft?: boolean;
  user: { login: string } | null;
  head: { sha: string; ref: string; repo: { full_name: string } | null };
  base?: { ref: string };
};

/** A review, as GET /repos/{repo}/pulls/{number}/reviews lists it. */
export type Review = {
  user: { login: string } | null;
  state: string;
  submitted_at?: string | null;
};

/** The repository roles GitHub's permission API calls write access (maintain reads as write). */
const WRITE = new Set(["admin", "write"]);

/** The fork's open pull request whose head is this run's branch, if any. */
export function pullOf(run: Run, facts: Facts): Pull | undefined {
  const event = validationEvent(facts.jobsOf(run), run);
  if (
    event?.kind !== "ready" ||
    !Array.isArray(run.pull_requests) ||
    run.pull_requests.length > 1 ||
    (run.pull_requests.length === 1 &&
      (run.pull_requests[0]?.number !== event.number ||
        run.pull_requests[0]?.base?.ref !== event.target))
  )
    return;
  const repo = (run.head_repository?.full_name ?? "").toLowerCase();
  const candidates = facts
    .pullsFor(run)
    .filter(
      (pull) =>
        pull.state === "open" &&
        pull.draft === false &&
        pull.number === event.number &&
        pull.base?.ref === event.target &&
        pull.head.sha === run.head_sha &&
        pull.head.ref === run.head_branch &&
        (pull.head.repo?.full_name ?? "").toLowerCase() === repo,
    );
  return candidates.length === 1 ? candidates[0] : undefined;
}

/**
 * Approved as GitHub counts it: each reviewer's latest approval, change request or dismissal
 * stands, and a comment changes nothing. Only reviewers with write access count; any one of them
 * asking for changes outweighs an approval.
 */
export function approved(
  reviews: Review[],
  canWrite: (login: string) => boolean,
): boolean {
  const latest = new Map<string, string>();
  const ordered = [...reviews].sort(
    (a, b) =>
      Date.parse(a.submitted_at ?? "") - Date.parse(b.submitted_at ?? ""),
  );
  for (const review of ordered) {
    if (!review.user) continue;
    if (["APPROVED", "CHANGES_REQUESTED", "DISMISSED"].includes(review.state))
      latest.set(review.user.login, review.state);
  }
  let approval = false;
  for (const [login, state] of latest) {
    if (!canWrite(login)) continue;
    if (state === "CHANGES_REQUESTED") return false;
    if (state === "APPROVED") approval = true;
  }
  return approval;
}

/** A pull request CopilotKit vouches for: not a draft, by a maintainer or approved by one. */
export function vouched(pull: Pull, facts: Facts): boolean {
  if (pull.draft) return false;
  const canWrite = (login: string) => WRITE.has(facts.permissionOf(login));
  if (pull.user && canWrite(pull.user.login)) return true;
  return approved(facts.reviewsOf(pull.number), canWrite);
}

/** A pull request from a fork, run against this repository. */
export function isContributorRun(run: Run, repository: string): boolean {
  const source = run.head_repository?.full_name?.toLowerCase();
  return (
    run.event === "pull_request" &&
    WORKFLOWS.includes(workflowPath(run) ?? "") &&
    !!source &&
    source !== repository.toLowerCase()
  );
}

const ACTIVE = new Set([
  "queued",
  "in_progress",
  "waiting",
  "pending",
  "requested",
]);

/**
 * Whether a CopilotKit job has waited longer than WAIT_MINUTES for a runner: a queued job, in a run
 * of this repository's created in the last WAITING_RUN_HOURS. A run with no queued job is not
 * waiting for a runner, whatever its own status says.
 */
export function teamIsWaiting(
  runs: Run[],
  jobsOf: (run: Run) => Job[],
  repository: string,
  now: number,
): Run | undefined {
  return runs.find(
    (run) =>
      isTeamRun(run, repository, now) &&
      teamJobs(run, jobsOf).some(
        (job) =>
          job.status === "queued" &&
          now - Date.parse(job.created_at) > WAIT_MINUTES * 60_000,
      ),
  );
}

function teamJobs(run: Run, jobsOf: (run: Run) => Job[]) {
  const jobs = jobsOf(run);
  if (run.event !== "pull_request") return jobs;
  const proof = validationEvent(jobs, run);
  const link = run.pull_requests?.[0];
  return proof?.kind === "ready" &&
    run.pull_requests?.length === 1 &&
    link?.number === proof.number &&
    link.base?.ref === proof.target
    ? jobs
    : [];
}

/** An active run of CopilotKit's own, recent enough that a queued job in it is someone waiting. */
function isTeamRun(run: Run, repository: string, now: number): boolean {
  if (!ACTIVE.has(run.status) || isContributorRun(run, repository)) {
    return false;
  }
  if (workflowPath(run) === OWN_WORKFLOW) return false;
  if (now - Date.parse(run.created_at) > WAITING_RUN_HOURS * 3_600_000) {
    return false;
  }
  // A pull request from a fork that is not one of ours is never the team's, whatever workflow.
  return !(
    run.event === "pull_request" &&
    (run.head_repository?.full_name ?? "").toLowerCase() !==
      repository.toLowerCase()
  );
}

/**
 * Whether it is worth looking again shortly: a contributor run is active and a CopilotKit job has
 * queued for a runner but not yet for WAIT_MINUTES. Then, when it has, the contributor runs are
 * paused at once, rather than at the next scheduled look.
 */
export function teamMayWaitSoon(facts: Facts): boolean {
  if (
    !facts.active.some(
      (run) => isContributorRun(run, facts.repository) && !!pullOf(run, facts),
    )
  ) {
    return false;
  }
  const recent = (time: string) =>
    facts.now - Date.parse(time) <= WAIT_MINUTES * 60_000;
  return facts.active.some((run) => {
    if (!isTeamRun(run, facts.repository, facts.now)) return false;
    const jobs = teamJobs(run, facts.jobsOf);
    // A run just requested may not have its jobs yet.
    if (jobs.length === 0)
      return run.event !== "pull_request" && recent(run.created_at);
    return jobs.some(
      (job) => job.status === "queued" && recent(job.created_at),
    );
  });
}

export type Plan = {
  cancel: Run[];
  rerun: Run[];
  why: string;
};

export type Facts = {
  repository: string;
  now: number;
  /** Every active run of the repository. */
  active: Run[];
  /** Fork runs of the watched workflows cancelled in the last RESUME_HOURS, newest first. */
  cancelled: Run[];
  jobsOf: (run: Run) => Job[];
  /** GET /repos/{repo}/pulls?state=open&head={fork owner}:{run's branch}, as GitHub answers it. */
  pullsFor: (run: Run) => Pull[];
  /** GET /repos/{repo}/pulls/{number}/reviews. */
  reviewsOf: (number: number) => Review[];
  /** `permission` from GET /repos/{repo}/collaborators/{login}/permission: admin, write, read or none. */
  permissionOf: (login: string) => string;
  /** Every run of a workflow at a commit. */
  runsAt: (path: string, sha: string) => Run[];
};

export function plan(facts: Facts): Plan {
  const contributors = facts.active.filter(
    (run) => isContributorRun(run, facts.repository) && !!pullOf(run, facts),
  );
  const isVouched = vouchedRuns(facts);
  const waiting = teamIsWaiting(
    facts.active,
    facts.jobsOf,
    facts.repository,
    facts.now,
  );
  if (waiting) {
    // A vouched pull request's run is the team's own: it keeps its runner, and one cancelled before
    // goes again now, ahead of the rest.
    const cancel = contributors.filter((run) => !isVouched(run));
    const kept = contributors.filter((run) => isVouched(run));
    const rerun = resume(facts, kept, isVouched, true);
    const said = [
      cancel.length
        ? `Run ${waiting.id} of CopilotKit's has waited over ${WAIT_MINUTES} minutes for a runner: pausing ${cancel.length} contributor run(s).`
        : contributors.length === 0
          ? `Run ${waiting.id} of CopilotKit's is waiting for a runner; no contributor run is active.`
          : `Run ${waiting.id} of CopilotKit's is waiting for a runner.`,
      kept.length
        ? `Keeping ${kept.map((run) => run.id).join(", ")}: approved or by a maintainer.`
        : "",
      rerun.length
        ? `Re-running ${rerun.map((run) => run.id).join(", ")} first: approved or by a maintainer.`
        : "",
    ];
    return { cancel, rerun, why: said.filter(Boolean).join(" ") };
  }
  const rerun = resume(facts, contributors, isVouched, false);
  return {
    cancel: [],
    rerun,
    why: rerun.length
      ? `Nothing of CopilotKit's is waiting: re-running ${rerun.map((run) => run.id).join(", ")}.`
      : "Nothing of CopilotKit's is waiting, and no contributor run needs re-running.",
  };
}

/** Whether a run's pull request is vouched for, each pull request looked up once a look. */
function vouchedRuns(facts: Facts): (run: Run) => boolean {
  const seen = new Map<string, boolean>();
  return (run) => {
    const pull = pullOf(run, facts);
    if (!pull) return false;
    const key = `${pull.number}`;
    let found = seen.get(key);
    if (found === undefined) {
      found = vouched(pull, facts);
      seen.set(key, found);
    }
    return found;
  };
}

/**
 * The cancelled contributor runs to start again, one per workflow with no contributor run still
 * active: a vouched pull request's first, then the oldest. With `vouchedOnly`, only those.
 */
function resume(
  facts: Facts,
  active: Run[],
  isVouched: (run: Run) => boolean,
  vouchedOnly: boolean,
): Run[] {
  const rerun: Run[] = [];
  for (const path of WORKFLOWS) {
    if (active.some((run) => workflowPath(run) === path)) continue;
    const candidates = facts.cancelled
      .filter(
        (run) =>
          workflowPath(run) === path && isContributorRun(run, facts.repository),
      )
      .filter(
        (run) =>
          facts.now - Date.parse(run.created_at) < RESUME_HOURS * 3_600_000,
      )
      .sort(olderFirst);
    let oldest: Run | undefined;
    let first: Run | undefined;
    for (const run of candidates) {
      // Only the commit its pull request is at now, and only while it is open.
      const pull = pullOf(run, facts);
      if (!pull) continue;
      // Not when this commit has run again since, or is running now.
      const since = facts.runsAt(path, run.head_sha).some((other) => {
        if (
          other.id === run.id ||
          other.event !== "pull_request" ||
          workflowPath(other) !== path ||
          other.head_sha !== run.head_sha ||
          other.head_branch !== run.head_branch ||
          other.head_repository?.full_name !== run.head_repository?.full_name ||
          !isNewer(
            { ...other, created_at: other.run_started_at ?? other.created_at },
            { ...run, created_at: run.run_started_at ?? run.created_at },
          )
        )
          return false;
        const event = validationEvent(facts.jobsOf(other), other);
        if (
          event &&
          (event.kind !== "ready" ||
            event.number !== pull.number ||
            event.target !== pull.base?.ref)
        )
          return false;
        if (
          other.pull_requests?.length === 1 &&
          other.pull_requests[0]?.number !== pull.number
        )
          return false;
        return ACTIVE.has(other.status) || other.conclusion !== "cancelled";
      });
      if (since) continue;
      if (isVouched(run)) {
        first = run;
        break;
      }
      oldest ??= run;
    }
    const chosen = first ?? (vouchedOnly ? undefined : oldest);
    if (chosen) rerun.push(chosen);
  }
  return rerun;
}

/**
 * The plan from a fresh look. With `watch`, while there is nothing to do yet but a team job may soon
 * have waited long enough (teamMayWaitSoon), it looks again every POLL_SECONDS, at most
 * WAIT_MINUTES + 1 minutes' worth of looks.
 */
export function planWatching(
  look: () => Facts,
  {
    watch,
    sleep,
    log = () => {},
  }: {
    watch: boolean;
    sleep: (seconds: number) => void;
    log?: (line: string) => void;
  },
): Plan {
  const looks = Math.ceil(((WAIT_MINUTES + 1) * 60) / POLL_SECONDS) + 1;
  for (let left = looks; ; left--) {
    const facts = look();
    const result = plan(facts);
    if (
      !watch ||
      left <= 1 ||
      result.cancel.length > 0 ||
      result.rerun.length > 0 ||
      !teamMayWaitSoon(facts)
    ) {
      return result;
    }
    log(
      `A CopilotKit job is queued for a runner while a contributor run is active; looking again in ${POLL_SECONDS} seconds.`,
    );
    sleep(POLL_SECONDS);
  }
}

// ---------------------------------------------------------------------------------------------

/**
 * `gh api` through scripts/gh.sh. The sweep keeps its reserve of the token's hour there
 * (GH_RESERVE_PERCENT); reaching it, or a rate limit, ends this tick green: the next looks again.
 */
function gh(args: string[], allowFailure = false): string {
  const result = Bun.spawnSync([...GH, "api", ...args], {
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.exitCode === RATE_LIMITED) {
    console.log(
      `::warning title=Contributor CI::Stopped for GitHub's quota; the next tick looks again: ${result.stderr.toString().trim().split("\n")[0]}`,
    );
    process.exit(0);
  }
  if (result.exitCode !== 0 && !allowFailure) {
    throw new Error(
      `gh api ${args.join(" ")}: ${result.stderr.toString().trim()}`,
    );
  }
  return result.stdout.toString();
}

const json = <T>(args: string[]): T => JSON.parse(gh(args)) as T;

if (import.meta.main) {
  const dryRun = process.argv.includes("--dry-run");
  const repository = process.env.GITHUB_REPOSITORY ?? "";
  if (!repository) {
    console.error("GITHUB_REPOSITORY is not set.");
    process.exit(2);
  }
  const runs = (status: string, extra = "") =>
    json<{ workflow_runs: Run[] }>([
      `repos/${repository}/actions/runs?status=${status}&per_page=100${extra}`,
    ]).workflow_runs;
  const look = (): Facts => {
    const active = [
      "queued",
      "in_progress",
      "waiting",
      "pending",
      "requested",
    ].flatMap((status) => runs(status));
    const since = new Date(Date.now() - RESUME_HOURS * 3_600_000)
      .toISOString()
      .slice(0, 19);
    const anyContributor = active.some((run) =>
      isContributorRun(run, repository),
    );
    // Read every look: a vouched pull request's cancelled run goes again even while others run.
    const cancelled = runs(
      "cancelled",
      `&event=pull_request&created=%3E${since}`,
    ).filter((run) => isContributorRun(run, repository));
    const jobs = new Map<string, Job[]>();
    const pulls = new Map<string, Pull[]>();
    const reviews = new Map<number, Review[]>();
    const permissions = new Map<string, string>();
    return {
      repository,
      now: Date.now(),
      active,
      cancelled,
      // A job list is read only when a contributor run could be paused or re-run, once a look.
      jobsOf: (run) => {
        if (!anyContributor && cancelled.length === 0) return [];
        const key = `${run.id}/${run.run_attempt}`;
        let list = jobs.get(key);
        if (!list) {
          if (
            !Number.isSafeInteger(run.run_attempt) ||
            (run.run_attempt ?? 0) < 1
          )
            return [];
          try {
            const response = json<{
              jobs: (Job & EvidenceJob)[];
              total_count: number;
            }>([
              `repos/${repository}/actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`,
            ]);
            checkedAttempt(run, response);
            list = response.jobs;
          } catch {
            return [];
          }
          jobs.set(key, list);
        }
        return list;
      },
      // A fork's run lists no pull request, so it is found by the fork's owner and branch.
      pullsFor: (run) => {
        const owner =
          run.head_repository?.owner?.login ??
          run.head_repository?.full_name?.split("/")[0];
        if (!owner || !run.head_branch) return [];
        const head = `${owner}:${run.head_branch}`;
        let list = pulls.get(head);
        if (!list) {
          list = json<Pull[]>([
            `repos/${repository}/pulls?state=open&per_page=100&head=${encodeURIComponent(head)}`,
          ]);
          pulls.set(head, list);
        }
        return list;
      },
      reviewsOf: (number) => {
        let list = reviews.get(number);
        if (!list) {
          list = json<Review[]>([
            `repos/${repository}/pulls/${number}/reviews?per_page=100`,
          ]);
          reviews.set(number, list);
        }
        return list;
      },
      // Through the API, not `author_association`: a private member of the organization reads as
      // CONTRIBUTOR there to a workflow's token. Someone with no access at all is a 404: none.
      permissionOf: (login) => {
        let permission = permissions.get(login);
        if (permission === undefined) {
          const out = gh(
            [
              `repos/${repository}/collaborators/${encodeURIComponent(login)}/permission`,
              "--jq",
              ".permission",
            ],
            true,
          ).trim();
          permission = /^[a-z]+$/.test(out) ? out : "none";
          permissions.set(login, permission);
        }
        return permission;
      },
      runsAt: (path, sha) =>
        json<{ workflow_runs: Run[] }>([
          `repos/${repository}/actions/workflows/${path.split("/").at(-1)}/runs?head_sha=${sha}&per_page=100`,
        ]).workflow_runs,
    };
  };
  let facts: Facts | undefined;
  const result = planWatching(
    () => {
      facts = look();
      return facts;
    },
    {
      watch: process.argv.includes("--watch"),
      sleep: (seconds) => Bun.sleepSync(seconds * 1000),
      log: (line) => console.log(line),
    },
  );
  console.log(result.why);
  const currentPull = (run: Run, status: (state: Run) => boolean) => {
    const event = facts && validationEvent(facts.jobsOf(run), run);
    const pull = facts && pullOf(run, facts);
    if (!event || !pull) return;
    try {
      const current = json<Pull>([`repos/${repository}/pulls/${pull.number}`]);
      const latest = json<Run>([`repos/${repository}/actions/runs/${run.id}`]);
      if (
        current.number !== pull.number ||
        current.state !== "open" ||
        current.draft !== false ||
        current.head.sha !== run.head_sha ||
        current.head.ref !== run.head_branch ||
        current.head.repo?.full_name !== run.head_repository?.full_name ||
        current.base?.ref !== pull.base?.ref ||
        latest.id !== run.id ||
        latest.run_attempt !== run.run_attempt ||
        latest.event !== run.event ||
        latest.head_sha !== run.head_sha ||
        latest.display_title !== run.display_title ||
        latest.head_branch !== run.head_branch ||
        latest.head_repository?.full_name !== run.head_repository?.full_name ||
        workflowPath(latest) !== workflowPath(run) ||
        !status(latest)
      )
        return;
      requireLifecycle(
        validationOrigin(run, event.updatedAt),
        lifecycle(
          `repos/${repository}/issues/${pull.number}/timeline`,
          (path) => json([path]),
        ),
        event.action,
      );
      return current;
    } catch {
      return;
    }
  };
  for (const run of result.cancel) {
    console.log(
      `${dryRun ? "Would cancel" : "Cancelling"} run ${run.id} (${run.path}).`,
    );
    if (dryRun) continue;
    const pull = currentPull(run, (latest) => ACTIVE.has(latest.status));
    if (!pull) continue;
    gh(
      ["-X", "POST", `repos/${repository}/actions/runs/${run.id}/cancel`],
      true,
    );
    const number = pull.number;
    const marker = `${PAUSED_MARKER} ${run.id} -->`;
    const comments = json<{ body: string }[]>([
      `repos/${repository}/issues/${number}/comments?per_page=100`,
    ]);
    if (comments.some((comment) => comment.body.includes(marker))) continue;
    gh([
      "-X",
      "POST",
      `repos/${repository}/issues/${number}/comments`,
      "-f",
      `body=${marker}\nCI for this pull request is paused while the team needs the runners. It will re-run on its own once they are free, and nothing is needed from you. Thanks for your patience.`,
    ]);
  }
  for (const run of result.rerun) {
    console.log(
      `${dryRun ? "Would re-run" : "Re-running"} run ${run.id} (${run.path}).`,
    );
    if (
      !dryRun &&
      currentPull(
        run,
        (latest) =>
          latest.status === "completed" && latest.conclusion === "cancelled",
      )
    )
      gh(["-X", "POST", `repos/${repository}/actions/runs/${run.id}/rerun`]);
  }
}
