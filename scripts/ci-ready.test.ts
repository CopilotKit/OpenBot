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
  type Needs,
  type Pull,
  readNeeds,
  requireCurrent,
  requireJobs,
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
      needs?: string | string[];
      permissions?: Record<string, string>;
      steps?: { name?: string; env?: Record<string, string>; run?: string }[];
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
  results.changes = {
    result: "success",
    outputs: {
      ...Object.fromEntries(flags.map((flag) => [flag, String(selected)])),
      draft: String(draft),
    },
  };
  return results;
}
function enabled(id: string, results: Needs, eventName = "pull_request") {
  const expression = workflow.jobs[id]?.if ?? "true";
  const values = {
    needs: results,
    github: {
      event_name: eventName,
      repository: "owner/repo",
      event: { pull_request: { ...pull, labels: [] } },
    },
  };
  const tree = new Parser(
    new Lexer(expression).lex().tokens,
    ["github", "needs"],
    [
      { name: "always", minArgs: 0, maxArgs: 0 },
      { name: "cancelled", minArgs: 0, maxArgs: 0 },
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
          expect(enabled(job, needs(true, state))).toBe(!draft);
        for (const job of [
          "static",
          "api",
          "budget",
          "server",
          "watched",
          "verify",
        ])
          expect(enabled(job, needs(true, state))).toBe(true);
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
    const step = workflow.jobs.verify?.steps?.at(-1);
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
    const env: Record<string, string> = {};
    for (const [job, value] of Object.entries(needs()))
      env[`RESULT_${job.toUpperCase().replaceAll("-", "_")}`] = value.result;
    for (const flag of ["draft", ...flags])
      env[`SELECT_${flag.toUpperCase()}`] = flag === "draft" ? "false" : "true";
    writeFileSync(
      join(directory, "event.json"),
      JSON.stringify({ pull_request: { ...pull, labels: [] } }),
    );
    writeFileSync(
      join(directory, "self.json"),
      JSON.stringify({ workflow_id: 7 }),
    );
    writeFileSync(
      join(directory, "runs.json"),
      JSON.stringify({
        workflow_runs: [
          workflowRun(pull),
          workflowRun({ ...pull, number: 124 }, 101),
        ],
      }),
    );
    writeFileSync(join(directory, "pull.json"), JSON.stringify(pull));
    const endpoints = [
      "repos/owner/repo/actions/runs/100",
      `repos/owner/repo/actions/workflows/7/runs?head_sha=${pull.head.sha}&event=pull_request&per_page=100`,
      "repos/owner/repo/pulls/123",
    ];
    const files = ["self", "runs", "pull"];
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
    const run = (extra: Record<string, string | undefined> = {}) => {
      writeFileSync(join(directory, "requests"), "");
      const result = Bun.spawnSync(
        [process.execPath, join(import.meta.dir, "ci-ready.ts")],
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
          },
          stdout: "pipe",
          stderr: "pipe",
        },
      );
      return {
        status: result.exitCode,
        requests: readFileSync(join(directory, "requests"), "utf8")
          .trim()
          .split("\n")
          .filter(Boolean),
      };
    };
    const ready = run();
    expect(ready.status).toBe(0);
    expect(ready.requests).toEqual(endpoints);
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
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
