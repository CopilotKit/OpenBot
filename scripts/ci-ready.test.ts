import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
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
  head: { sha: "a".repeat(40), repo: { full_name: "owner/repo" } },
  base: { ref: "main", sha: "b".repeat(40) },
};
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
  test("late completions, retargets, missing runs and rapid pushes cannot authorize a merge", () => {
    const runs = [{ id: 100, head_sha: pull.head.sha, event: "pull_request" }];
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
