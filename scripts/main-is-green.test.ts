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
  stale,
  WATCHED,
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

/** Main's push runs as GitHub listed them, as they stood at `at`. */
const redListing = fixture<Listing>("runs-red.json");
const greenListing = fixture<Listing>("runs-green.json");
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
        run.name === "CI" || run.name === "Desktop"
          ? run
          : { ...run, conclusion: "failure" },
      ),
    };
    expect(redRuns(readMain(REPO, WATCHED, from(unwatchedRed)))).toEqual([]);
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
    expect([...verdict.keys()].sort()).toEqual(["ci.yml", "desktop.yml"]);
    // Desktop ran on none of the pushes in the first page: one request of its own, and no more.
    expect(asked).toHaveLength(2);
    expect(asked[1]).toContain("actions/workflows/desktop.yml/runs?");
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

function github(main: Listing) {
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
      // From the event: no request for the pull request, and two for main (Desktop on its own).
      expect(gh.calls()).toHaveLength(2);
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
      ) as { "per run": Record<string, { rest: number }> }
    )["per run"];
    const gh = github(greenListing);
    try {
      expect(gh.script(["check", String(gh.open.number)], gh.open).status).toBe(
        0,
      );
      expect(gh.calls().length).toBeLessThanOrEqual(
        budget["main-is-green.yml"]?.rest ?? 0,
      );
      const before = gh.calls().length;
      expect(gh.script(["sweep"]).status).toBe(0);
      expect(gh.calls().length - before).toBeLessThanOrEqual(
        budget["main-is-green-sweep.yml"]?.rest ?? 0,
      );
      expect(gh.reruns()).toEqual([]);
    } finally {
      gh.done();
    }
  });
});

// ---- the workflows hold to the one list ----

type Workflow = {
  name: string;
  on: Record<string, { workflows?: string[]; branches?: string[] } | null>;
  jobs: Record<string, { name?: string; steps?: { run?: string }[] }>;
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
});
