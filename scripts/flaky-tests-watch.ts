#!/usr/bin/env bun
/**
 * Keeps one `flaky-test` issue per flaky test, after each run of a watched workflow
 * (scripts/ci-sweep.ts, for each push's run of CI and Desktop). An open issue this opened, reopened or took on carries its
 * state block, and sets its test aside (scripts/flaky-tests.ts): the test still runs, and its
 * failure does not fail CI. An open issue without the block (ci-watch.ts's, or one from before this)
 * sets nothing aside until a run records its test failing and then passing: then this takes it on.
 *
 * It reads the "Flaky tests" notices the test steps left on the ONE run that just finished (the
 * workflow_run event's), and for each test they name:
 *
 * - FAILED, THEN PASSED, or FAILED WHILE SET ASIDE: opens the test's issue with an owner (the last
 *   person to change its file) and a review date, or reopens it, and starts its count of clean runs
 *   again from nothing.
 * - SET ASIDE, PASSED: counts one more run in a row that passed it on the first go. At 60 in a row
 *   it closes the issue: the test is released, and its failures count again. 60 clean runs is the
 *   count at which a test that still failed one go in twenty would almost surely (95%) have failed
 *   one of them, the 5% Airtable quarantines a test at. Closing the issue by hand releases it too.
 * - On an issue whose review date has come, it asks the owner to look again, once, and sets the
 *   next date.
 *
 * Each run is counted once per issue (its id is kept in the issue), so a run read twice changes
 * nothing. The repository's token is shared by every workflow (a sweep that scanned hours of runs
 * spent it and held up a deploy on 5 December), so one watch reads only its own run, makes at most
 * MAX_REQUESTS requests, stops when the token's hour runs low (RESERVE_PERCENT), and never fails:
 * a rate limit or an API error is a warning, and the watch ends green.
 *
 * Runs from forks are left alone. Env: GITHUB_REPOSITORY, GITHUB_EVENT_PATH (a workflow_run event),
 * GH_TOKEN (checks: read, issues: write), JOBS (a regular expression for the names of the jobs
 * that run tests, whose notes are read; unset, every job's). `--run <id>` reads that run instead of
 * the event's; `--dry-run` says what it would do and does nothing.
 */
import { appendFileSync, readFileSync } from "node:fs";
import { prefetched } from "./ci-tick";
import {
  belowReserve,
  fetchWithRetry,
  type Quota,
  quotaOf,
  RESERVE_PERCENT,
  rateLimited,
  reserveText,
} from "./fetch-retry";
import {
  LABEL,
  NOTE_TITLE,
  type Observation,
  type Outcome,
  parseNote,
  RELEASE_AFTER,
  REVIEW_DAYS,
  STATE_MARK,
  TITLE_PREFIX,
} from "./flaky-tests";

export type State = {
  v: 1;
  /** The test's file, from the repository's root, when a run named it. */
  file?: string;
  /** The GitHub login the issue is assigned to. */
  owner?: string | null;
  /** The day its owner is asked to look at it again (YYYY-MM-DD). */
  review: string;
  /** The day it was set aside, this time. */
  since: string;
  /** Runs in a row that passed it on the first go. */
  streak: number;
  /** Runs it failed in (and then passed, or failed while set aside), since it was set aside. */
  failures: number;
  /** The last run it failed in. */
  last?: { run: number; url: string; outcome: Outcome };
  /** The runs already counted, newest last. */
  runs: number[];
  /** The review date its owner was last asked about. */
  reminded?: string;
};

export type Issue = {
  number: number;
  title: string;
  state: "open" | "closed";
  body: string | null;
  created_at: string;
  assignees?: { login: string }[];
};

/** A finished run, and what its notices said. */
export type RunNotes = {
  id: number;
  url: string;
  observations: Observation[];
};

export type Action =
  | {
      kind: "open";
      title: string;
      body: string;
      assignees: string[];
    }
  | {
      kind: "update";
      number: number;
      title: string;
      body: string;
      state?: "open" | "closed";
      assignees?: string[];
      comment?: string;
    };

const STATE_BLOCK = new RegExp(`<!-- ${STATE_MARK} (\\{.*?\\}) -->`, "s");
const KEEP_RUNS = 120;

export function readState(body: string | null): State | undefined {
  const json = STATE_BLOCK.exec(body ?? "")?.[1];
  if (!json) return undefined;
  try {
    const state = JSON.parse(json) as State;
    return state.v === 1 ? state : undefined;
  } catch {
    return undefined;
  }
}

export function day(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function addDays(date: Date, days: number): string {
  return day(new Date(date.getTime() + days * 86_400_000));
}

/** The issue's body: what it means, where the test stands, and the state the next run reads. */
export function renderBody(state: State): string {
  const owner = state.owner
    ? `@${state.owner}${state.file ? ` (the last person to change \`${state.file}\`)` : ""}`
    : state.file
      ? `nobody yet: no person has changed \`${state.file}\``
      : "nobody yet: no run has named the test's file";
  const last = state.last
    ? `, last in [run ${state.last.run}](${state.last.url})`
    : "";
  return [
    "A test that failed and then passed with no change to the code. While this issue is open the test is **set aside**: it still runs in CI and its results are counted here, but its failures do not fail a pull request or main (scripts/flaky-tests.ts).",
    "",
    `- **Owner:** ${owner}`,
    `- **Set aside since:** ${state.since}`,
    `- **Review by:** ${state.review}`,
    `- **Runs it failed in since then:** ${state.failures}${last}`,
    `- **Runs in a row it passed first time:** ${state.streak} of ${RELEASE_AFTER}`,
    "",
    `It is released by itself, and this issue closed, once it passes ${RELEASE_AFTER} runs in a row first time. Closing this by hand releases it too. It reopens if the test fails that way again.`,
    "",
    `<!-- ${STATE_MARK} ${JSON.stringify(state)} -->`,
  ].join("\n");
}

/** The latest commit's author of a file who is a person: the commits API's list, newest first. */
export function ownerOf(
  commits: { author: { login: string; type: string } | null }[],
): string | null {
  for (const commit of commits) {
    const author = commit.author;
    if (author && author.type === "User" && !author.login.endsWith("[bot]")) {
      return author.login;
    }
  }
  return null;
}

type Working = {
  issue?: Issue;
  title: string;
  state?: State;
  /** Fields to change, when anything did. */
  changed: boolean;
  reopen: boolean;
  close: boolean;
  comments: string[];
  assignees?: string[];
};

/**
 * What to do with the issues, given what the runs said, oldest run first. `owners` holds the owner
 * of each file a run named (null for none). Pure: it reads and changes nothing.
 */
export function plan(
  issues: Issue[],
  runs: RunNotes[],
  owners: Map<string, string | null>,
  now: Date,
): Action[] {
  const today = day(now);
  const byTitle = new Map<string, Issue>();
  for (const issue of [...issues].sort((a, b) => a.number - b.number)) {
    if (!byTitle.has(issue.title)) byTitle.set(issue.title, issue);
  }
  const work = new Map<string, Working>();
  const working = (title: string): Working => {
    let found = work.get(title);
    if (!found) {
      const issue = byTitle.get(title);
      found = {
        issue,
        title,
        state: readState(issue?.body ?? null),
        changed: false,
        reopen: false,
        close: false,
        comments: [],
      };
      work.set(title, found);
    }
    return found;
  };
  const fresh = (file: string, since: string): State => ({
    v: 1,
    file: file || undefined,
    owner: file ? (owners.get(file) ?? null) : null,
    review: addDays(now, REVIEW_DAYS),
    since,
    streak: 0,
    failures: 0,
    runs: [],
  });

  /**
   * An open issue this did not write yet (ci-watch.ts opens them too, for a job that failed and then
   * passed when re-run, and some are older than this): it set nothing aside. A run that records its
   * test failing and then passing takes it on, with an owner, a review date and a count from nothing,
   * and from then on it sets its test aside. Otherwise fills in a file and owner the state lacks.
   */
  const adopt = (
    w: Working,
    observation: Observation,
    run: RunNotes,
  ): State => {
    if (!w.state) {
      w.state = fresh(observation.file, today);
      w.comments.push(
        `In [run ${run.id}](${run.url}) it failed, then passed on its retry. Set aside from now until it passes ${RELEASE_AFTER} runs in a row first time${w.state.owner ? `; @${w.state.owner}, it is yours to fix by ${w.state.review}` : ""}.`,
      );
    } else if (!w.state.file && observation.file) {
      w.state.file = observation.file;
      w.state.owner ??= owners.get(observation.file) ?? null;
    }
    if (w.state.owner && !w.issue?.assignees?.length) {
      w.assignees = [w.state.owner];
    }
    return w.state;
  };

  for (const run of runs) {
    // One verdict per test per run: a run that failed it anywhere failed it.
    const worst = new Map<string, Observation>();
    for (const observation of run.observations) {
      const seen = worst.get(observation.name);
      if (!seen || seen.outcome === "quarantined-passed") {
        worst.set(observation.name, observation);
      }
    }
    for (const observation of worst.values()) {
      const w = working(`${TITLE_PREFIX}${observation.name}`);
      const open = w.issue
        ? (w.issue.state === "open" || w.reopen) && !w.close
        : w.state !== undefined;
      if (w.state?.runs.includes(run.id)) continue;
      if (observation.outcome === "quarantined-passed") {
        // Released, or closed by hand, since the run read the list, or never set aside by this:
        // nothing to count.
        if (!open || !w.state) continue;
        adopt(w, observation, run);
        // Released, then reopened by hand or by ci-watch.ts: set aside again, counted afresh.
        if (w.state.streak >= RELEASE_AFTER) w.state.streak = 0;
        w.state.streak += 1;
        w.state.runs = [...w.state.runs, run.id].slice(-KEEP_RUNS);
        w.changed = true;
        if (w.state.streak >= RELEASE_AFTER) {
          w.close = true;
          w.reopen = false;
          w.comments.push(
            `Passed ${w.state.streak} runs in a row first time, the last of them [run ${run.id}](${run.url}). Released: its failures fail CI again. This reopens if it fails that way again.`,
          );
        }
        continue;
      }
      // Failed, then passed; or failed while set aside.
      const said =
        observation.outcome === "flaky"
          ? "failed, then passed on its retry"
          : observation.outcome === "teardown"
            ? "ran out of time closing down after every test in it passed"
            : "failed while set aside";
      if (!open) {
        const wasClosed = w.issue !== undefined;
        w.state = {
          ...fresh(observation.file, today),
          // A test that comes back keeps its owner and file.
          ...(w.state?.owner ? { owner: w.state.owner } : {}),
          ...(w.state?.file ? { file: w.state.file } : {}),
          failures: 0,
          runs: w.state?.runs ?? [],
        };
        if (!w.state.owner && w.state.file) {
          w.state.owner = owners.get(w.state.file) ?? null;
        }
        w.reopen = wasClosed;
        w.close = false;
        w.assignees = w.state.owner ? [w.state.owner] : [];
        w.comments.push(
          `In [run ${run.id}](${run.url}) it ${said}. Set aside${wasClosed ? " again" : ""} until it passes ${RELEASE_AFTER} runs in a row first time${w.state.owner ? `; @${w.state.owner}, it is yours to fix by ${w.state.review}` : ""}.`,
        );
      } else {
        // Only a fail-then-pass takes an issue on: a test it never set aside cannot fail set aside.
        if (
          !w.state &&
          observation.outcome !== "flaky" &&
          observation.outcome !== "teardown"
        )
          continue;
        adopt(w, observation, run);
      }
      if (!w.state) continue;
      w.state.streak = 0;
      w.state.failures += 1;
      w.state.last = {
        run: run.id,
        url: run.url,
        outcome: observation.outcome,
      };
      w.state.runs = [...w.state.runs, run.id].slice(-KEEP_RUNS);
      w.changed = true;
    }
  }

  // An open issue whose review date has come asks its owner to look again, once.
  for (const issue of byTitle.values()) {
    if (issue.state !== "open" || !issue.title.startsWith(TITLE_PREFIX)) {
      continue;
    }
    const w = working(issue.title);
    if (!w.state || w.close || w.state.review > today) continue;
    if (w.state.reminded === w.state.review) continue;
    const who = w.state.owner ? `@${w.state.owner}, ` : "";
    w.comments.push(
      `${who}this test has been set aside since ${w.state.since} and its review date (${w.state.review}) has come. It has failed in ${w.state.failures} run(s) since then and passed the last ${w.state.streak} first time. Fix it, or close this issue to make its failures count again. Next review: ${addDays(now, REVIEW_DAYS)}.`,
    );
    w.state.reminded = w.state.review;
    w.state.review = addDays(now, REVIEW_DAYS);
    w.changed = true;
  }

  const actions: Action[] = [];
  for (const w of work.values()) {
    if (!w.changed || !w.state) continue;
    const body = renderBody(w.state);
    if (!w.issue) {
      actions.push({
        kind: "open",
        title: w.title,
        body: [body, ...w.comments].join("\n\n"),
        assignees: w.assignees ?? [],
      });
      continue;
    }
    actions.push({
      kind: "update",
      number: w.issue.number,
      title: w.title,
      body,
      ...(w.close ? { state: "closed" as const } : {}),
      ...(w.reopen ? { state: "open" as const } : {}),
      ...(w.assignees?.length ? { assignees: w.assignees } : {}),
      ...(w.comments.length ? { comment: w.comments.join("\n\n") } : {}),
    });
  }
  return actions;
}

// ---------------------------------------------------------------------------------------------

/** The most requests one watch of one run makes to GitHub, whatever the run. */
export const MAX_REQUESTS = 25;
/** The most jobs of one run whose notes are read, and the most owners looked up. */
const MAX_JOBS = 12;
const MAX_OWNERS = 3;
/**
 * The repository's token is shared by every workflow, and the checks people wait on need it more
 * than this does: when an answer says fewer than RESERVE_PERCENT of the hour's limit is left
 * (scripts/fetch-retry.ts, the one reserve rule the CI sweep keeps too), the watch stops and says so.
 */
export { RESERVE_PERCENT };

/** Thrown when a watch has made all the requests it may, or reached the token's reserve. */
export class Spent extends Error {}

/** GitHub's REST API, counted: never more than MAX_REQUESTS requests, nor into the reserve. */
export class GitHub {
  requests = 0;
  /** The token's count, as GitHub's last answer gave it. */
  quota: Quota | undefined;
  constructor(
    private readonly api: string,
    private readonly token: string,
  ) {}

  async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    if (this.requests >= MAX_REQUESTS) {
      throw new Spent(`it made the ${MAX_REQUESTS} requests one watch may`);
    }
    if (belowReserve(this.quota)) {
      throw new Spent(reserveText(this.quota as Quota));
    }
    this.requests += 1;
    const url = `${this.api}/${path}`;
    const init: RequestInit = {
      method,
      headers: {
        Authorization: `Bearer ${this.token}`,
        Accept: "application/vnd.github+json",
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    };
    // A read is tried again through a blip (scripts/fetch-retry.ts).
    const response =
      method === "GET"
        ? // Low priority: a rate limit stops the watch, never holds it waiting.
          await fetchWithRetry(url, init, {
            timeoutMs: 15_000,
            maxRateLimitWaitMs: 0,
          })
        : // not a download: a write is sent once, so an issue is never filed or edited twice.
          await fetch(url, { ...init, signal: AbortSignal.timeout(15_000) });
    this.quota = quotaOf(response.headers) ?? this.quota;
    if (!response.ok) {
      throw new Error(
        `${method} ${path}: HTTP ${response.status}${(await rateLimited(response)) ? " (rate limit)" : ""}`,
      );
    }
    return (await response.json()) as T;
  }
}

/** The run that finished, as the workflow_run event names it. */
export type FinishedRun = {
  id: number;
  html_url: string;
  check_suite_id: number;
  event: string;
  run_attempt?: number;
  head_repository?: { full_name: string } | null;
};

/**
 * What one finished run's "Flaky tests" notices said: the run's jobs (one or two requests), then
 * the notes of at most MAX_JOBS of the jobs `jobs` names that carry an annotation (one request
 * each). Nothing else is read.
 */
export async function notesOf(
  github: GitHub,
  repository: string,
  run: FinishedRun,
  jobs: RegExp,
): Promise<Observation[]> {
  type Check = {
    id: number;
    name: string;
    output: { annotations_count: number };
  };
  // A sweep's tick read every test job's notes up front, in a GraphQL query of many runs
  // (scripts/ci-tick.ts): no request here.
  const held = prefetched(run.id, run.run_attempt)?.checks;
  if (held) {
    const observations: Observation[] = [];
    for (const check of held.filter((c) => jobs.test(c.name)))
      for (const annotation of check.annotations)
        if (annotation.title === NOTE_TITLE)
          observations.push(...parseNote(annotation.message));
    return observations;
  }
  const checks: Check[] = [];
  for (let page = 1; page <= 2; page++) {
    const listed = await github.call<{
      total_count: number;
      check_runs: Check[];
    }>(
      "GET",
      `repos/${repository}/check-suites/${run.check_suite_id}/check-runs?filter=latest&per_page=100&page=${page}`,
    );
    checks.push(...listed.check_runs);
    if (checks.length >= listed.total_count || !listed.check_runs.length) {
      break;
    }
  }
  const read = checks
    .filter(
      (check) => check.output.annotations_count > 0 && jobs.test(check.name),
    )
    .slice(0, MAX_JOBS);
  const observations: Observation[] = [];
  for (const check of read) {
    const annotations = await github.call<
      { title: string | null; message: string }[]
    >(
      "GET",
      `repos/${repository}/check-runs/${check.id}/annotations?per_page=50`,
    );
    for (const annotation of annotations) {
      if (annotation.title === NOTE_TITLE) {
        observations.push(...parseNote(annotation.message));
      }
    }
  }
  return observations;
}

async function apply(
  github: GitHub,
  repository: string,
  action: Action,
): Promise<string> {
  if (action.kind === "open") {
    const created = await github.call<{ number: number }>(
      "POST",
      `repos/${repository}/issues`,
      {
        title: action.title,
        body: action.body,
        labels: [LABEL],
        assignees: action.assignees,
      },
    );
    return `opened #${created.number}: ${action.title}`;
  }
  await github.call("PATCH", `repos/${repository}/issues/${action.number}`, {
    body: action.body,
    ...(action.state ? { state: action.state } : {}),
    ...(action.state === "closed" ? { state_reason: "completed" } : {}),
    ...(action.assignees?.length ? { assignees: action.assignees } : {}),
  });
  if (action.comment) {
    await github.call(
      "POST",
      `repos/${repository}/issues/${action.number}/comments`,
      { body: action.comment },
    );
  }
  const did =
    action.state === "closed"
      ? "released (closed)"
      : action.state === "open"
        ? "reopened"
        : "updated";
  return `${did} #${action.number}: ${action.title}`;
}

/**
 * Watches one finished run: reads its notes, and when it has any, the flaky-test issues (one
 * request), the owners of new tests' files (at most MAX_OWNERS), and writes what plan() says.
 * Within MAX_REQUESTS in all. Returns what it did, a line each.
 */
export async function watchRun(
  github: GitHub,
  repository: string,
  run: FinishedRun,
  options: { jobs: RegExp; dryRun: boolean; now: Date },
): Promise<string[]> {
  if (run.head_repository && run.head_repository.full_name !== repository) {
    return ["A run from a fork: left alone."];
  }
  const observations = await notesOf(github, repository, run, options.jobs);
  if (!observations.length) {
    return [`[Run ${run.id}](${run.html_url}) left no note on a flaky test.`];
  }
  const said = [
    `[Run ${run.id}](${run.html_url}) left ${observations.length} note(s).`,
  ];
  const issues = (
    await github.call<(Issue & { pull_request?: unknown })[]>(
      "GET",
      `repos/${repository}/issues?labels=${LABEL}&state=all&sort=updated&direction=desc&per_page=100`,
    )
  ).filter((issue) => !issue.pull_request);
  const known = new Set(issues.map((issue) => issue.title));
  const owners = new Map<string, string | null>();
  const unowned = [
    ...new Set(
      observations
        .filter((o) => o.file && !known.has(`${TITLE_PREFIX}${o.name}`))
        .map((o) => o.file),
    ),
  ];
  for (const file of unowned.slice(0, MAX_OWNERS)) {
    owners.set(
      file,
      ownerOf(
        await github.call(
          "GET",
          `repos/${repository}/commits?path=${encodeURIComponent(file)}&per_page=10`,
        ),
      ),
    );
  }
  const actions = plan(
    issues,
    [{ id: run.id, url: run.html_url, observations }],
    owners,
    options.now,
  );
  for (const action of actions) {
    said.push(
      options.dryRun
        ? `would ${action.kind === "open" ? "open" : `change #${action.number}`}: ${action.title}`
        : await apply(github, repository, action),
    );
  }
  if (!actions.length) said.push("No issue to change.");
  return said;
}

if (import.meta.main) {
  const dryRun = process.argv.includes("--dry-run");
  const repository = process.env.GITHUB_REPOSITORY ?? "";
  const said: string[] = [];
  let github: GitHub | undefined;
  try {
    const token =
      process.env.GH_TOKEN ||
      Bun.spawnSync(["gh", "auth", "token"]).stdout.toString().trim();
    github = new GitHub(
      (process.env.GITHUB_API_URL || "https://api.github.com").replace(
        /\/+$/,
        "",
      ),
      token,
    );
    // The jobs that run tests, by name (JOBS, a regular expression); unset, every job.
    const jobs = new RegExp(process.env.JOBS || ".");
    const runArgument = process.argv.indexOf("--run");
    const run: FinishedRun =
      runArgument > 0
        ? await github.call(
            "GET",
            `repos/${repository}/actions/runs/${process.argv[runArgument + 1]}`,
          )
        : (
            JSON.parse(
              readFileSync(process.env.GITHUB_EVENT_PATH ?? "", "utf8"),
            ) as { workflow_run: FinishedRun }
          ).workflow_run;
    said.push(
      ...(await watchRun(github, repository, run, {
        jobs,
        dryRun,
        now: new Date(),
      })),
    );
  } catch (error) {
    // Never fails: a rate limit, an API error or a spent budget is said, and the run stays green.
    const message = (error as Error).message;
    said.push(`Stopped: ${message}.`);
    console.log(`::warning title=Flaky tests watch::Stopped: ${message}.`);
  }
  said.push(`${github?.requests ?? 0} request(s) to GitHub.`);
  const text = `### Flaky tests\n\n${said.map((line) => `- ${line}`).join("\n")}\n`;
  console.log(text);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
  }
  process.exit(0);
}
