#!/usr/bin/env bun
/**
 * Keeps one `flaky-test` issue per flaky test, after each run of a watched workflow
 * (.github/workflows/flaky-tests.yml). An open issue this opened, reopened or took on carries its
 * state block, and sets its test aside (scripts/flaky-tests.ts): the test still runs, and its
 * failure does not fail CI. An open issue without the block (ci-watch.ts's, or one from before this)
 * sets nothing aside until a run records its test failing and then passing: then this takes it on.
 *
 * It reads the "Flaky tests" notices the test steps left on the runs that finished since it last
 * looked, oldest first, and for each test they name:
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
 * nothing. The workflow runs on a timer, one at a time, and reads from where the last one that
 * finished left off. It never makes more than MAX_REQUESTS requests to GitHub: the repository's
 * token is shared by every workflow, and a first sweep that read every job of every run used
 * thousands. Past that it keeps the newest runs and says how many older ones it left unread.
 *
 * Runs from forks are left alone. Env: GITHUB_REPOSITORY, GH_TOKEN (actions: read, checks: read,
 * issues: write), WATCHED (the workflows' names, comma-separated), JOBS (a regular expression for
 * the names of the jobs that run tests, whose notes are read; unset, every job's). `--dry-run` says
 * what it would do and does nothing.
 */
import { appendFileSync } from "node:fs";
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
    "A test that failed and then passed with no change to the code. While this issue is open the test is **set aside**: it still runs in CI and its results are counted here, but its failures do not fail a pull request or the merge queue (scripts/flaky-tests.ts).",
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
        if (!w.state && observation.outcome !== "flaky") continue;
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

/** The most requests one sweep makes to GitHub (a `--paginate` call counts once a page it may read). */
export const MAX_REQUESTS = 400;
/** Kept back from reading notes, for the issues, the owners and the writes. */
const KEPT_FOR_ISSUES = 80;
let requests = 0;

function gh(args: string[], input?: string): string {
  requests += args.includes("--paginate") ? 2 : 1;
  const result = Bun.spawnSync(["gh", "api", ...args], {
    stdin: input === undefined ? "ignore" : new TextEncoder().encode(input),
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.exitCode !== 0) {
    throw new Error(
      `gh api ${args.join(" ")}: ${result.stderr.toString().trim()}`,
    );
  }
  return result.stdout.toString();
}

const json = <T>(args: string[]): T => JSON.parse(gh(args)) as T;

type ApiRun = {
  id: number;
  name: string;
  html_url: string;
  check_suite_id: number;
  created_at: string;
  updated_at: string;
  status: string;
  head_repository?: { full_name: string } | null;
};

/**
 * The runs of the watched workflows that finished since `since`, oldest first, none from forks.
 * Asked workflow by workflow, so the runs of every other workflow (this one's, CI watch's) are
 * never paged through.
 */
function finishedRuns(
  repository: string,
  watched: string[],
  since: Date,
): ApiRun[] {
  const workflows = json<{ workflows: { id: number; name: string }[] }>([
    `repos/${repository}/actions/workflows?per_page=100`,
  ]).workflows.filter((workflow) => watched.includes(workflow.name));
  // A run finishes after it starts: look back a while further for the ones created earlier.
  const created = new Date(since.getTime() - 3 * 3_600_000).toISOString();
  const runs: ApiRun[] = [];
  for (const workflow of workflows) {
    for (let page = 1; page <= 10; page++) {
      const batch = json<{ workflow_runs: ApiRun[] }>([
        `repos/${repository}/actions/workflows/${workflow.id}/runs?status=completed&created=%3E%3D${encodeURIComponent(created)}&per_page=100&page=${page}`,
      ]).workflow_runs;
      runs.push(...batch);
      if (batch.length < 100) break;
    }
  }
  return runs
    .filter(
      (run) =>
        Date.parse(run.updated_at) >= since.getTime() &&
        (!run.head_repository || run.head_repository.full_name === repository),
    )
    .sort((a, b) => Date.parse(a.updated_at) - Date.parse(b.updated_at));
}

/** GET from GitHub's API, with GH_TOKEN, or `gh`'s own when run by hand. */
async function apiGet<T>(path: string): Promise<T> {
  requests += 1;
  const token =
    process.env.GH_TOKEN ||
    Bun.spawnSync(["gh", "auth", "token"]).stdout.toString().trim();
  const api = (process.env.GITHUB_API_URL || "https://api.github.com").replace(
    /\/+$/,
    "",
  );
  const response = await fetch(`${api}/${path}`, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
    },
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`GET ${path}: HTTP ${response.status}`);
  return (await response.json()) as T;
}

/** Calls `work` on every item, `width` at a time. */
async function inTurns<T, R>(
  items: T[],
  width: number,
  work: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(width, items.length) }, async () => {
      while (next < items.length) {
        const index = next++;
        results[index] = await work(items[index] as T);
      }
    }),
  );
  return results;
}

/**
 * What a run's "Flaky tests" notices said. Only the jobs whose name `jobs` matches are read (the
 * jobs that run tests): every job of a run can carry an annotation of its own (a deprecation
 * warning, a failure), and reading each one's took longer than the workflow has.
 */
async function notesOf(
  repository: string,
  run: ApiRun,
  jobs: RegExp,
): Promise<Observation[]> {
  const checks = json<
    {
      check_runs: {
        id: number;
        name: string;
        output: { annotations_count: number };
      }[];
    }[]
  >([
    "--paginate",
    "--slurp",
    `repos/${repository}/check-suites/${run.check_suite_id}/check-runs?filter=all&per_page=100`,
  ]).flatMap((page) => page.check_runs);
  const read = checks.filter(
    (check) => check.output.annotations_count > 0 && jobs.test(check.name),
  );
  const annotations = await inTurns(read, 8, (check) =>
    apiGet<{ title: string | null; message: string }[]>(
      `repos/${repository}/check-runs/${check.id}/annotations?per_page=100`,
    ),
  );
  return annotations
    .flat()
    .filter((annotation) => annotation.title === NOTE_TITLE)
    .flatMap((annotation) => parseNote(annotation.message));
}

/** When the last run of this workflow that finished well started: where this one picks up. */
function lastLooked(repository: string, workflowFile: string): Date {
  const fallback = new Date(Date.now() - 3 * 3_600_000);
  // A dry run (dispatched by hand) changed nothing, so only a run on the timer counts. Before this
  // workflow's first run on the default branch there is none, and GitHub does not know it yet.
  let runs: { id: number; event: string; run_started_at: string }[] = [];
  try {
    runs = json<{ workflow_runs: typeof runs }>([
      `repos/${repository}/actions/workflows/${workflowFile}/runs?status=success&event=schedule&per_page=5`,
    ]).workflow_runs.filter(
      (run) =>
        String(run.id) !== process.env.GITHUB_RUN_ID &&
        run.event === "schedule",
    );
  } catch {
    return fallback;
  }
  const started = runs[0]?.run_started_at;
  if (!started) return fallback;
  // A little overlap: a run counted twice changes nothing.
  const from = new Date(Date.parse(started) - 15 * 60_000);
  // Never further back than a day.
  return from.getTime() < Date.now() - 86_400_000
    ? new Date(Date.now() - 86_400_000)
    : from;
}

function apply(repository: string, action: Action): string {
  if (action.kind === "open") {
    const fields = [
      "-f",
      `title=${action.title}`,
      "-f",
      `body=${action.body}`,
      "-f",
      `labels[]=${LABEL}`,
      ...action.assignees.flatMap((login) => ["-f", `assignees[]=${login}`]),
    ];
    const created = json<{ number: number }>([
      `repos/${repository}/issues`,
      "--method",
      "POST",
      ...fields,
    ]);
    return `opened #${created.number}: ${action.title}`;
  }
  const fields = [
    "-f",
    `body=${action.body}`,
    ...(action.state ? ["-f", `state=${action.state}`] : []),
    ...(action.state === "closed" ? ["-f", "state_reason=completed"] : []),
    ...(action.assignees ?? []).flatMap((login) => [
      "-f",
      `assignees[]=${login}`,
    ]),
  ];
  gh([
    `repos/${repository}/issues/${action.number}`,
    "--method",
    "PATCH",
    ...fields,
  ]);
  if (action.comment) {
    gh([
      `repos/${repository}/issues/${action.number}/comments`,
      "--method",
      "POST",
      "-f",
      `body=${action.comment}`,
    ]);
  }
  const did =
    action.state === "closed"
      ? "released (closed)"
      : action.state === "open"
        ? "reopened"
        : "updated";
  return `${did} #${action.number}: ${action.title}`;
}

if (import.meta.main) {
  const dryRun = process.argv.includes("--dry-run");
  const repository = process.env.GITHUB_REPOSITORY ?? "";
  const watched = (process.env.WATCHED ?? "")
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean);
  if (!repository || !watched.length) {
    console.error("GITHUB_REPOSITORY and WATCHED must be set.");
    process.exit(2);
  }
  // The jobs that run tests, by name (JOBS, a regular expression); unset, every job.
  const jobs = new RegExp(process.env.JOBS || ".");
  const since = lastLooked(repository, "flaky-tests.yml");
  const finished = finishedRuns(repository, watched, since);
  // Newest first, within the sweep's requests; then oldest first, as plan() counts them.
  const runs: RunNotes[] = [];
  let unread = 0;
  for (const run of [...finished].reverse()) {
    if (requests >= MAX_REQUESTS - KEPT_FOR_ISSUES) {
      unread += 1;
      continue;
    }
    runs.unshift({
      id: run.id,
      url: run.html_url,
      observations: await notesOf(repository, run, jobs),
    });
  }
  const issues = json<Issue[][]>([
    "--paginate",
    "--slurp",
    `repos/${repository}/issues?labels=${LABEL}&state=all&per_page=100`,
  ])
    .flat()
    .filter((issue) => !("pull_request" in issue));
  // The owner of each file a run named: the last person to change it.
  const owners = new Map<string, string | null>();
  for (const file of new Set(
    runs.flatMap((run) => run.observations.map((o) => o.file)).filter(Boolean),
  )) {
    try {
      owners.set(
        file,
        ownerOf(
          json([
            `repos/${repository}/commits?path=${encodeURIComponent(file)}&per_page=20`,
          ]),
        ),
      );
    } catch {
      owners.set(file, null);
    }
  }
  const actions = plan(issues, runs, owners, new Date());
  const said: string[] = [
    `### Flaky tests: read ${runs.length} run(s) that finished since ${since.toISOString()}`,
  ];
  if (unread) {
    said.push(
      `- ${unread} older run(s) left unread: the sweep keeps to ${MAX_REQUESTS} requests to GitHub.`,
    );
  }
  for (const run of runs) {
    if (run.observations.length) {
      said.push(
        `- [run ${run.id}](${run.url}): ${run.observations.length} note(s)`,
      );
    }
  }
  for (const action of actions) {
    said.push(
      `- ${dryRun ? `would ${action.kind === "open" ? "open" : `change #${action.number}`}: ${action.title}` : apply(repository, action)}`,
    );
  }
  if (!actions.length) said.push("- No issue to change.");
  said.push(`- ${requests} request(s) to GitHub.`);
  console.log(said.join("\n"));
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${said.join("\n")}\n`);
  }
}
