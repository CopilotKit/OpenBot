import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// It reads a directory tree, which grows with the repository (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

// A job's `permissions` block sets everything it leaves out to none
// (https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#permissions).
// In a public repository the run's token still reads public data, so a missing read passes here and
// fails in a private copy, where GitHub answers 403 "Resource not accessible by integration". So every
// call a step makes with the run's token (github.token, secrets.GITHUB_TOKEN, or a local action's
// input that defaults to it) needs its scope in the job's permissions, at least `read`.

const root = join(import.meta.dir, "..");
const workflowsDir = join(root, ".github/workflows");

/**
 * Steps whose script has a call of this scope on a path the step never takes, by
 * `workflow:job:scope`, with why. Each must still be needed.
 */
const NOT_CALLED: Record<string, string> = {
  "publish-release.yml:refs:pull-requests":
    "release-refs.ts create writes refs; its pull request read is the freeze command, which CI's verify runs",
  "publish-release.yml:github-release:pull-requests":
    "release-refs.ts create writes refs; its pull request read is the freeze command, which CI's verify runs",
  "release-freeze-check.yml:check:actions":
    "release-freeze.ts check reads the pull request; the runs it reads and reruns are the sweep's",
};

type Permissions = string | Record<string, string> | undefined;
interface Step {
  uses?: string;
  run?: string;
  env?: Record<string, unknown>;
  with?: Record<string, unknown>;
}
interface Job {
  permissions?: Permissions;
  env?: Record<string, unknown>;
  steps?: Step[];
}
interface Workflow {
  permissions?: Permissions;
  env?: Record<string, unknown>;
  jobs?: Record<string, Job>;
}

const RUN_TOKEN = /github\.token|secrets\.GITHUB_TOKEN/;
// This repository as a script names it (a variable), never a literal owner/name: that is another's.
const THIS_REPO = String.raw`repos/(?:\$\{[^}]+\}|\$\w+|\$\{\{\s*github\.repository\s*\}\})/`;
const SCOPE_OF_PATH: Record<string, string> = {
  pulls: "pull-requests",
  issues: "issues",
  labels: "issues",
  "check-runs": "checks",
  "check-suites": "checks",
  actions: "actions",
  statuses: "statuses",
  deployments: "deployments",
};
const PATH = new RegExp(
  `${THIS_REPO}(${Object.keys(SCOPE_OF_PATH).join("|")})\\b`,
  "g",
);
const SCOPE_OF_COMMAND: Record<string, string> = {
  pr: "pull-requests",
  issue: "issues",
  run: "actions",
  workflow: "actions",
};
const COMMAND =
  /\bgh(?:\.sh)?\s+(pr|issue|run|workflow)\s|\bgh\w*\(\s*\[\s*"(pr|issue|run|workflow)"/g;

/** The scopes the calls in a step's code need. */
function scopesOf(code: string): Set<string> {
  const scopes = new Set<string>();
  for (const raw of code.split("\n")) {
    const line = raw.trim();
    if (/^(\/\/|\*|\/\*|#)/.test(line)) continue;
    for (const m of line.matchAll(PATH))
      scopes.add(SCOPE_OF_PATH[m[1] as string] as string);
    // `--repo owner/name` is a call to another repository.
    if (/--repo\s+["']?[\w-]+\/[\w-]+/.test(line)) continue;
    for (const m of line.matchAll(COMMAND))
      scopes.add(SCOPE_OF_COMMAND[(m[1] ?? m[2]) as string] as string);
  }
  return scopes;
}

const onRunToken = (env: unknown) =>
  Object.values((env ?? {}) as Record<string, unknown>).some((v) =>
    RUN_TOKEN.test(String(v)),
  );

/** A script and the scripts it imports from beside it, once each. */
function scriptCode(file: string, seen: Set<string>): string {
  if (seen.has(file) || file.includes(".test.")) return "";
  const path = join(root, "scripts", file);
  if (!existsSync(path)) return "";
  seen.add(file);
  const code = readFileSync(path, "utf8");
  let all = code;
  for (const m of code.matchAll(/from\s+"\.\/([\w./-]+\.ts)"/g))
    all += `\n${scriptCode(m[1] as string, seen)}`;
  return all;
}

/** A run block with the scripts it, or its step's env, names. */
function withScripts(run: string, env?: Record<string, unknown>): string {
  const seen = new Set<string>();
  let code = run;
  const named = [run, ...Object.values(env ?? {}).map(String)].join("\n");
  for (const m of named.matchAll(/scripts\/([\w./-]+\.(?:ts|sh|mjs|js))/g))
    code += `\n${scriptCode(m[1] as string, seen)}`;
  return code;
}

/** The code of a local composite action that runs on the caller's run token. */
function composite(step: Step): string {
  const path = join(root, step.uses as string, "action.yml");
  if (!existsSync(path)) return "";
  const action = Bun.YAML.parse(readFileSync(path, "utf8")) as {
    inputs?: Record<string, { default?: unknown }>;
    runs?: { steps?: Step[] };
  };
  // An input the caller sets to the run token, or leaves at a default that is the run token.
  const tokenInputs = new Set(
    Object.entries(action.inputs ?? {})
      .filter(([name, input]) =>
        RUN_TOKEN.test(String(step.with?.[name] ?? input.default ?? "")),
      )
      .map(([name]) => name),
  );
  let code = "";
  for (const inner of action.runs?.steps ?? []) {
    if (!inner.run) continue;
    const values = Object.values(inner.env ?? {}).map(String);
    if (
      values.some(
        (v) =>
          RUN_TOKEN.test(v) ||
          [...v.matchAll(/inputs\.([\w-]+)/g)].some((m) =>
            tokenInputs.has(m[1] as string),
          ),
      )
    )
      code += `\n${withScripts(inner.run, inner.env)}`;
  }
  return code;
}

/** The code of a step that calls GitHub with the run's token, or "". */
function runTokenCode(w: Workflow, job: Job, step: Step): string {
  if (step.uses?.startsWith("actions/github-script")) {
    const token = step.with?.["github-token"];
    if (token !== undefined && !RUN_TOKEN.test(String(token))) return "";
    return String(step.with?.script ?? "").replace(
      /\brest\.(pulls|issues|checks|actions)\./g,
      (_, api: string) =>
        `repos/$repo/${api === "checks" ? "check-runs" : api} `,
    );
  }
  if (step.uses?.startsWith("./.github/actions/")) return composite(step);
  if (
    step.run &&
    (onRunToken(step.env) || onRunToken(job.env) || onRunToken(w.env))
  )
    return withScripts(step.run, step.env);
  return "";
}

function grants(permissions: Permissions, scope: string): boolean {
  // No block: the repository's default, which this test doesn't judge.
  if (permissions === undefined) return true;
  if (typeof permissions === "string") return permissions.endsWith("-all");
  return permissions[scope] === "read" || permissions[scope] === "write";
}

describe("the run's token has a scope for every call made with it", () => {
  test("every call's scope is in its job's permissions", () => {
    const missing = new Set<string>();
    for (const file of readdirSync(workflowsDir).filter((f) =>
      /\.ya?ml$/.test(f),
    )) {
      const w = Bun.YAML.parse(
        readFileSync(join(workflowsDir, file), "utf8"),
      ) as Workflow;
      for (const [id, job] of Object.entries(w.jobs ?? {}))
        for (const step of job.steps ?? [])
          for (const scope of scopesOf(runTokenCode(w, job, step)))
            if (!grants(job.permissions ?? w.permissions, scope))
              missing.add(`${file}:${id}:${scope}`);
    }
    // Each listed exception is still one, so the list can't hide a call added later.
    expect(Object.keys(NOT_CALLED).filter((key) => !missing.has(key))).toEqual(
      [],
    );
    expect([...missing].filter((key) => !(key in NOT_CALLED)).sort()).toEqual(
      [],
    );
  });

  test("the rule finds a call by each route", () => {
    // A script's `${name}`, written without one in this file.
    const v = (name: string) => ["$", "{", name, "}"].join("");
    expect([
      ...scopesOf(`gh(["api", \`repos/${v("repo")}/pulls/${v("n")}\`], read)`),
    ]).toEqual(["pull-requests"]);
    expect([
      ...scopesOf(
        `\`${v("api")}/repos/${v("repository")}/issues?labels=flaky&state=open\``,
      ),
    ]).toEqual(["issues"]);
    expect([
      ...scopesOf('gh run cancel "$id" --repo "$GITHUB_REPOSITORY"'),
    ]).toEqual(["actions"]);
    expect([
      ...scopesOf('gh(["pr", "close", url, "--repo", repository], app)'),
    ]).toEqual(["pull-requests"]);
    // Another repository's call, and a comment, need nothing here.
    expect([
      ...scopesOf("gh pr list --repo CopilotKit/OpenBot --state open"),
      ...scopesOf(`// reads repos/${v("repository")}/pulls/1`),
    ]).toEqual([]);
  });
});
