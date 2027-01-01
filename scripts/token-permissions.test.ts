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
//
// A call that writes needs `write` in its own scope. `gh pr comment` is GraphQL's addComment on the
// pull request, which needs `pull-requests: write`, as GitHub's own example grants
// (https://docs.github.com/en/contributing/writing-for-github-docs/annotating-code-examples).
// `issues: write` is not enough, though REST's issue-comment endpoint takes either: Main red
// revert's rerun job had only that, so every warning it tried to post failed with 403 "Resource not
// accessible by integration (addComment)".

const root = join(import.meta.dir, "..");
const workflowsDir = join(root, ".github/workflows");

/**
 * Steps whose script has a call of this scope on a path the step never takes, or makes it with
 * another token than the run's, by `workflow:job:scope` (`:write` for a write), with why. Each must
 * still be needed.
 */
const NOT_CALLED: Record<string, string> = {
  "bot-pr-canary.yml:canary:pull-requests:write":
    "bot-pr-canary.ts opens and closes its pull request with the CI App's token (GH_TOKEN); the run's token (READ_TOKEN) only reads it back",
  "main-red-revert.yml:rerun:issues:write":
    "main-red-revert.ts --phase rerun returns after its comment on the pull request; the issue is the revert job's (--phase act)",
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
// The command and its subcommand, in a shell line or a script's `gh([...])` argument list.
const COMMAND =
  /\bgh(?:\.sh)?\s+(pr|issue|run|workflow)\s+([\w-]+)|\bgh\w*\(\s*\[\s*"(pr|issue|run|workflow)"(?:\s*,\s*"([\w-]+)")?/g;
/** Subcommands that write, so need `write` in their scope. */
const WRITES: Record<string, string[]> = {
  pr: ["comment", "create", "edit", "close", "reopen"],
  issue: ["comment", "create", "edit", "close", "reopen"],
  run: ["rerun", "cancel"],
  workflow: ["run"],
};

type Level = "read" | "write";

/** The scopes the calls in a step's code need, each with the least level it needs. */
function scopesOf(code: string): Map<string, Level> {
  const scopes = new Map<string, Level>();
  const need = (scope: string, level: Level) => {
    if (scopes.get(scope) !== "write") scopes.set(scope, level);
  };
  // A script's argument list spread over lines reads as one line.
  const joined = code.replace(/\bgh\w*\(\s*\[[^\]]*\]/g, (list) =>
    list.replace(/\s*\n\s*/g, " "),
  );
  for (const raw of joined.split("\n")) {
    const line = raw.trim();
    if (/^(\/\/|\*|\/\*|#)/.test(line)) continue;
    for (const m of line.matchAll(PATH)) {
      const tail = line.slice((m.index ?? 0) + m[0].length);
      const timeline =
        m[1] === "issues" && /^\/(?:\$\{[^}]+\}|\d+)\/timeline\b/.test(tail);
      need(
        timeline ? "issue-timeline" : (SCOPE_OF_PATH[m[1] as string] as string),
        "read",
      );
    }
    // `--repo owner/name` is a call to another repository.
    if (/--repo\s+["']?[\w-]+\/[\w-]+/.test(line)) continue;
    for (const m of line.matchAll(COMMAND)) {
      const command = (m[1] ?? m[3]) as string;
      const sub = m[2] ?? m[4] ?? "";
      need(
        SCOPE_OF_COMMAND[command] as string,
        WRITES[command]?.includes(sub) ? "write" : "read",
      );
    }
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

function grants(
  permissions: Permissions,
  scope: string,
  level: Level,
): boolean {
  // GitHub's issue timeline endpoint accepts either read scope.
  if (scope === "issue-timeline")
    return (
      grants(permissions, "issues", level) ||
      grants(permissions, "pull-requests", level)
    );
  // No block: the repository's default, which this test doesn't judge.
  if (permissions === undefined) return true;
  if (typeof permissions === "string")
    return level === "write"
      ? permissions === "write-all"
      : permissions.endsWith("-all");
  return level === "write"
    ? permissions[scope] === "write"
    : permissions[scope] === "read" || permissions[scope] === "write";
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
          for (const [scope, level] of scopesOf(runTokenCode(w, job, step)))
            if (!grants(job.permissions ?? w.permissions, scope, level))
              missing.add(
                `${file}:${id}:${scope}${level === "write" ? ":write" : ""}`,
              );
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
    const of = (code: string) => [...scopesOf(code)];
    expect(
      of(`gh(["api", \`repos/${v("repo")}/pulls/${v("n")}\`], read)`),
    ).toEqual([["pull-requests", "read"]]);
    expect(
      of(
        `\`${v("api")}/repos/${v("repository")}/issues?labels=flaky&state=open\``,
      ),
    ).toEqual([["issues", "read"]]);
    expect(of('gh run cancel "$id" --repo "$GITHUB_REPOSITORY"')).toEqual([
      ["actions", "write"],
    ]);
    expect(of('gh(["pr", "close", url, "--repo", repository], app)')).toEqual([
      ["pull-requests", "write"],
    ]);
    expect(of('gh pr view "$PR" --json labels')).toEqual([
      ["pull-requests", "read"],
    ]);
    // A comment on a pull request, spread over lines as main-red-revert.ts writes it, and on an issue.
    expect(
      of(
        'gh([\n  "pr",\n  "comment",\n  String(n),\n  "--body",\n  body,\n]);',
      ),
    ).toEqual([["pull-requests", "write"]]);
    expect(of('gh issue comment "$N" --body-file note.md')).toEqual([
      ["issues", "write"],
    ]);
    // Another repository's call, and a comment, need nothing here.
    expect([
      ...of("gh pr list --repo CopilotKit/OpenBot --state open"),
      ...of(`// reads repos/${v("repository")}/pulls/1`),
    ]).toEqual([]);
  });

  test("the lifecycle endpoint can use the existing pull-request read grant", () => {
    const calls = scopesOf(
      "lifecycle(`repos/$REPOSITORY/issues/7/timeline`, get)",
    );
    expect([...calls]).toEqual([["issue-timeline", "read"]]);
    expect([
      ...scopesOf('gh api "repos/$REPOSITORY/issues/7/timeline?per_page=100"'),
    ]).toEqual([["issue-timeline", "read"]]);
    expect(grants({ "pull-requests": "read" }, "issue-timeline", "read")).toBe(
      true,
    );
    expect(grants({ issues: "read" }, "issue-timeline", "read")).toBe(true);
    expect(grants({ contents: "read" }, "issue-timeline", "read")).toBe(false);
    expect(grants({ "pull-requests": "read" }, "issues", "read")).toBe(false);
  });

  test("a write needs write: read alone, or write in another scope, is not enough", () => {
    const comment = scopesOf('gh pr comment "$PR" --body x');
    const level = comment.get("pull-requests") as Level;
    expect(
      grants(
        { "pull-requests": "read", issues: "write" },
        "pull-requests",
        level,
      ),
    ).toBe(false);
    expect(grants({ "pull-requests": "write" }, "pull-requests", level)).toBe(
      true,
    );
    expect(grants("read-all", "pull-requests", level)).toBe(false);
  });
});
