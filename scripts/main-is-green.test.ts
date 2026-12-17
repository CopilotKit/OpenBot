/**
 * "main is green" (scripts/main-is-green.ts): nothing merges into a red main but its fix.
 *
 * FOUND 13 DECEMBER 2026: two pull requests merged by hand into a red main, because "no merge while
 * main is red" lived only in a local merge script. The first part
 * holds the rule to main's runs as GitHub listed them (main-is-green.fixtures/, read from this
 * repository: CI red on main at 2c9b9073 on 12 Dec 2026, and green on 13 Dec). The second runs the
 * script against a stand-in for GitHub that answers from those recordings, as `gh api` does. The last
 * holds the workflows to the one list of watched workflows.
 */
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  answer,
  CHECK_NAME,
  FIX_LABEL,
  type Pull,
  type Run,
  readMain,
  redRuns,
  type StatusCommit,
  stale,
  statusVerdicts,
  WATCHED,
  WATCHED_STATUSES,
} from "./main-is-green";

// It starts real processes (scripts/test-timeouts.ts): at least 15 s, not bun's default 5 s.
setDefaultTimeout(15_000);

const root = join(import.meta.dir, "..");
const REPO = "CopilotKit/OpenBot";
const fixture = <T>(name: string) =>
  JSON.parse(
    readFileSync(join(import.meta.dir, "main-is-green.fixtures", name), "utf8"),
  ) as T;
type Listing = { total_count: number; workflow_runs: Run[] };

const GUARDS = WATCHED.find((w) => w.file === "guards.yml");
/**
 * Main's push runs with the guards' run on each push, as GitHub lists them since the guards run on
 * every push to main (17 Dec 2026): the recordings below predate that, so each CI push run gets its
 * commit's guards run beside it, at the same time and state, and passed wherever it finished.
 */
const withGuards = (listing: Listing): Listing => ({
  ...listing,
  workflow_runs: listing.workflow_runs.flatMap((run) =>
    run.name === "CI" && run.event === "push"
      ? [
          run,
          {
            ...run,
            id: run.id * 10 + 1,
            name: GUARDS?.name ?? "",
            path: ".github/workflows/guards.yml",
            html_url: `https://github.com/${REPO}/actions/runs/${run.id * 10 + 1}`,
            conclusion:
              run.status === "completed" && run.conclusion !== "cancelled"
                ? "success"
                : run.conclusion,
          },
        ]
      : [run],
  ),
});

/** Main's push runs as GitHub listed them, as they stood at `at`. */
const redListing = withGuards(fixture<Listing>("runs-red.json"));
const greenListing = withGuards(fixture<Listing>("runs-green.json"));
const desktopRuns = fixture<Listing>("desktop-runs.json");
/** CI failed on main at 2c9b9073 (run 48921359792): main as it stood before the next push finished. */
const RED_AT = "2026-12-12T02:50:00Z";
const RED_RUN = 48921359792;
const asOf = (listing: Listing, at: string): Listing => ({
  ...listing,
  workflow_runs: listing.workflow_runs.filter((run) => run.created_at <= at),
});
/** The next push's runs (77eb4212, 02:53), still going: as GitHub lists a run in progress. */
const NEXT_PUSH = "77eb4212";
const withNextPushRunning = (listing: Listing): Listing => ({
  ...listing,
  workflow_runs: listing.workflow_runs.map((run) =>
    run.head_sha.startsWith(NEXT_PUSH)
      ? { ...run, status: "in_progress", conclusion: null }
      : run,
  ),
});
const pull = fixture<Pull>("pull-3911.json");
const labelled = { ...pull, labels: [{ name: FIX_LABEL }] };

/** Main's newest commits as the statuses query read them on 15 Dec 2026, newest first. */
const MAIN = [
  "1d38fe2fbcc67fc34460b2c72bf9e50b36189981",
  "540224bed0724d7f9e62e6214ca606c83f3208dc",
  "d6e431b1b81446a5514dd4ca80720615fe6bb934",
  "7f1563978e16b407e981bc733eb3263685f2a825",
];
const status = (context: string, state: string, createdAt: string) => ({
  context,
  state,
  createdAt,
});
/**
 * Main's commits with the server's `journeys on main`: the newest still running (pending), the one
 * before it `state`, the one before that green, and the oldest with no status at all.
 */
const journeys = (state: string): StatusCommit[] => [
  {
    oid: MAIN[0] as string,
    status: {
      contexts: [status("journeys on main", "PENDING", "2026-12-16T00:10:00Z")],
    },
  },
  {
    oid: MAIN[1] as string,
    status: {
      contexts: [
        status("other check", "FAILURE", "2026-12-16T00:01:00Z"),
        status("journeys on main", state, "2026-12-16T00:20:00Z"),
      ],
    },
  },
  {
    oid: MAIN[2] as string,
    status: {
      contexts: [status("journeys on main", "SUCCESS", "2026-12-15T23:55:00Z")],
    },
  },
  { oid: MAIN[3] as string, status: null },
];

/**
 * `get` for readMain: main's listing, and Desktop's own runs (it runs only on some paths), each as
 * GitHub filters `status=completed`, and as they stood at the listing's newest run.
 */
const from =
  (listing: Listing) =>
  <T>(path: string): T => {
    const status = /[?&]status=(\w+)/.exec(path)?.[1];
    const newest = listing.workflow_runs
      .map((run) => run.created_at)
      .sort()
      .at(-1) as string;
    const filter = (runs: Run[]) =>
      runs.filter(
        (run) =>
          run.created_at <= newest &&
          (status !== "completed" || run.status === "completed"),
      );
    if (path.startsWith(`repos/${REPO}/actions/runs?`))
      return { ...listing, workflow_runs: filter(listing.workflow_runs) } as T;
    if (path.startsWith(`repos/${REPO}/actions/workflows/desktop.yml/runs?`))
      return {
        ...desktopRuns,
        workflow_runs: filter(desktopRuns.workflow_runs),
      } as T;
    throw new Error(`not recorded: ${path}`);
  };

describe("the check's answer, from main's runs as GitHub listed them", () => {
  test("main red: it fails, naming the red run and its link", () => {
    const red = redRuns(
      readMain(REPO, WATCHED, from(asOf(redListing, RED_AT))),
    );
    expect(red.map((run) => run.id)).toEqual([RED_RUN]);
    const result = answer(pull, red);
    expect(result.pass).toBe(false);
    expect(result.message).toContain(
      `https://github.com/${REPO}/actions/runs/${RED_RUN}`,
    );
  });

  test(`main red, but the pull request is labelled \`${FIX_LABEL}\`: it passes, as the fix`, () => {
    const red = redRuns(
      readMain(REPO, WATCHED, from(asOf(redListing, RED_AT))),
    );
    expect(answer(labelled, red).pass).toBe(true);
  });

  test("main green: it passes", () => {
    const red = redRuns(readMain(REPO, WATCHED, from(greenListing)));
    expect(red).toEqual([]);
    expect(answer(pull, red).pass).toBe(true);
  });

  test("a run in progress is no verdict: the newest finished run stands", () => {
    // The fix's push still running behind the red run: still red.
    const stillRed = redRuns(
      readMain(REPO, WATCHED, from(withNextPushRunning(redListing))),
    );
    expect(stillRed.map((run) => run.id)).toEqual([RED_RUN]);
    // Its run finished green: main is green.
    expect(redRuns(readMain(REPO, WATCHED, from(redListing)))).toEqual([]);
    // A push in progress on a green main: green, it passes.
    const newest = greenListing.workflow_runs[0]?.head_sha.slice(0, 8) ?? "";
    const running: Listing = {
      ...greenListing,
      workflow_runs: greenListing.workflow_runs.map((run) =>
        run.head_sha.startsWith(newest)
          ? { ...run, status: "in_progress", conclusion: null }
          : run,
      ),
    };
    expect(
      answer(pull, redRuns(readMain(REPO, WATCHED, from(running)))).pass,
    ).toBe(true);
  });

  test("a cancelled run says nothing, and a workflow outside the watched list never holds main", () => {
    // The recording has a cancelled CI run (e77ebff1): the run before it decides.
    const cancelled = asOf(redListing, "2026-12-12T01:45:00Z");
    expect(
      cancelled.workflow_runs.some((run) => run.conclusion === "cancelled"),
    ).toBe(true);
    expect(redRuns(readMain(REPO, WATCHED, from(cancelled)))).toEqual([]);
    // Commit images and Publish release red on a green main: not watched, still green.
    const unwatchedRed: Listing = {
      ...greenListing,
      workflow_runs: greenListing.workflow_runs.map((run) =>
        WATCHED.some((w) => w.name === run.name)
          ? run
          : { ...run, conclusion: "failure" },
      ),
    };
    expect(redRuns(readMain(REPO, WATCHED, from(unwatchedRed)))).toEqual([]);
  });

  test("a red guards run on main holds main, as a red CI run does", () => {
    // FOUND 17 DEC 2026: the guards ran on pull requests only. A guard that failed some of the time
    // on main (#4263) was red on pull request after pull request, and main stayed "green".
    const newest = greenListing.workflow_runs.find(
      (run) => run.name === GUARDS?.name,
    );
    if (!newest) throw new Error("no guards run in the listing");
    const guardsRed: Listing = {
      ...greenListing,
      workflow_runs: greenListing.workflow_runs.map((run) =>
        run === newest ? { ...run, conclusion: "failure" } : run,
      ),
    };
    const red = redRuns(readMain(REPO, WATCHED, from(guardsRed)));
    expect(red.map((run) => run.id)).toEqual([newest.id]);
    expect(answer(pull, red).pass).toBe(false);
    expect(answer(labelled, red).pass).toBe(true);
  });

  test("a watched workflow that the first page does not reach is read on its own", () => {
    const asked: string[] = [];
    // Main's newest 100 runs with none of Desktop's among them, as after a run of pushes that
    // changed nothing of Desktop's.
    const page: Listing = {
      ...greenListing,
      workflow_runs: greenListing.workflow_runs.filter(
        (run) => run.name !== "Desktop",
      ),
    };
    const get = <T>(path: string): T => {
      asked.push(path);
      return from(page)<T>(path);
    };
    const verdict = readMain(REPO, WATCHED, get);
    expect([...verdict.keys()].sort()).toEqual([
      "ci.yml",
      "desktop.yml",
      "guards.yml",
    ]);
    // Desktop ran on none of the pushes in the first page: one request of its own, and no more.
    expect(asked).toHaveLength(2);
    expect(asked[1]).toContain("actions/workflows/desktop.yml/runs?");
  });

  test("a watched status holds main by its newest decided commit: a running one or an error decides nothing", () => {
    // OpenBot PR 4005 broke a journey of the server's; its `journeys on main` red holds main.
    const red = redRuns(
      statusVerdicts(REPO, journeys("FAILURE"), WATCHED_STATUSES),
    );
    expect(red.map((run) => [run.name, run.head_sha, run.conclusion])).toEqual([
      ["journeys on main", MAIN[1], "failure"],
    ]);
    expect(answer(pull, red).pass).toBe(false);
    expect(answer(labelled, red).pass).toBe(true);
    // The commit after it turned them green: main is green, whatever is still running above it.
    const fixed = journeys("FAILURE").map((commit, at) =>
      at === 0
        ? {
            ...commit,
            status: {
              contexts: [
                status("journeys on main", "SUCCESS", "2026-12-16T00:40:00Z"),
              ],
            },
          }
        : commit,
    );
    expect(redRuns(statusVerdicts(REPO, fixed, WATCHED_STATUSES))).toEqual([]);
    // An error (the run did not finish) is passed over: the green before it stands.
    expect(
      redRuns(statusVerdicts(REPO, journeys("ERROR"), WATCHED_STATUSES)),
    ).toEqual([]);
    // Nobody posted it yet, or a repository that watches no status: nothing holds main.
    const none = journeys("FAILURE").map((commit) => ({
      ...commit,
      status: null,
    }));
    expect(statusVerdicts(REPO, none, WATCHED_STATUSES).size).toBe(0);
    expect(statusVerdicts(REPO, journeys("FAILURE"), []).size).toBe(0);
  });

  test("the sweep runs a check again only where main changed its answer", () => {
    const run = (sha: string, id: number, conclusion: string): Run =>
      ({
        ...fixture<Listing>("check-runs.json").workflow_runs[0],
        id,
        head_sha: sha,
        conclusion,
      }) as Run;
    const open = { ...pull, state: "open" };
    const fix = {
      ...labelled,
      number: 2,
      head: { ...pull.head, sha: "f".repeat(40) },
    };
    const red = redRuns(
      readMain(REPO, WATCHED, from(asOf(redListing, RED_AT))),
    );
    // Main went red: the check that passed runs again; the fix's stays passed.
    expect(
      stale(
        [open, fix],
        [run(open.head.sha, 1, "success"), run(fix.head.sha, 2, "success")],
        red,
      ).map((s) => s.run.id),
    ).toEqual([1]);
    // Main green again: the held check runs again; nothing else.
    expect(
      stale(
        [open, fix],
        [run(open.head.sha, 1, "failure"), run(fix.head.sha, 2, "success")],
        [],
      ).map((s) => s.run.id),
    ).toEqual([1]);
  });
});

// ---- scripts/main-is-green.ts against a stand-in for GitHub ----

/** GitHub, as `gh api` answers the calls main-is-green.ts makes, from the recordings in FAKE_STATE. */
const FAKE_GH = `#!/usr/bin/env bun
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
const statePath = process.env.FAKE_STATE;
const state = JSON.parse(readFileSync(statePath, "utf8"));
const args = process.argv.slice(2);
const method = args.includes("-X") ? args[args.indexOf("-X") + 1] : "GET";
const path = args.at(-1);
appendFileSync(process.env.FAKE_LOG, JSON.stringify({ method, path }) + "\\n");
const out = (value) => { if (value !== undefined) process.stdout.write(JSON.stringify(value)); process.exit(0); };
const err = (status, message) => { process.stderr.write("gh: " + message + " (HTTP " + status + ")\\n"); process.exit(1); };
if (args[1] === "graphql") {
  const vars = Object.fromEntries(args.filter((a, i) => args[i - 1] === "-f").map((a) => [a.slice(0, a.indexOf("=")), a.slice(a.indexOf("=") + 1)]));
  if (vars.owner + "/" + vars.name !== state.repo || !vars.query.includes("history(first: ")) err(400, "Bad query");
  out({ data: { repository: { ref: { target: { history: { nodes: state.commits ?? [] } } } } } });
}
const m = /^repos\\/([^/]+\\/[^/]+)\\/(.+)$/.exec(path ?? "");
if (!m || m[1] !== state.repo) err(404, "Not Found");
const rest = m[2];
const status = /[?&]status=(\\w+)/.exec(rest)?.[1];
const done = (runs) => status === "completed" ? runs.filter((r) => r.status === "completed") : runs;
let x;
if (method === "GET" && rest.startsWith("actions/runs?")) out({ total_count: state.main.length, workflow_runs: done(state.main) });
if (method === "GET" && (x = /^actions\\/workflows\\/([^/]+)\\/runs\\?/.exec(rest))) {
  const runs = x[1] === "main-is-green.yml" ? state.checks : done(state.main.filter((r) => r.path.endsWith("/" + x[1])).concat(state.own[x[1]] ?? []));
  out({ total_count: runs.length, workflow_runs: runs });
}
if (method === "GET" && rest.startsWith("pulls?")) out(state.pulls);
if (method === "GET" && (x = /^pulls\\/(\\d+)$/.exec(rest))) out(state.pulls.find((p) => p.number === Number(x[1])) ?? err(404, "Not Found"));
if (method === "POST" && (x = /^actions\\/runs\\/(\\d+)\\/rerun$/.exec(rest))) { state.reruns.push(Number(x[1])); writeFileSync(statePath, JSON.stringify(state)); out(undefined); }
err(404, "Not Found");
`;

function github(main: Listing, commits: StatusCommit[] = []) {
  const dir = mkdtempSync(join(tmpdir(), "main-is-green-"));
  writeFileSync(join(dir, "gh"), FAKE_GH);
  chmodSync(join(dir, "gh"), 0o755);
  const statePath = join(dir, "state.json");
  const log = join(dir, "calls.log");
  writeFileSync(log, "");
  const open = { ...pull, state: "open" };
  const fix = {
    ...labelled,
    number: 2,
    head: { ...pull.head, sha: "f".repeat(40) },
  };
  const checks = fixture<Listing>("check-runs.json").workflow_runs;
  const check = (sha: string, id: number, conclusion: string): Run =>
    ({ ...checks[0], id, head_sha: sha, conclusion }) as Run;
  writeFileSync(
    statePath,
    JSON.stringify({
      repo: REPO,
      main: main.workflow_runs,
      // Desktop's own runs as they stood then: only those no newer than main's newest run.
      own: {
        "desktop.yml": desktopRuns.workflow_runs.filter((run) =>
          main.workflow_runs.some((m) => m.created_at >= run.created_at),
        ),
      },
      pulls: [open, fix],
      checks: [
        check(open.head.sha, 1, "success"),
        check(fix.head.sha, 2, "success"),
      ],
      reruns: [],
      commits,
    }),
  );
  const script = (args: string[], event?: Pull) => {
    let eventPath = "";
    if (event) {
      eventPath = join(dir, "event.json");
      writeFileSync(eventPath, JSON.stringify({ pull_request: event }));
    }
    const result = spawnSync(
      "bun",
      [join(root, "scripts/main-is-green.ts"), ...args],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${dir}:${process.env.PATH}`,
          GITHUB_REPOSITORY: REPO,
          GITHUB_EVENT_PATH: eventPath,
          GITHUB_STEP_SUMMARY: "",
          GH_FIRST_DELAY: "0",
          FAKE_STATE: statePath,
          FAKE_LOG: log,
        },
      },
    );
    return { status: result.status, out: result.stdout + result.stderr };
  };
  return {
    script,
    open,
    fix,
    reruns: () =>
      (JSON.parse(readFileSync(statePath, "utf8")) as { reruns: number[] })
        .reruns,
    calls: () => readFileSync(log, "utf8").trim().split("\n").filter(Boolean),
    /** The REST calls, and the GraphQL ones, which GitHub counts apart. */
    rest: () =>
      readFileSync(log, "utf8")
        .trim()
        .split("\n")
        .filter((line) => line && !line.includes('"path":"query=')),
    graphql: () =>
      readFileSync(log, "utf8")
        .trim()
        .split("\n")
        .filter((line) => line.includes('"path":"query=')),
    done: () => rmSync(dir, { recursive: true, force: true }),
  };
}

describe("main-is-green.ts on GitHub", () => {
  test("main red: a pull request's check fails with the red run's link, the fix's passes, and the sweep runs the passed one again", () => {
    const gh = github(asOf(redListing, RED_AT));
    try {
      const held = gh.script(["check", String(gh.open.number)], gh.open);
      expect(held.status).toBe(1);
      expect(held.out).toContain(`actions/runs/${RED_RUN}`);
      // From the event: no request for the pull request, two for main's runs (Desktop on its own),
      // and one for the statuses on main's commits.
      expect(gh.rest()).toHaveLength(2);
      expect(gh.graphql()).toHaveLength(1);
      expect(gh.script(["check", "2"], gh.fix).status).toBe(0);
      // By hand, with no event: it reads the pull request.
      expect(gh.script(["check", "2"]).status).toBe(0);
      expect(gh.script(["sweep"]).status).toBe(0);
      expect(gh.reruns()).toEqual([1]);
    } finally {
      gh.done();
    }
  });

  test("main green: every check passes, and the sweep runs nothing again, each within its request budget", () => {
    const budget = (
      JSON.parse(
        readFileSync(join(root, ".github/api-budgets.json"), "utf8"),
      ) as { "per run": Record<string, { rest: number; graphql: number }> }
    )["per run"];
    const gh = github(greenListing, journeys("SUCCESS"));
    try {
      expect(gh.script(["check", String(gh.open.number)], gh.open).status).toBe(
        0,
      );
      expect(gh.rest().length).toBeLessThanOrEqual(
        budget["main-is-green.yml"]?.rest ?? 0,
      );
      expect(gh.graphql().length).toBeLessThanOrEqual(
        budget["main-is-green.yml"]?.graphql ?? 0,
      );
      const [rest, graphql] = [gh.rest().length, gh.graphql().length];
      expect(gh.script(["sweep"]).status).toBe(0);
      expect(gh.rest().length - rest).toBeLessThanOrEqual(
        budget["main-is-green-sweep.yml"]?.rest ?? 0,
      );
      expect(gh.graphql().length - graphql).toBeLessThanOrEqual(
        budget["main-is-green-sweep.yml"]?.graphql ?? 0,
      );
      expect(gh.reruns()).toEqual([]);
    } finally {
      gh.done();
    }
  });

  test("the server's journeys red on main's newest decided commit: a pull request is held, the fix passes, and the sweep runs the passed check again", () => {
    const gh = github(greenListing, journeys("FAILURE"));
    try {
      const held = gh.script(["check", String(gh.open.number)], gh.open);
      expect(held.status).toBe(1);
      expect(held.out).toContain(
        `journeys on main failure on main at ${MAIN[1]?.slice(0, 9)}`,
      );
      expect(held.out).toContain(
        `https://github.com/${REPO}/commit/${MAIN[1]}`,
      );
      expect(gh.script(["check", "2"], gh.fix).status).toBe(0);
      expect(gh.script(["sweep"]).status).toBe(0);
      expect(gh.reruns()).toEqual([1]);
    } finally {
      gh.done();
    }
  });
});

// ---- the workflows hold to the one list ----

type Workflow = {
  name: string;
  on: Record<string, { workflows?: string[]; branches?: string[] } | null>;
  jobs: Record<
    string,
    {
      name?: string;
      if?: string;
      permissions?: Record<string, string>;
      steps?: { run?: string }[];
    }
  >;
};
const workflow = (file: string) =>
  Bun.YAML.parse(
    readFileSync(join(root, ".github/workflows", file), "utf8"),
  ) as Workflow;

describe("one list of watched workflows", () => {
  test(`the check is the job \`${CHECK_NAME}\`, on every pull request into main`, () => {
    const check = workflow("main-is-green.yml");
    expect(check.on.pull_request?.branches).toEqual(["main"]);
    const job = check.jobs.check;
    // The check's name is what the ruleset requires.
    expect(job?.name).toBe(CHECK_NAME);
    expect((job?.steps ?? []).map((s) => s.run ?? "").join("\n")).toContain(
      'bun scripts/main-is-green.ts check "$PULL"',
    );
  });

  test("the guards run on every push to main, and main's colour counts them", () => {
    // Taking them off main's pushes, or out of WATCHED, hides a guard that breaks on main again.
    expect(GUARDS?.name).toBe(workflow("guards.yml").name);
    const push = workflow("guards.yml").on.push;
    expect(push?.branches).toEqual(["main"]);
    // On every push: no paths filter leaves a commit of main without its guards' run.
    expect(push && ("paths" in push || "paths-ignore" in push)).toBe(false);
  });

  test("each watched workflow runs on a push to main, and the sweep and the revert watch exactly those", () => {
    const names = WATCHED.map((w) => w.name).sort();
    for (const { file, name } of WATCHED) {
      const watched = workflow(file);
      expect(watched.name).toBe(name);
      expect(watched.on.push?.branches).toContain("main");
    }
    const sweep = workflow("main-is-green-sweep.yml").on.workflow_run;
    expect([...(sweep?.workflows ?? [])].sort()).toEqual(names);
    expect(sweep?.branches).toEqual(["main"]);
    const revert = workflow("main-red-revert.yml").on.workflow_run;
    expect([...(revert?.workflows ?? [])].sort()).toEqual(names);
  });

  test("a watched status, decided, starts the sweep; the check and the sweep may read statuses", () => {
    const sweep = workflow("main-is-green-sweep.yml");
    expect("status" in sweep.on).toBe(true);
    for (const { context } of WATCHED_STATUSES)
      expect(sweep.jobs.sweep?.if).toContain(
        `github.event.context == '${context}'`,
      );
    expect(sweep.jobs.sweep?.permissions?.statuses).toBe("read");
    // A finished run starts the sweep only when it is a push of this repository, never a fork's.
    expect(sweep.jobs.sweep?.if).toContain(
      "github.event.workflow_run.head_repository.full_name == github.repository",
    );
    expect(
      workflow("main-is-green.yml").jobs.check?.permissions?.statuses,
    ).toBe("read");
  });
});
