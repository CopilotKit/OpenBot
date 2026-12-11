/**
 * Every job here that calls a reusable workflow (`uses: $/.github/workflows/<file>`, or one of
 * this repository at a commit sha) calls one that GitHub will start.
 *
 * WHY (10 Dec 2026). Another repository called Stop a run here at a pinned commit, granting it only
 * `actions: write`, while this file declares `permissions: contents: read` at the top. A called
 * workflow may not ask for more than its caller grants, so GitHub refused every dispatch at startup
 * (startup_failure, no job, no log). Nothing read the called file, so nothing went red. The same
 * holds for the calls made here: the release's call of CI, Desktop's of the app build.
 *
 * For each call, the called file as it is at that ref (this tree, or GitHub's copy of a pinned
 * commit) is held to:
 * - it parses, and it is callable (`on: workflow_call`);
 * - every input the call passes is one it declares, and every input it requires is passed;
 * - neither its own `permissions` nor any of its jobs' ask for more than the calling job grants
 *   ("The GITHUB_TOKEN permissions passed from the caller workflow can be only downgraded (not
 *   elevated) by the called workflow",
 *   https://docs.github.com/en/actions/reference/workflows-and-actions/reusing-workflow-configurations),
 *   and the same for the calls it makes in turn.
 */
import { describe, expect, test, setDefaultTimeout } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// It starts real processes (scripts/test-timeouts.ts): 5x its slowest test (1 ms on a laptop), at least 15 s, not bun's default 5 s.
setDefaultTimeout(15_000);

const ROOT = join(import.meta.dir, "..");
const WORKFLOWS = ".github/workflows";
const SHARED = "CopilotKit/OpenBot";

type Permissions = Record<string, string> | string | undefined;
type Job = {
  uses?: string;
  with?: Record<string, unknown>;
  permissions?: Permissions;
};
type Workflow = {
  on?: unknown;
  permissions?: Permissions;
  jobs?: Record<string, Job>;
};

const SCOPES = [
  "actions",
  "attestations",
  "checks",
  "contents",
  "deployments",
  "discussions",
  "id-token",
  "issues",
  "models",
  "packages",
  "pages",
  "pull-requests",
  "repository-projects",
  "security-events",
  "statuses",
];
const rank = (level?: string) =>
  ({ none: 0, read: 1, write: 2 })[level ?? "none"] ?? 0;

/** A `permissions` value as one level per scope; undefined when it says nothing. */
function levels(value: Permissions): Record<string, number> | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "string")
    return Object.fromEntries(
      SCOPES.map((scope) => [
        scope,
        value === "write-all" ? 2 : value === "read-all" ? 1 : 0,
      ]),
    );
  return Object.fromEntries(
    Object.entries(value).map(([scope, level]) => [scope, rank(level)]),
  );
}

const cache = new Map<string, string>();

/** The called file's text at its ref: this tree, this repository's objects, or GitHub's copy. */
async function calledText(uses: string): Promise<string> {
  const local = /^(?:\$|\.)\/(\.github\/workflows\/[^@]+)$/.exec(uses);
  if (local?.[1]) return readFileSync(join(ROOT, local[1]), "utf8");
  const remote = new RegExp(
    `^${SHARED}/(\\.github/workflows/[^@]+)@([0-9a-f]{40})$`,
  ).exec(uses);
  if (!remote?.[1] || !remote[2])
    throw new Error(`a call this test cannot read: ${uses}`);
  const [, path, sha] = remote;
  const key = `${sha}:${path}`;
  const known = cache.get(key);
  if (known !== undefined) return known;
  let text = "";
  const shown = Bun.spawnSync(["git", "-C", ROOT, "show", key]);
  if (shown.exitCode === 0) text = shown.stdout.toString();
  if (!text) {
    const response = await fetch(
      `https://raw.githubusercontent.com/${SHARED}/${sha}/${path}`,
    );
    if (!response.ok)
      throw new Error(`${uses}: GitHub answered ${response.status}`);
    text = await response.text();
  }
  cache.set(key, text);
  return text;
}

const files = readdirSync(join(ROOT, WORKFLOWS))
  .filter((name) => /\.ya?ml$/.test(name))
  .sort();
const workflow = (name: string) =>
  Bun.YAML.parse(readFileSync(join(ROOT, WORKFLOWS, name), "utf8")) as Workflow;

const calls = files.flatMap((file) =>
  Object.entries(workflow(file).jobs ?? {})
    .filter(([, job]) => job.uses?.includes(".github/workflows/"))
    .map(([id, job]) => [`${file}: ${id}`, file, job] as const),
);

/** What a called workflow, and what it calls in turn, asks for over what its caller grants. */
async function problems(
  where: string,
  uses: string,
  given: Record<string, unknown>,
  grant: Record<string, number>,
  depth = 0,
): Promise<string[]> {
  if (depth > 10) return [`${where}: calls nested past GitHub's ten levels`];
  const found: string[] = [];
  const called = Bun.YAML.parse(await calledText(uses)) as Workflow;
  const on = called.on as Record<string, unknown> | string | string[];
  const triggers =
    typeof on === "string"
      ? [on]
      : Array.isArray(on)
        ? on
        : Object.keys(on ?? {});
  if (!triggers.includes("workflow_call"))
    return [`${where}: ${uses} is not callable (no workflow_call)`];
  const declared =
    (
      on as Record<
        string,
        { inputs?: Record<string, { required?: boolean; default?: unknown }> }
      >
    ).workflow_call?.inputs ?? {};
  for (const name of Object.keys(given))
    if (!(name in declared))
      found.push(
        `${where}: passes input ${name}, which ${uses} does not declare`,
      );
  for (const [name, input] of Object.entries(declared))
    if (input?.required && input.default === undefined && !(name in given))
      found.push(`${where}: does not pass ${name}, which ${uses} requires`);
  const over = (asked: Record<string, number> | undefined, what: string) => {
    for (const [scope, level] of Object.entries(asked ?? {}))
      if (level > (grant[scope] ?? 0))
        found.push(
          `${where}: ${what} asks ${scope}: ${["none", "read", "write"][level]}, the call grants ${["none", "read", "write"][grant[scope] ?? 0]}`,
        );
  };
  over(levels(called.permissions), `${uses} (its own permissions)`);
  for (const [id, job] of Object.entries(called.jobs ?? {})) {
    const asked = levels(job.permissions) ?? levels(called.permissions);
    over(asked, `${uses} job ${id}`);
    if (job.uses?.includes(".github/workflows/")) {
      // What the nested call is granted: what that job asks, never more than it was granted.
      const nested = Object.fromEntries(
        Object.entries(asked ?? grant).map(([scope, level]) => [
          scope,
          Math.min(level, grant[scope] ?? 0),
        ]),
      );
      const ref =
        job.uses.startsWith("./") || job.uses.startsWith("$/")
          ? uses.replace(
              /\.github\/workflows\/[^@]+/,
              job.uses.slice(2).split("@")[0] as string,
            )
          : job.uses;
      found.push(
        ...(await problems(
          `${where} > ${id}`,
          ref,
          job.with ?? {},
          nested,
          depth + 1,
        )),
      );
    }
  }
  return found;
}

describe("every call of a reusable workflow is one GitHub starts", () => {
  test("the calls are found, the release's call of CI among them", () => {
    expect(calls.map(([name]) => name)).toContain(
      "publish-release.yml: checks",
    );
    expect(calls.length).toBeGreaterThan(3);
  });

  test.each(calls)("%s", async (name, file, job) => {
    const caller = workflow(file);
    // The calling job's grant; without one, the workflow's. A caller that sets neither gets
    // GitHub's default, which this repository does not rely on.
    const grant = levels(job.permissions) ?? levels(caller.permissions);
    expect(grant, `${name} grants nothing explicitly`).toBeDefined();
    expect(
      await problems(name, job.uses as string, job.with ?? {}, grant ?? {}),
    ).toEqual([]);
  });
});
