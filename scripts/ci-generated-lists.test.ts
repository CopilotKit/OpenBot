/**
 * A list CI generates (the tests set aside, the test files picked, per-file durations, a plan, any
 * `toJSON` of a context) reaches a process as a FILE, never whole through an environment variable, a
 * `run:` script's text, or an action input (a composite action's step gets it as an environment
 * variable, a JavaScript action as INPUT_*): each grows, and Linux caps one environment string or
 * argument at 128 KB (MAX_ARG_STRLEN). A scalar read out of one (`fromJSON(x).field`) is fine.
 *
 * On 17 December 2026 a list of per-file test durations, handed to each test shard as an action input
 * and then an environment variable, reached 131,250 bytes, and every shard failed to start with
 * "Argument list too long". Here the tests set aside went to every test job the same way; they now go
 * in the run's flaky-tests-quarantine artifact (.github/actions/flaky-tests-list, `artifact`).
 *
 * KNOWN, below, are the cases left, each with why it stays small. The list only shrinks: an entry
 * that no longer matches fails the test, and a new case fails until it goes through a file.
 */
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";

// The scan starts `git ls-files`.
setDefaultTimeout(15_000);

// Output and input names that carry a generated list.
const GROWING = new Set([
  "plan",
  "test-files",
  "timings",
  "files",
  "list",
  "flaky_tests",
  "flaky-tests",
  "units",
  "components",
  "pairs",
  "parts",
  "specs",
  "upgrades",
  "keys",
]);

const PUBLISHED_IMAGES =
  "the committed .github/published-images.json, a handful of image names changed by hand: 337 bytes";

const KNOWN: Record<string, string> = {
  "flaky-tests-quarantine/action.yml | action | env LIST | ${{ inputs.list }}":
    "only for a caller whose first job is on an older pin of flaky-tests-list; goes once none is",
  "ci.yml | job component-dockerfiles | env IMAGES | ${{ needs.component-list.outputs.components }}":
    PUBLISHED_IMAGES,
  "images.yml | job reuse | env IMAGES | ${{ needs.components.outputs.components }}":
    PUBLISHED_IMAGES,
  "images.yml | job manifest | env COMPONENTS | ${{ needs.components.outputs.components }}":
    PUBLISHED_IMAGES,
};

type Step = {
  run?: string;
  env?: Record<string, unknown>;
  with?: Record<string, unknown>;
};
type Doc = {
  env?: Record<string, unknown>;
  jobs?: Record<string, { env?: Record<string, unknown>; steps?: Step[] }>;
  runs?: { steps?: Step[] };
};

const ROOT = join(import.meta.dir, "..");
const tracked = (): string[] =>
  new TextDecoder()
    .decode(
      Bun.spawnSync(["git", "-C", ROOT, "ls-files", ".github"], {
        stdout: "pipe",
      }).stdout,
    )
    .split("\n")
    .filter((path) =>
      /^\.github\/(workflows\/[^/]+|actions\/[^/]+\/action)\.ya?ml$/.test(path),
    );

/** Whether one `${{ }}` expression hands a generated list on whole. */
function wholeList(expression: string, file: string): boolean {
  // A scalar read out of a parsed list is fine: drop `fromJSON(...)` followed by a field.
  let rest = expression.replace(
    /fromJSON\(\s*[\w.*-]+\s*\)(\.[\w-]+)+/g,
    "SCALAR",
  );
  // Each job's result alone is small and bounded by the workflow.
  rest = rest.replace(/toJSON\(\s*needs\.\*\.result\s*\)/g, "SCALAR");
  // CI's selector calls its boolean "components" too; the component-list job's output
  // is the growing list. Only the selector's scalar is safe in the environment.
  if (file === ".github/workflows/ci.yml")
    rest = rest.replace(/\bneeds\.changes\.outputs\.components\b/g, "SCALAR");
  // This snapshot of the PR draft flag is a single boolean or null.
  rest = rest.replace(
    /toJSON\(\s*github\.event\.pull_request\.draft\s*\)/g,
    "SCALAR",
  );
  if (/toJSON\(/.test(rest)) return true;
  for (const match of rest.matchAll(/\b(?:outputs|inputs)\.([\w-]+)/g))
    if (GROWING.has(match[1] ?? "")) return true;
  return false;
}

/** Every place a list reaches a process whole: `file | job | env/with/run name | ${{ expression }}`. */
function findings(files: Record<string, string>): string[] {
  const found = new Set<string>();
  const scan = (at: string, what: string, value: unknown) => {
    if (typeof value !== "string") return;
    for (const match of value.matchAll(/\$\{\{([^}]*)\}\}/g))
      if (
        wholeList(
          match[1] ?? "",
          at.startsWith("ci.yml |") ? ".github/workflows/ci.yml" : "",
        )
      )
        found.add(`${at} | ${what} | ${match[0].trim()}`);
  };
  const env = (at: string, vars?: Record<string, unknown>) => {
    for (const [name, value] of Object.entries(vars ?? {}))
      scan(at, `env ${name}`, value);
  };
  const steps = (at: string, list?: Step[]) => {
    for (const step of list ?? []) {
      env(at, step.env);
      scan(at, "run", step.run);
      for (const [name, value] of Object.entries(step.with ?? {}))
        scan(at, `with ${name}`, value);
    }
  };
  for (const [path, text] of Object.entries(files)) {
    const file = path.replace(/^\.github\/(workflows|actions)\//, "");
    const doc = (parse(text) ?? {}) as Doc;
    env(`${file} | workflow`, doc.env);
    for (const [name, job] of Object.entries(doc.jobs ?? {})) {
      env(`${file} | job ${name}`, job.env);
      steps(`${file} | job ${name}`, job.steps);
    }
    steps(`${file} | action`, doc.runs?.steps);
  }
  return [...found].sort();
}

describe("a generated list reaches a process as a file, never whole through the environment or a command line", () => {
  test("no workflow or action hands one on whole, but the known cases, which only shrink", () => {
    const files: Record<string, string> = {};
    for (const path of tracked())
      files[path] = readFileSync(join(ROOT, path), "utf8");
    const found = findings(files);
    expect(found.filter((where) => !KNOWN[where])).toEqual([]);
    expect(
      Object.keys(KNOWN).filter((where) => !found.includes(where)),
    ).toEqual([]);
  });

  test("CI's boolean selector is bounded; the component list itself is not", () => {
    expect(
      wholeList("needs.changes.outputs.components", ".github/workflows/ci.yml"),
    ).toBe(false);
    expect(
      wholeList(
        "needs.component-list.outputs.components",
        ".github/workflows/ci.yml",
      ),
    ).toBe(true);
    expect(
      wholeList(
        "needs.changes.outputs.components",
        ".github/workflows/images.yml",
      ),
    ).toBe(true);
  });

  test("the rule, on the shape that broke the shards and the set-aside list as it was", () => {
    const before = {
      ".github/workflows/ci.yml": `
jobs:
  test:
    steps:
      - uses: $/.github/actions/test-shard
        with:
          shard: \${{ matrix.shard }}/\${{ fromJSON(needs.plan.outputs.plan).tests.of }}
          timings: \${{ needs.plan.outputs.timings }}
      - uses: $/.github/actions/flaky-tests-quarantine
        with:
          list: \${{ needs.changes.outputs.flaky_tests }}
  verify:
    steps:
      - run: echo '\${{ toJSON(needs) }}'
        env:
          EVERY_RESULT: \${{ toJSON(needs.*.result) }}
`,
      ".github/actions/test-shard/action.yml": `
runs:
  steps:
    - shell: bash
      env:
        TIMINGS: \${{ inputs.timings }}
        SHARD: \${{ inputs.shard }}
      run: printf '%s' "$TIMINGS" > timings.json
`,
    };
    expect(findings(before)).toEqual([
      `ci.yml | job test | with list | \${{ needs.changes.outputs.flaky_tests }}`,
      `ci.yml | job test | with timings | \${{ needs.plan.outputs.timings }}`,
      `ci.yml | job verify | run | \${{ toJSON(needs) }}`,
      `test-shard/action.yml | action | env TIMINGS | \${{ inputs.timings }}`,
    ]);
  });
});
