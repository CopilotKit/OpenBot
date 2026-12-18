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
  BROKEN_AFTER,
  LABEL,
  MOST_PAGES,
  NOTE_TITLE,
  nextPage,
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
  /**
   * Runs in a row in which it passed no attempt, first go or retry. At BROKEN_AFTER it is broken,
   * not flaky, and released. Missing in a state from before this was kept.
   */
  dry?: number;
  /** The last run it failed in. */
  last?: { run: number; url: string; outcome: Outcome };
  /** The runs already counted, newest last. */
  runs: number[];
  /** The review date its owner was last asked about. */
  reminded?: string;
};

export type Issue = {
  number: number;
  /** Its GraphQL id, which the issues API gives as `node_id`: what a batched write names. */
  node_id?: string;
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
      /** The issue's GraphQL id, when the list gave it: the update then goes in a batch. */
      node?: string;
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
    ...(state.dry
      ? [
          `- **Runs in a row it passed no attempt at all:** ${state.dry} of ${BROKEN_AFTER}`,
        ]
      : []),
    "",
    `It is released by itself, and this issue closed, once it passes ${RELEASE_AFTER} runs in a row first time, or once it passes no attempt, first go or retry, in ${BROKEN_AFTER} runs in a row: then it is broken, not flaky, and its failures count. Closing this by hand releases it too. It reopens if the test fails and then passes again.`,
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
    dry: 0,
    runs: [],
  });
  /**
   * Its runs in a row with no pass before this one. A state from before `dry` was kept: none, when
   * it shows a pass since its last failure (a run in a row passed first time, or a last failure that
   * passed on its retry); else one, its last run, which is all that is known, as the list counts
   * it (scripts/flaky-tests.ts, recordOf()). Counted as BROKEN_AFTER, a test that fails one run in
   * ten was released the first time both its goes failed.
   */
  const dryOf = (state: State): number =>
    state.dry ??
    (state.streak > 0 || state.last?.outcome !== "quarantined-failed" ? 0 : 1);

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
        w.state.dry = 0;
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
        // Failed every attempt, set aside by a list read before its issue closed: no pass, so
        // nothing to set aside again (a broken test stays released).
        if (observation.outcome === "quarantined-failed") continue;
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
      // Failed every attempt while set aside: one more run with no pass. Passed on its retry (or
      // every test passed, its teardown alone ran out of time): a pass.
      const dry =
        observation.outcome === "quarantined-failed" ? dryOf(w.state) + 1 : 0;
      w.state.dry = dry;
      w.state.streak = 0;
      w.state.failures += 1;
      w.state.last = {
        run: run.id,
        url: run.url,
        outcome: observation.outcome,
      };
      w.state.runs = [...w.state.runs, run.id].slice(-KEEP_RUNS);
      w.changed = true;
      if (dry >= BROKEN_AFTER) {
        // Broken, not flaky: released, so its failures count, as Trunk leaves a Broken test out of
        // quarantine. A fail-then-pass reopens it.
        w.close = true;
        w.reopen = false;
        w.comments.push(
          `Passed no attempt, first go or retry, in ${dry} runs in a row, the last of them [run ${run.id}](${run.url}). That is broken, not flaky: released, so its failures fail CI${w.state.owner ? `; @${w.state.owner}, please fix it` : ""}. This reopens if it fails and then passes again.`,
        );
      }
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
      ...(w.issue.node_id ? { node: w.issue.node_id } : {}),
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
    return (await this.send<T>(method, path, body)).body;
  }

  /**
   * Every page of a list, following GitHub's `Link: rel="next"` (docs.github.com, "Using
   * pagination in the REST API"), each page one request. More than `most` pages is an error, never
   * the pages read so far alone.
   */
  async list<T>(path: string, most = MOST_PAGES): Promise<T[]> {
    const all: T[] = [];
    let next: string | undefined = path;
    for (let page = 1; next; page++) {
      if (page > most)
        throw new Error(`${path.split("?")[0]} runs past ${most} pages`);
      const answer: { body: T[]; next?: string } = await this.send<T[]>(
        "GET",
        next,
      );
      all.push(...answer.body);
      next = answer.next;
    }
    return all;
  }

  private async send<T>(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<{ body: T; next?: string }> {
    if (this.requests >= MAX_REQUESTS) {
      throw new Spent(`it made the ${MAX_REQUESTS} requests one watch may`);
    }
    if (belowReserve(this.quota)) {
      throw new Spent(reserveText(this.quota as Quota));
    }
    this.requests += 1;
    // A Link header's next page is a whole address; anything else is a path under the API.
    const url = /^https?:\/\//.test(path) ? path : `${this.api}/${path}`;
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
    const next = nextPage(response.headers.get("link"));
    return {
      body: (await response.json()) as T,
      ...(next ? { next } : {}),
    };
  }

  /** GraphQL's count, kept apart: its hour is its own, not the REST hour's. */
  graphqlQuota: Quota | undefined;

  /**
   * One GraphQL request, counted like a REST one against MAX_REQUESTS, and held to the reserve of
   * GraphQL's own hour. Sent once (it carries writes); an error in its answer is thrown.
   */
  async graphql<T>(
    query: string,
    variables: Record<string, unknown>,
  ): Promise<T> {
    if (this.requests >= MAX_REQUESTS) {
      throw new Spent(`it made the ${MAX_REQUESTS} requests one watch may`);
    }
    if (belowReserve(this.graphqlQuota)) {
      throw new Spent(reserveText(this.graphqlQuota as Quota));
    }
    this.requests += 1;
    // not a download: it carries writes, sent once, so an issue is never edited or commented twice.
    const response = await fetch(`${this.api}/graphql`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(15_000),
    });
    this.graphqlQuota = quotaOf(response.headers) ?? this.graphqlQuota;
    if (!response.ok) {
      throw new Error(
        `POST graphql: HTTP ${response.status}${(await rateLimited(response)) ? " (rate limit)" : ""}`,
      );
    }
    const answer = (await response.json()) as {
      data?: T;
      errors?: { message: string }[];
    };
    if (answer.errors?.length) {
      throw new Error(
        `POST graphql: ${answer.errors.map((e) => e.message).join("; ")}`,
      );
    }
    return answer.data as T;
  }
}

/**
 * The most issue writes one GraphQL request carries. A run of CI with every test set aside passing
 * updates each test's issue (its count of clean runs), one write each: 36 on 12 Dec 2026 (run
 * 48942081467), past the 25 requests a watch may when each was a REST call. A request's
 * mutations run one after another, in order (the GraphQL spec, "Normal and Serial Execution"), so
 * an issue's comment follows its update as with REST. The writes still count one each toward
 * GitHub's content limits; the request count, and the REST hour, are what this saves.
 */
export const WRITES_PER_REQUEST = 25;

/**
 * Updates without a change of assignee, in GraphQL requests of WRITES_PER_REQUEST: each issue's body
 * and state (`updateIssue`), then its comment (`addComment`). Returns a line for each.
 */
async function applyBatched(
  github: GitHub,
  actions: Extract<Action, { kind: "update" }>[],
): Promise<string[]> {
  const said: string[] = [];
  for (let at = 0; at < actions.length; at += WRITES_PER_REQUEST) {
    const batch = actions.slice(at, at + WRITES_PER_REQUEST);
    const declared: string[] = [];
    const fields: string[] = [];
    const variables: Record<string, unknown> = {};
    batch.forEach((action, i) => {
      declared.push(`$id${i}: ID!`, `$body${i}: String!`);
      variables[`id${i}`] = action.node;
      variables[`body${i}`] = action.body;
      const state = action.state
        ? `, state: ${action.state === "closed" ? "CLOSED" : "OPEN"}`
        : "";
      fields.push(
        `u${i}: updateIssue(input: {id: $id${i}, body: $body${i}${state}}) { issue { number } }`,
      );
      if (action.comment) {
        declared.push(`$comment${i}: String!`);
        variables[`comment${i}`] = action.comment;
        fields.push(
          `c${i}: addComment(input: {subjectId: $id${i}, body: $comment${i}}) { clientMutationId }`,
        );
      }
    });
    await github.graphql(
      `mutation(${declared.join(", ")}) {\n${fields.join("\n")}\n}`,
      variables,
    );
    for (const action of batch)
      said.push(`${did(action)} #${action.number}: ${action.title}`);
  }
  return said;
}

function did(action: Extract<Action, { kind: "update" }>): string {
  return action.state === "closed"
    ? "released (closed)"
    : action.state === "open"
      ? "reopened"
      : "updated";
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
  return `${did(action)} #${action.number}: ${action.title}`;
}

/**
 * Watches one finished run: reads its notes, and when it has any, the flaky-test issues (every page
 * of the open ones, and the hundred closed most lately), the owners of new tests' files (at most MAX_OWNERS), and writes what plan() says.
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
  // Every open issue, every page: one past the first hundred, missed, was opened again as a second
  // issue of the same test. And the hundred closed most lately, which a fail-then-pass reopens.
  const issues = [
    ...(await github.list<Issue & { pull_request?: unknown }>(
      `repos/${repository}/issues?labels=${LABEL}&state=open&per_page=100`,
    )),
    ...(await github.call<(Issue & { pull_request?: unknown })[]>(
      "GET",
      `repos/${repository}/issues?labels=${LABEL}&state=closed&sort=updated&direction=desc&per_page=100`,
    )),
  ].filter((issue) => !issue.pull_request);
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
  if (options.dryRun) {
    for (const action of actions)
      said.push(
        `would ${action.kind === "open" ? "open" : `change #${action.number}`}: ${action.title}`,
      );
  } else {
    // An update that names its issue's GraphQL id and changes no assignee goes in a batch; an
    // opening or an assignment (rare: a new test, or an owner found) is a REST call of its own.
    const batched = actions.filter(
      (a): a is Extract<Action, { kind: "update" }> =>
        a.kind === "update" && a.node !== undefined && !a.assignees?.length,
    );
    for (const action of actions)
      if (!batched.includes(action as (typeof batched)[number]))
        said.push(await apply(github, repository, action));
    said.push(...(await applyBatched(github, batched)));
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
