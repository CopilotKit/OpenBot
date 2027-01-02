// ci-reads: .github/workflows/*.yml, .github/api-budgets.json
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { data, Evaluator, Lexer, Parser } from "@actions/expressions";
import { deferredCi } from "./ci-changes";
import {
  metadataAttempt,
  reportCoverage,
  type Needs,
  type Pull,
  readNeeds,
  requireCurrent,
  requireJobs,
  requireLifecycle,
  selectedJobs,
} from "./ci-ready";

setDefaultTimeout(15_000);
const workflow = Bun.YAML.parse(
  readFileSync(`${import.meta.dir}/../.github/workflows/ci.yml`, "utf8"),
) as {
  on: { pull_request: { types: string[] } };
  jobs: Record<
    string,
    {
      if?: string;
      "runs-on"?: string;
      uses?: string;
      needs?: string | string[];
      permissions?: Record<string, string>;
      steps?: {
        name?: string;
        if?: string;
        env?: Record<string, string>;
        run?: string;
      }[];
    }
  >;
};
const pull: Pull = {
  number: 123,
  state: "open",
  draft: false,
  head: {
    ref: "feature",
    sha: "a".repeat(40),
    repo: { full_name: "owner/repo" },
  },
  base: { ref: "main", sha: "b".repeat(40) },
};
function workflowRun(pull: Pull, id = 100, numbers = [pull.number]) {
  return {
    id,
    head_sha: pull.head.sha,
    event: "pull_request",
    head_branch: pull.head.ref,
    head_repository: pull.head.repo,
    pull_requests: numbers.map((number) => ({ number })),
  };
}
const flags = [...new Set(Object.values(selectedJobs).flat())];
function needs(selected = true, draft = false): Needs {
  const results = Object.fromEntries(
    ((workflow.jobs.verify?.needs ?? []) as string[]).map((id) => [
      id,
      { result: "success" },
    ]),
  ) as Needs;
  results.activity = { result: "skipped" };
  results.changes = {
    result: "success",
    outputs: {
      ...Object.fromEntries(flags.map((flag) => [flag, String(selected)])),
      draft: String(draft),
    },
  };
  return results;
}
function enabled(
  id: string,
  results: Needs,
  eventName = "pull_request",
  event: { action?: string; changes?: object; pull_request?: Pull } = {},
  jobs = workflow.jobs,
) {
  const expression = (jobs[id]?.if ?? "true")
    .replace(/^\$\{\{|\}\}$/g, "")
    .trim();
  const dependencies = [jobs[id]?.needs ?? []].flat();
  if (
    !/\b(always|cancelled|success|failure)\s*\(/.test(expression) &&
    dependencies.some((need) => results[need]?.result !== "success")
  )
    return false;
  const values = {
    needs: results,
    github: {
      event_name: eventName,
      repository: "owner/repo",
      event: {
        ...event,
        pull_request: { labels: [], ...pull, ...event.pull_request },
      },
    },
  };
  const tree = new Parser(
    new Lexer(expression).lex().tokens,
    ["github", "needs"],
    [
      { name: "always", minArgs: 0, maxArgs: 0 },
      { name: "cancelled", minArgs: 0, maxArgs: 0 },
      { name: "failure", minArgs: 0, maxArgs: 0 },
      { name: "success", minArgs: 0, maxArgs: 0 },
    ],
  ).parse();
  return (
    new Evaluator(
      tree,
      JSON.parse(JSON.stringify(values), data.reviver) as data.Dictionary,
      new Map([
        [
          "always",
          {
            name: "always",
            minArgs: 0,
            maxArgs: 0,
            call: () => new data.BooleanData(true),
          },
        ],
        [
          "failure",
          {
            name: "failure",
            minArgs: 0,
            maxArgs: 0,
            call: () => new data.BooleanData(false),
          },
        ],
        [
          "success",
          {
            name: "success",
            minArgs: 0,
            maxArgs: 0,
            call: () => new data.BooleanData(true),
          },
        ],
        [
          "cancelled",
          {
            name: "cancelled",
            minArgs: 0,
            maxArgs: 0,
            call: () => new data.BooleanData(false),
          },
        ],
      ]),
    )
      .evaluate()
      .coerceString() === "true"
  );
}

const deferred = [
  "mobile",
  "app-browser",
  "app-browser-webkit",
  "app-browser-desktop",
  "app-browser-soak",
  "test",
  "test-total",
  "changed-tests",
  "startup",
  "langgraph-ts",
  "python-harness",
  "python-harness-compose",
  "build",
  "component-list",
];
describe("draft lifecycle, runner allocation and the required gate", () => {
  for (const action of [
    "opened",
    "synchronize",
    "reopened",
    "converted_to_draft",
    "edited",
    "ready_for_review",
  ]) {
    test(`${action}: draft skips allocations, ready runs selected checks`, () => {
      expect(workflow.on.pull_request.types).toContain(action);
      for (const draft of [true, false]) {
        const event = {
          action,
          changes:
            action === "edited" ? { base: { ref: { from: "previous" } } } : {},
          pull_request: {
            ...pull,
            draft,
            head: { ...pull.head, ref: "feature" },
          },
        };
        const state = deferredCi("pull_request", event, "owner/repo", () =>
          String(draft),
        );
        expect(state).toBe(draft);
        for (const job of deferred)
          expect(enabled(job, needs(true, state), "pull_request", event)).toBe(
            !draft,
          );
        for (const job of ["static", "budget", "server", "watched"])
          expect(enabled(job, needs(true, state), "pull_request", event)).toBe(
            !draft,
          );
        for (const job of ["changes", "api", "verify"])
          expect(enabled(job, needs(true, state), "pull_request", event)).toBe(
            true,
          );
        if (draft)
          expect(() => requireJobs(needs(true, state), true, false)).toThrow();
        else
          expect(() =>
            requireJobs(needs(true, state), true, false),
          ).not.toThrow();
      }
    });
  }
  test("same-SHA ready cannot promote the earlier draft; return to draft and read errors defer", () => {
    const event = {
      pull_request: { ...pull, head: { ...pull.head, ref: "feature" } },
    };
    expect(
      deferredCi(
        "pull_request",
        { pull_request: { ...event.pull_request, draft: true } },
        "owner/repo",
        () => "false",
      ),
    ).toBe(true);
    expect(deferredCi("pull_request", event, "owner/repo", () => "true")).toBe(
      true,
    );
    expect(
      deferredCi("pull_request", event, "owner/repo", () => {
        throw new Error("unavailable");
      }),
    ).toBe(true);
    for (const name of [
      "push",
      "schedule",
      "workflow_dispatch",
      "workflow_call",
      "merge_group",
    ]) {
      expect(
        deferredCi(name, {}, "owner/repo", () => {
          throw new Error("must not read");
        }),
      ).toBe(false);
      for (const job of deferred)
        expect(enabled(job, needs(), name)).toBe(true);
    }
  });
  test("selection and dependencies stay fail closed", () => {
    expect(new Set(workflow.jobs.verify?.needs)).toEqual(
      new Set([
        "activity",
        "changes",
        "settle",
        "server",
        "watched",
        "budget",
        ...Object.keys(selectedJobs),
      ]),
    );
    for (const job of Object.keys(selectedJobs)) {
      for (const result of ["skipped", "failure", "cancelled", "", "neutral"]) {
        const n = needs();
        n[job] = { result };
        expect(() => requireJobs(n, true, false)).toThrow();
      }
      const n = needs(false);
      n[job] = { result: "skipped" };
      expect(() => requireJobs(n, true, false)).not.toThrow();
      delete n[job];
      expect(() => requireJobs(n, true, false)).toThrow();
    }
    for (const flag of flags) {
      const n = needs();
      delete n.changes?.outputs?.[flag];
      expect(() => requireJobs(n, true, false)).toThrow();
    }
    const n = needs(false);
    n["component-dockerfiles"] = { result: "skipped" };
    expect(() => requireJobs(n, true, true)).toThrow();
    for (const job of deferred.filter((id) => id !== "component-list"))
      expect(enabled(job, needs(false))).toBe(false);
    for (const job of ["test", "changed-tests", "app-browser"]) {
      const failed = needs();
      failed.static = { result: "failure" };
      expect(enabled(job, failed)).toBe(false);
    }
    expect(workflow.jobs.verify?.if).toBe("always()");
    expect(
      Object.values(workflow.jobs.verify?.permissions ?? {}),
    ).not.toContain("write");
    const fork = needs();
    fork.server = { result: "skipped" };
    expect(() => requireJobs(fork, false, false)).not.toThrow();
    expect(() => requireJobs(fork, true, false)).toThrow();
  });
  test("the workflow passes every bounded result and selector to the read-only final gate", () => {
    const step = workflow.jobs.verify?.steps?.find(
      (step) => step.name === "Require current ready validation",
    );
    expect(step?.run).toBe("bun scripts/ci-ready.ts");
    const env = step?.env ?? {};
    const values: Record<string, string> = {};
    for (const [job, value] of Object.entries(needs())) {
      const key = `RESULT_${job.toUpperCase().replaceAll("-", "_")}`;
      expect(env[key]).toBe(`\${{ needs.${job}.result }}`);
      values[key] = value.result;
    }
    for (const flag of ["draft", ...flags]) {
      const key = `SELECT_${flag.toUpperCase()}`;
      expect(env[key]).toBe(`\${{ needs.changes.outputs.${flag} }}`);
      values[key] = flag === "draft" ? "false" : "true";
    }
    expect(() => requireJobs(readNeeds(values), true, false)).not.toThrow();
    delete values.RESULT_TEST;
    expect(() => requireJobs(readNeeds(values), true, false)).toThrow();
  });
  test("newer runs for unrelated same-SHA PRs do not supersede the current run", () => {
    const other = { ...pull, number: 124 };
    const runs = [
      workflowRun(pull),
      workflowRun(other, 101),
      workflowRun({ ...other, head: { ...pull.head, ref: "other" } }, 102, []),
      workflowRun(
        {
          ...other,
          head: { ...pull.head, repo: { full_name: "fork/repo" } },
        },
        103,
        [],
      ),
    ];
    expect(() => requireCurrent(pull, pull, 100, runs)).not.toThrow();
  });

  test("forks with empty associations stay usable and old reruns fail closed", () => {
    const fork = {
      ...pull,
      head: { ...pull.head, repo: { full_name: "fork/repo" } },
    };
    const own = { ...workflowRun(fork, 100, []), run_attempt: 3 };
    const unrelated = workflowRun(pull, 101, []);
    expect(() =>
      requireCurrent(fork, fork, 100, [own, unrelated]),
    ).not.toThrow();
    for (const numbers of [[], [fork.number], [fork.number, 124]]) {
      const newer = workflowRun(fork, 102, numbers);
      expect(() => requireCurrent(fork, fork, 100, [own, newer])).toThrow();
      if (numbers.length < 2)
        expect(() =>
          requireCurrent(fork, fork, 102, [own, newer]),
        ).not.toThrow();
      else
        expect(() => requireCurrent(fork, fork, 102, [own, newer])).toThrow();
    }
    expect(() =>
      requireCurrent(fork, fork, 100, [workflowRun(fork, 100, [124])]),
    ).toThrow();
    expect(() => requireCurrent(fork, pull, 100, [own])).toThrow();
  });

  test("late completions, retargets, missing runs and rapid pushes cannot authorize a merge", () => {
    const runs = [workflowRun(pull)];
    expect(() => requireCurrent(pull, pull, 100, runs)).not.toThrow();
    for (const current of [
      { ...pull, draft: true },
      { ...pull, state: "closed" },
      { ...pull, head: { ...pull.head, sha: "new" } },
      { ...pull, base: { ...pull.base, ref: "other" } },
    ])
      expect(() => requireCurrent(pull, current, 100, runs)).toThrow();
    expect(() =>
      requireCurrent({ ...pull, draft: true }, pull, 100, runs),
    ).toThrow();
    expect(() => requireCurrent(pull, pull, 100, [])).toThrow();
    expect(() =>
      requireCurrent(pull, pull, 100, [...runs, { ...runs[0]!, id: 101 }]),
    ).toThrow();
    // Main advancing alone retains the existing guard-on-tip/non-strict rules.
    expect(() =>
      requireCurrent(
        pull,
        { ...pull, base: { ...pull.base, sha: "new-tip" } },
        100,
        runs,
      ),
    ).not.toThrow();
  });
});

// The actual CLI and gh.sh path, with read-only GitHub responses. A missing or extra endpoint
// fails rather than being answered by a generic mock; the request ledger counts every call.
test("the ready gate CLI spends its declared reads and does not read metadata for unvalidated jobs", () => {
  const directory = mkdtempSync(join(tmpdir(), "openbot-ci-ready-"));
  try {
    const checkout = "c".repeat(40);
    const save = (file: string, value: unknown) =>
      writeFileSync(join(directory, `${file}.json`), JSON.stringify(value));
    const listed = (...runs: object[]) => ({
      total_count: runs.length,
      workflow_runs: runs,
    });
    const own = {
      ...workflowRun(pull),
      workflow_id: 7,
      run_attempt: 1,
      path: ".github/workflows/ci.yml",
      created_at: "2027-01-01T00:00:10Z",
      status: "in_progress",
      conclusion: null,
    };
    const env: Record<string, string> = {
      GITHUB_SHA: checkout,
      BROWSER_ENGINES: '["Chromium"]',
    };
    for (const [job, value] of Object.entries(needs()))
      env[`RESULT_${job.toUpperCase().replaceAll("-", "_")}`] = value.result;
    for (const flag of ["draft", ...flags])
      env[`SELECT_${flag.toUpperCase()}`] = flag === "draft" ? "false" : "true";
    save("event", {
      action: "ready_for_review",
      pull_request: { ...pull, labels: [], updated_at: own.created_at },
    });
    save("self", own);
    save("runs", listed(own, workflowRun({ ...pull, number: 124 }, 101)));
    save("pull", pull);
    writeFileSync(
      join(directory, "git"),
      `#!/usr/bin/env bash
[[ "$*" = 'rev-list --parents -n 1 HEAD' ]] || exit 2
printf '%s\n' '${checkout} ${pull.base.sha} ${pull.head.sha}'
`,
      { mode: 0o755 },
    );
    const endpoints = [
      "repos/owner/repo/actions/runs/100",
      "repos/owner/repo/pulls/123",
      `repos/owner/repo/actions/workflows/7/runs?head_sha=${pull.head.sha}&event=pull_request&per_page=100`,
      "repos/owner/repo/issues/123/timeline?per_page=100&page=1",
      "repos/owner/repo/actions/runs/101/attempts/1/jobs?per_page=100",
      "repos/owner/repo/actions/runs/101",
      "repos/owner/repo/actions/runs/99/attempts/2/jobs?per_page=100",
      `repos/owner/repo/actions/workflows/7/runs?head_sha=${pull.head.sha}&event=workflow_dispatch&per_page=100`,
    ];
    writeFileSync(join(directory, "timeline.json"), "[]");
    const files = [
      "self",
      "pull",
      "runs",
      "timeline",
      "attempt",
      "candidate",
      "later-red",
      "dispatches",
    ];
    writeFileSync(
      join(directory, "gh"),
      `#!/usr/bin/env bash
set -eu
[ "$1" = api ] || exit 2
printf '%s\n' "$2" >> "$FIXTURE/requests"
case "$2" in
${endpoints.map((path, i) => `  '${path}') cat "$FIXTURE/${files[i]}.json" ;;`).join("\n")}
  *) exit 2 ;;
esac
`,
    );
    chmodSync(join(directory, "gh"), 0o755);
    const run = (
      extra: Record<string, string | undefined> = {},
      guards = false,
    ) => {
      writeFileSync(join(directory, "requests"), "");
      const result = Bun.spawnSync(
        [
          process.execPath,
          join(import.meta.dir, "ci-ready.ts"),
          ...(guards ? ["guards"] : []),
        ],
        {
          env: {
            ...process.env,
            ...env,
            ...extra,
            FIXTURE: directory,
            PATH: `${directory}:${process.env.PATH}`,
            GH_TOKEN: "fixture-only",
            GITHUB_EVENT_PATH: join(directory, "event.json"),
            GITHUB_REPOSITORY: "owner/repo",
            GITHUB_RUN_ID: "100",
            GITHUB_RUN_ATTEMPT: "1",
          },
          stdout: "pipe",
          stderr: "pipe",
        },
      );
      return {
        status: result.exitCode,
        error: result.stderr.toString(),
        requests: readFileSync(join(directory, "requests"), "utf8")
          .trim()
          .split("\n")
          .filter(Boolean),
      };
    };
    const ready = run();
    expect(ready.status).toBe(0);
    expect(ready.requests).toEqual([
      endpoints[0],
      endpoints[1],
      endpoints[3],
      endpoints[2],
    ]);
    const budgets = JSON.parse(
      readFileSync(
        join(import.meta.dir, "../.github/api-budgets.json"),
        "utf8",
      ),
    );
    expect(ready.requests.length).toBe(
      budgets["ci-ready per ready pull request run"]?.rest,
    );
    for (const extra of [
      { SELECT_DRAFT: "true" },
      { RESULT_TEST: "skipped" },
      { RESULT_TEST_TOTAL: "failure" },
      { RESULT_TEST_TOTAL: "" },
    ]) {
      const blocked = run(extra);
      expect(blocked.status).not.toBe(0);
      expect(blocked.requests).toEqual([]);
    }
    const candidate = {
      ...own,
      id: 101,
      pull_requests: [{ number: pull.number, base: { ref: pull.base.ref } }],
      created_at: "2027-01-01T00:00:11Z",
      status: "completed",
      conclusion: "success",
    };
    const step = (name: string) => ({
      name,
      status: "completed",
      conclusion: "success",
    });
    const reports = reportCoverage(
      new Set(["changes", "budget", "watched", "server"]),
      [],
    );
    const eventMarker = (kind: string, action: string, second: number) => ({
      name: `Validation event: ${kind} ${action} PR 123 at 2027-01-01T00:00:${String(second).padStart(2, "0")}Z into main base ${pull.base.sha}`,
      conclusion: "skipped",
    });
    const planner = {
      name: "changes",
      steps: [
        step(`Tested checkout ${checkout}`),
        step("Ready CI plan: ready_for_review PR 123 into main"),
      ],
    };
    const valid = [
      planner,
      {
        name: "verify",
        steps: [
          step("Require current ready validation"),
          step(
            `CI validation: ready_for_review PR 123 into main checkout ${checkout}`,
          ),
          step(`CI coverage: ${JSON.stringify(reports)}`),
        ],
      },
      ...reports
        .filter((name) => name !== "changes")
        .map((name) => ({ name, steps: [] })),
      eventMarker("ready", "ready_for_review", 10),
    ];
    const evidence = (
      jobs: object[],
      runId = 101,
      attempt = 1,
      file = "attempt",
    ) =>
      save(file, {
        total_count: jobs.length,
        jobs: jobs.map((job, id) => ({
          id: id + 1,
          run_id: runId,
          run_attempt: attempt,
          head_sha: pull.head.sha,
          status: "completed",
          conclusion: "success",
          ...job,
        })),
      });
    const editMarker = eventMarker("metadata", "edited", 11);
    save(
      "runs",
      listed(
        {
          ...candidate,
          display_title: editMarker.name,
          status: "queued",
          conclusion: null,
        },
        own,
      ),
    );
    evidence([
      { ...editMarker, name: "Validation event schema v2" },
      { name: "changes", conclusion: "skipped" },
      { name: "verify", status: "queued", conclusion: null },
    ]);
    expect(run().status).toBe(0); // No verifier runner was needed to identify the edit.

    save("runs", listed(candidate, own));
    evidence(valid);
    expect(run().status).not.toBe(0); // Genuine newer code supersedes this run.
    save("event", {
      action: "edited",
      changes: { title: { from: "old" } },
      pull_request: pull,
    });
    save("candidate", candidate);
    expect(run({ RESULT_TEST: "skipped" }).status).toBe(0);
    for (const changed of [
      { ...candidate, run_attempt: 2 },
      { ...candidate, head_sha: "d".repeat(40) },
      { ...candidate, pull_requests: [{ number: 124, base: { ref: "main" } }] },
    ]) {
      save("candidate", changed);
      expect(run().status).not.toBe(0);
    }
    save("candidate", candidate);
    for (const jobs of [
      [
        {
          ...valid[0],
          steps: [step("Ready CI plan: ready_for_review PR 123 into main")],
        },
        ...valid.slice(1),
      ],
      [
        {
          ...valid[0],
          steps: [...planner.steps, step(`Tested checkout ${"d".repeat(40)}`)],
        },
        ...valid.slice(1),
      ],
      valid.map((job, i) => ({ ...job, ...(i === 0 ? { run_id: 42 } : {}) })),
      valid.map((job, i) => ({
        ...job,
        ...(i === 0 ? { run_attempt: 2 } : {}),
      })),
      valid.map((job, i) => ({
        ...job,
        ...(i === 0 ? { status: "in_progress" } : {}),
      })),
      valid.filter(({ name }) => name !== "watched workflows"),
      valid.slice(0, -1),
      [...valid.slice(0, -1), eventMarker("ready", "ready_for_review", 12)],
    ]) {
      evidence(jobs);
      expect(run().status).not.toBe(0);
    }
    evidence(valid);
    const rerun = {
      ...candidate,
      id: 99,
      created_at: "2027-01-01T00:00:01Z",
      run_attempt: 2,
      run_started_at: "2027-01-01T00:00:13Z",
      conclusion: "failure",
    };
    evidence([{ name: "verify", conclusion: "failure" }], 99, 2, "later-red");
    save("runs", listed(candidate, own, rerun));
    expect(run().status).not.toBe(0); // A newer attempt can have a lower run ID.
    save("runs", listed(candidate, own));
    save("timeline", [
      { event: "base_ref_changed", created_at: "2027-01-01T00:00:12Z" },
    ]);
    expect(run().status).not.toBe(0);
    save("timeline", []);
    const unassociated = { ...candidate, pull_requests: [] };
    save("runs", listed(unassociated, own));
    save("candidate", unassociated);
    expect(run().status).toBe(0);
    save("runs", { ...listed(candidate, own), total_count: 101 });
    expect(run().status).not.toBe(0);

    const timeline = [
      { event: "ready_for_review", created_at: "2027-01-01T00:00:08Z" },
      { event: "convert_to_draft", created_at: "2027-01-01T00:00:10Z" },
      { event: "ready_for_review", created_at: "2027-01-01T00:00:15Z" },
    ];
    const red = {
      ...rerun,
      created_at: "2027-01-01T00:00:16Z",
      run_started_at: "2027-01-01T00:00:16Z",
    };
    const delayed = { ...candidate, created_at: "2027-01-01T00:00:20Z" };
    const freshOwn = { ...own, created_at: "2027-01-01T00:00:17Z" };
    const active = (updated_at: string) =>
      save("event", {
        action: "ready_for_review",
        pull_request: { ...pull, labels: [], updated_at },
      });
    const edit = () =>
      save("event", {
        action: "edited",
        changes: { title: { from: "old" } },
        pull_request: pull,
      });
    save("timeline", timeline);
    save("self", { ...own, created_at: delayed.created_at });
    save("runs", listed(red, own));
    active(timeline[0]!.created_at);
    expect(run().error).toContain("PR lifecycle changed");
    save("self", freshOwn);
    save("runs", listed(delayed, red, freshOwn));
    save("candidate", delayed);
    evidence([
      ...valid.slice(0, -1),
      eventMarker("ready", "ready_for_review", 8),
    ]);
    evidence(
      [eventMarker("ready", "ready_for_review", 15)],
      99,
      2,
      "later-red",
    );
    edit();
    expect(run().error).toContain("newest code validation did not pass");
    save("runs", listed(delayed, freshOwn));
    active(timeline[2]!.created_at);
    expect(run().status).toBe(0);
    edit();
    evidence([
      ...valid.slice(0, -1),
      eventMarker("ready", "ready_for_review", 15),
    ]);
    expect(run().status).toBe(0);
    save("self", own);
    save("timeline", []);

    const guardPath = ".github/workflows/guards.yml";
    const sweep = {
      ...candidate,
      event: "workflow_dispatch",
      path: guardPath,
      pull_requests: [],
    };
    const guardOwn = { ...own, path: guardPath };
    save("self", guardOwn);
    save("runs", listed(guardOwn));
    save("dispatches", listed(sweep));
    save("candidate", sweep);
    const guardSteps = [
      step("The guards"),
      step("The pull request on main's tip"),
      step("Guard sweep: false PR 123 into main"),
      step(`Guard checkout: ${pull.head.sha} ${pull.base.sha} ${checkout}`),
    ];
    evidence([{ name: "guards on main's tip", steps: guardSteps }]);
    expect(run({}, true).status).toBe(0);
    for (const job of [
      { run_id: 42, steps: guardSteps },
      { run_attempt: 2, steps: guardSteps },
      { steps: guardSteps.slice(0, 3) },
      {
        steps: guardSteps.map((item) => ({
          ...item,
          name: item.name.replace("123", "456"),
        })),
      },
    ]) {
      evidence([{ name: "guards on main's tip", ...job }]);
      expect(run({}, true).status).not.toBe(0);
    }
    evidence([{ name: "guards on main's tip", steps: guardSteps }]);
    save("dispatches", listed({ ...sweep, conclusion: "failure" }));
    expect(run({}, true).status).not.toBe(0);
    save("dispatches", listed(sweep));
    save("timeline", [
      { event: "base_ref_changed", created_at: "2027-01-01T00:00:12Z" },
    ]);
    expect(run({}, true).status).not.toBe(0);
    save("dispatches", listed());
    save("timeline", []);
    active(own.created_at);
    expect(run({}, true).status).toBe(0);
    const guardDelayed = { ...delayed, path: guardPath };
    const guardRed = { ...red, path: guardPath };
    const guarded = [
      ...guardSteps.filter((item) => !item.name.startsWith("Guard sweep")),
      step("Require current guard validation"),
      step("Guard validation: false ready_for_review PR 123 into main"),
    ];
    save("timeline", timeline);
    save("self", { ...guardOwn, created_at: delayed.created_at });
    save("runs", listed(guardRed, guardOwn));
    active(timeline[0]!.created_at);
    expect(run({}, true).error).toContain("PR lifecycle changed");
    save("runs", listed(guardDelayed, guardRed, guardOwn));
    evidence([
      { name: "guards on main's tip", steps: guarded },
      eventMarker("ready", "ready_for_review", 8),
    ]);
    edit();
    expect(run({}, true).error).toContain("newest guard attempt");
    save("runs", listed(guardDelayed, guardOwn));
    active(timeline[2]!.created_at);
    const currentGuard = { ...guardOwn, created_at: freshOwn.created_at };
    save("self", currentGuard);
    expect(run({}, true).status).toBe(0);
    edit();
    save("candidate", guardDelayed);
    evidence([
      { name: "guards on main's tip", steps: guarded },
      eventMarker("ready", "ready_for_review", 15),
    ]);
    expect(run({}, true).status).toBe(0);
    const opened = (draft: boolean) =>
      guarded.map((item) =>
        item.name.startsWith("Guard validation:")
          ? step(`Guard validation: ${draft} opened PR 123 into main`)
          : item,
      );
    save("timeline", []);
    evidence([
      { name: "guards on main's tip", steps: opened(false) },
      eventMarker("draft", "opened", 8),
    ]);
    expect(run({}, true).error).toContain("newest guard attempt");
    const draft = { ...pull, draft: true };
    save("event", {
      action: "edited",
      changes: { title: {} },
      pull_request: draft,
    });
    save("pull", draft);
    evidence([
      { name: "guards on main's tip", steps: opened(true) },
      eventMarker("draft", "opened", 8),
    ]);
    expect(run({}, true).status).toBe(0);
    save("pull", { ...draft, base: { ...draft.base, ref: "other" } });
    expect(run({}, true).status).not.toBe(0);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("metadata edits have no planner or remote dispatch even when every path was selected", () => {
  const event = { action: "edited", changes: { body: { from: "previous" } } };
  for (const job of Object.keys(workflow.jobs)) {
    // The real needs.changes has no outputs if the planner is never admitted.
    const blocked = {
      changes: { result: "skipped" },
      settle: { result: "skipped" },
    };
    expect(enabled(job, blocked, "pull_request", event), job).toBe(
      job === "verify",
    );
  }
  expect(enabled("verify", needs(), "pull_request", event)).toBe(true);
  for (const name of [
    "Metadata-only PR edit",
    "Follow current code validation",
  ]) {
    const step = workflow.jobs.verify?.steps?.find(
      (item) => item.name === name,
    );
    expect(step).toBeDefined();
    const jobs = { [name]: { if: step?.if } };
    expect(enabled(name, {}, "pull_request", event, jobs)).toBe(true);
    expect(
      enabled(name, {}, "pull_request", { action: "ready_for_review" }, jobs),
    ).toBe(false);
  }
});

test("all selected CI paths admit no component or remote builder on drafts across runner labels", () => {
  const draft = {
    action: "synchronize",
    pull_request: { ...pull, draft: true },
  };
  const ready = { action: "ready_for_review", pull_request: pull };
  const edit = { action: "edited", pull_request: pull };
  const plan = needs();
  const draftPlan = {
    ...needs(true, true),
    "component-list": { result: "skipped" },
  };
  const editPlan = {
    changes: { result: "skipped" },
    "component-list": { result: "skipped" },
  };
  expect(
    workflow.jobs.server?.steps?.some((step) =>
      step.run?.includes("openbot-candidate.yml/dispatches"),
    ),
  ).toBe(true);
  expect(
    workflow.jobs["component-dockerfiles"]?.steps?.some(
      (step) => step.run === "bash scripts/component-dockerfiles.sh",
    ),
  ).toBe(true);
  expect(workflow.jobs["component-dockerfiles"]?.needs).toBe("component-list");
  for (const routing of [
    undefined,
    "ubuntu-latest",
    "luxor-linux",
    "future-builder",
  ]) {
    const jobs = Object.fromEntries(
      Object.entries(workflow.jobs).map(([id, job]) => [
        id,
        routing && job["runs-on"] ? { ...job, "runs-on": routing } : job,
      ]),
    );
    const admitted = (states: Needs, event: typeof ready) =>
      Object.keys(jobs).filter((id) =>
        enabled(id, states, "pull_request", event, jobs),
      );
    expect(admitted(draftPlan, draft)).toEqual(["changes", "api", "verify"]);
    expect(admitted(editPlan, edit)).toEqual(["verify"]);
    expect(admitted(plan, ready)).toEqual(
      expect.arrayContaining([
        "server",
        "component-list",
        "component-dockerfiles",
      ]),
    );
    expect(
      admitted(plan, {
        ...ready,
        pull_request: {
          ...pull,
          head: { ...pull.head, repo: { full_name: "contributor/fork" } },
        },
      }),
    ).not.toContain("server");
  }
});

test("the release-note job reads the edited Changelog without admitting code jobs", () => {
  const releaseNote = Bun.YAML.parse(
    readFileSync(
      join(import.meta.dir, "../.github/workflows/release-note.yml"),
      "utf8",
    ),
  ) as typeof workflow;
  expect(releaseNote.on.pull_request.types).toContain("edited");
  expect(
    enabled(
      "release-note",
      {},
      "pull_request",
      { action: "edited" },
      releaseNote.jobs,
    ),
  ).toBe(true);
  const command = releaseNote.jobs["release-note"]?.steps?.find((step) =>
    step.run?.includes("bun scripts/release-note-check.ts"),
  )?.run;
  if (!command) throw new Error("Missing release-note check command");
  const work = mkdtempSync(join(tmpdir(), "openbot-changelog-edit-"));
  try {
    writeFileSync(
      join(work, "event.json"),
      JSON.stringify({
        action: "edited",
        pull_request: {
          number: 123,
          draft: true,
          body: "## Changelog\n\nnone",
        },
      }),
    );
    writeFileSync(
      join(work, "gh"),
      `#!/usr/bin/env bash
case "$*" in
  'api repos/owner/repo/pulls/123') cat "$FIXTURE/pull.json" ;;
  'api --paginate repos/owner/repo/pulls/123/files?per_page=100 --jq .[].filename') printf '%s\\n' '.github/workflows/ci.yml' ;;
  *) exit 2 ;;
esac
`,
      { mode: 0o755 },
    );
    for (const [body, status] of [
      ["## Changelog\n\n<!-- pending -->", 1],
      ["## Changelog\n\nnone", 0],
    ] as const) {
      writeFileSync(
        join(work, "pull.json"),
        JSON.stringify({
          ...pull,
          body,
          user: { login: "author", type: "User" },
        }),
      );
      const result = Bun.spawnSync(["bash", "-c", command], {
        cwd: join(import.meta.dir, ".."),
        env: {
          ...process.env,
          PATH: `${work}:${process.env.PATH}`,
          FIXTURE: work,
          GITHUB_REPOSITORY: "owner/repo",
          GITHUB_EVENT_PATH: join(work, "event.json"),
          DISPATCHED_EVENT: "",
          GITHUB_STEP_SUMMARY: "",
          GH_TOKEN: "fixture-only",
        },
        stdout: "pipe",
        stderr: "pipe",
      });
      expect(result.exitCode, result.stderr.toString()).toBe(status);
      expect(result.stdout.toString()).toContain(
        status
          ? "The description has no release note"
          : "The release note under ## Changelog is there",
      );
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test("a prose edit follows guard evidence without running the moving-tip merge or suite", () => {
  const guards = Bun.YAML.parse(
    readFileSync(
      join(import.meta.dir, "../.github/workflows/guards.yml"),
      "utf8",
    ),
  ) as typeof workflow;
  const steps = guards.jobs.guards?.steps ?? [];
  const conditions = Object.fromEntries(
    steps
      .filter((step) => step.name)
      .map((step) => [step.name, { if: step.if }]),
  );
  const edit = { action: "edited", changes: { body: { from: "previous" } } };
  const retarget = {
    action: "edited",
    changes: { ...edit.changes, base: { ref: { from: "previous" } } },
  };
  for (const name of [
    "The pull request on main's tip",
    "The packages",
    "The guards",
  ]) {
    expect(enabled(name, {}, "pull_request", edit, conditions)).toBe(false);
    expect(enabled(name, {}, "pull_request", retarget, conditions)).toBe(true);
  }
  expect(
    enabled(
      "Follow current guard evidence",
      {},
      "pull_request",
      edit,
      conditions,
    ),
  ).toBe(true);
  expect(
    enabled(
      "Follow current guard evidence",
      {},
      "pull_request",
      retarget,
      conditions,
    ),
  ).toBe(false);
});

test("only the exact selected-job attempt supplies reusable approval", () => {
  const run = {
    ...workflowRun(pull),
    created_at: "2027-01-01T00:00:10Z",
    status: "completed",
    conclusion: "success",
  };
  expect(
    metadataAttempt([
      { name: "changes", conclusion: "skipped" },
      {
        name: "verify",
        conclusion: "success",
        steps: [
          {
            name: "Metadata-only PR edit",
            conclusion: "success",
            status: "completed",
          },
        ],
      },
    ]),
  ).toBe(true);
  expect(() =>
    requireLifecycle(Date.parse(run.created_at), [
      { event: "edited", created_at: "2027-01-01T00:00:20Z" },
    ]),
  ).not.toThrow();
  for (const event of [
    "ready_for_review",
    "convert_to_draft",
    "reopened",
    "base_ref_changed",
    "head_ref_force_pushed",
  ]) {
    expect(() =>
      requireLifecycle(Date.parse(run.created_at), [
        { event, created_at: "2027-01-01T00:00:20Z" },
      ]),
    ).toThrow();
    expect(() =>
      requireLifecycle(Date.parse(run.created_at), [{ event }]),
    ).toThrow();
  }
});

test("Desktop planners, reusable build and platform regressions defer across runner providers", () => {
  const read = (file: string) =>
    Bun.YAML.parse(
      readFileSync(
        `${import.meta.dir}/../.github/workflows/${file}.yml`,
        "utf8",
      ),
    ) as typeof workflow;
  const jobsFor = [
    ["desktop", "changes"],
    ["desktop-upgrade", "draft"],
    ["desktop-macos-signing", "checks"],
    ["model-lock", "changed"],
    ["desktop-signing", "checks"],
  ] as const;
  for (const [file, job] of jobsFor) {
    const wf = read(file);
    expect(wf.on.pull_request.types).toContain("ready_for_review");
    const initial = { reuse: { result: "skipped" } };
    for (const label of [
      "depot-ubuntu-24.04",
      "ubuntu-latest",
      "luxor-linux",
      "unknown-pool",
    ]) {
      const jobs = { ...wf.jobs, [job]: { ...wf.jobs[job], "runs-on": label } };
      for (const action of [
        "opened",
        "synchronize",
        "synchronize",
        "synchronize",
        "reopened",
        "edited",
      ]) {
        expect(
          enabled(
            job,
            initial,
            "pull_request",
            { action, pull_request: { ...pull, draft: true } },
            jobs,
          ),
        ).toBe(false);
      }
      expect(
        enabled(job, initial, "pull_request", { action: "edited" }, jobs),
      ).toBe(false);
      expect(
        enabled(
          job,
          initial,
          "pull_request",
          { action: "ready_for_review" },
          jobs,
        ),
      ).toBe(true);
      expect(
        enabled(
          job,
          initial,
          "pull_request",
          {
            action: "edited",
            changes: { base: { ref: { from: "old-base" } } },
          },
          jobs,
        ),
      ).toBe(true);
    }
  }
  const desktop = read("desktop");
  expect(desktop.jobs.app?.uses).toContain("desktop-build.yml");
  expect(
    enabled(
      "app",
      { changes: { result: "skipped" } },
      "pull_request",
      {},
      desktop.jobs,
    ),
  ).toBe(false);
  expect(
    enabled(
      "app",
      {
        changes: {
          result: "success",
          outputs: { app: "true", draft: "false" },
        },
      },
      "pull_request",
      {},
      desktop.jobs,
    ),
  ).toBe(true);
  // Negative control: an unexpected independent build must be found even on a new label.
  const unexpected = {
    ...desktop.jobs,
    misplaced: {
      "runs-on": "unknown-pool",
      uses: "./.github/workflows/desktop-build.yml",
    },
  };
  const admitted = Object.keys(unexpected).filter((job) =>
    enabled(
      job,
      { changes: { result: "skipped" }, app: { result: "skipped" } },
      "pull_request",
      { action: "edited" },
      unexpected,
    ),
  );
  expect(admitted).toContain("misplaced");
});
