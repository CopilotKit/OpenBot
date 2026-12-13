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
 * For each call, the called file as it is at that ref (this tree, or a pinned commit read from git,
 * never over the network) is held to:
 * - it parses, and it is callable (`on: workflow_call`);
 * - every input the call passes is one it declares, and every input it requires is passed;
 * - neither its own `permissions` nor any of its jobs' ask for more than the calling job grants
 *   ("The GITHUB_TOKEN permissions passed from the caller workflow can be only downgraded (not
 *   elevated) by the called workflow",
 *   https://docs.github.com/en/actions/reference/workflows-and-actions/reusing-workflow-configurations),
 *   and the same for the calls it makes in turn;
 * - every secret it declares `required` is passed, unless the call passes `secrets: inherit`, and
 *   every secret the call passes is one it declares.
 *
 * And every workflow here that can be called reads only the secrets it declares under
 * `on.workflow_call.secrets` (GITHUB_TOKEN aside, which every job has).
 *
 * WHY (12 Dec 2026). Release signing called Desktop macOS signing and Desktop Windows signing with
 * no `secrets:` at all. Their signing jobs run in the macos-signing environment, whose secrets they
 * read, and every one came out empty: "The caller workflow must still pass the secret. ... If the
 * caller workflow doesn't pass an environment secret, the secret resolves to an empty string in the
 * reusable workflow. The workflow run doesn't show an error"
 * (https://docs.github.com/en/actions/how-tos/reuse-automations/reuse-workflows). 1.2.19's signing
 * at the cut failed at its secrets preflight, and the release was signed from its tag instead. A
 * called workflow that declares what it reads, `required: true` where it cannot run without it,
 * makes GitHub refuse a call that leaves one out, and this test refuses it before it merges.
 */
import { describe, expect, test, setDefaultTimeout } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { readFileAt } from "./git-file";

// It starts real processes (scripts/test-timeouts.ts): 5x its slowest test (1 ms on a laptop), at least 15 s, not bun's default 5 s.
setDefaultTimeout(15_000);

const ROOT = join(import.meta.dir, "..");
const WORKFLOWS = ".github/workflows";
const SHARED = "CopilotKit/OpenBot";

type Permissions = Record<string, string> | string | undefined;
type Secrets = "inherit" | Record<string, unknown> | undefined;
type Job = {
  uses?: string;
  with?: Record<string, unknown>;
  secrets?: Secrets;
  permissions?: Permissions;
};
type Declared = Record<string, { required?: boolean } | null>;
type CallTrigger = {
  inputs?: Record<string, { required?: boolean; default?: unknown }>;
  secrets?: Declared;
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

/** Every job has it, declared or not; GitHub refuses a declaration of it. */
const ALWAYS = new Set(["GITHUB_TOKEN"]);

/**
 * The secrets a workflow reads, by name: `secrets.NAME` or `secrets['NAME']` in any value outside
 * its `on:` block (an `if:` without `${{ }}` included). Comments are not values, so a name in one
 * is not a read.
 */
function secretsRead(parsed: Record<string, unknown>): string[] {
  const names = new Set<string>();
  const walk = (value: unknown): void => {
    if (typeof value === "string") {
      for (const match of value.matchAll(
        /\bsecrets\s*(?:\.\s*([A-Za-z_][A-Za-z0-9_-]*)|\[\s*['"]([^'"]+)['"]\s*\])/g,
      ))
        names.add((match[1] ?? match[2]) as string);
    } else if (Array.isArray(value)) value.forEach(walk);
    else if (value && typeof value === "object")
      Object.values(value).forEach(walk);
  };
  for (const [key, value] of Object.entries(parsed))
    if (key !== "on") walk(value);
  return [...names].filter((name) => !ALWAYS.has(name)).sort();
}

/** What a call's `secrets:` gets wrong against what the called workflow declares. */
function secretProblems(
  where: string,
  uses: string,
  passed: Secrets,
  declared: Declared,
): string[] {
  if (passed === "inherit") return [];
  const found: string[] = [];
  const given = passed ?? {};
  for (const name of Object.keys(given))
    if (!(name in declared))
      found.push(
        `${where}: passes secret ${name}, which ${uses} does not declare`,
      );
  for (const [name, secret] of Object.entries(declared))
    if (secret?.required && !(name in given))
      found.push(
        `${where}: does not pass secret ${name}, which ${uses} requires (pass it by name, or \`secrets: inherit\`)`,
      );
  return found;
}

const cache = new Map<string, string>();

/** The called file's text at its ref: this tree, or this repository's git objects. */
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
  // From git only (scripts/git-file.ts), never over raw.githubusercontent.com: a commit the checkout
  // lacks fails here, saying to fetch it in a CI step before the tests.
  const text = readFileAt(sha, path);
  if (text === undefined) throw new Error(`${uses}: ${sha} has no ${path}`);
  cache.set(key, text);
  return text;
}

const files = readdirSync(join(ROOT, WORKFLOWS))
  .filter((name) => /\.ya?ml$/.test(name))
  .sort();
const workflow = (name: string) =>
  Bun.YAML.parse(readFileSync(join(ROOT, WORKFLOWS, name), "utf8")) as Workflow;

/** A workflow's `on.workflow_call`, or an empty one when it has none (or a bare `workflow_call:`). */
function callTrigger(parsed: Workflow): CallTrigger {
  const on = parsed.on;
  if (!on || typeof on !== "object" || Array.isArray(on)) return {};
  return ((on as Record<string, unknown>).workflow_call ?? {}) as CallTrigger;
}

const callable = files.filter((file) => {
  const on = workflow(file).on;
  return typeof on === "string"
    ? on === "workflow_call"
    : Array.isArray(on)
      ? on.includes("workflow_call")
      : !!on && typeof on === "object" && "workflow_call" in on;
});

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
  passedSecrets: Secrets,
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
  const trigger = callTrigger(called);
  found.push(
    ...secretProblems(where, uses, passedSecrets, trigger.secrets ?? {}),
  );
  const declared = trigger.inputs ?? {};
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
          job.secrets,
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
      await problems(
        name,
        job.uses as string,
        job.with ?? {},
        grant ?? {},
        job.secrets,
      ),
    ).toEqual([]);
  });
});

describe("a workflow that can be called reads only the secrets it declares", () => {
  test("the callable workflows are found, the signing ones among them", () => {
    expect(callable).toEqual(
      expect.arrayContaining([
        "ci.yml",
        "desktop-macos-signing.yml",
        "desktop-signing.yml",
      ]),
    );
  });

  // A secret read but not declared is empty under a call that passes names, with no error: GitHub
  // hands a called workflow only the secrets its call passes.
  test.each(callable)("%s", (file) => {
    const parsed = workflow(file);
    const declared = callTrigger(parsed).secrets ?? {};
    const undeclared = secretsRead(parsed as Record<string, unknown>).filter(
      (name) => !(name in declared),
    );
    expect(
      undeclared,
      `${file} reads these secrets without declaring them under on.workflow_call.secrets`,
    ).toEqual([]);
  });

  // The rule itself, on 1.2.19's own call: Release signing's `mac` passed nothing, and Desktop
  // macOS signing's signing job read the macos-signing environment's secrets.
  test("the rule refuses 1.2.19's call and lets its fix through", () => {
    const called = Bun.YAML.parse(`
on:
  workflow_call:
    secrets:
      APPLE_CERTIFICATE:
        required: true
      OPTIONAL_ONE:
        required: false
jobs:
  sign:
    environment: macos-signing
    if: secrets.OPTIONAL_ONE != ''
    # secrets.IN_A_COMMENT is not a read
    steps:
      - env:
          APPLE_CERTIFICATE: \${{ secrets.APPLE_CERTIFICATE }}
          LEGACY: \${{ secrets['LEGACY_NAME'] }}
          GH_TOKEN: \${{ secrets.GITHUB_TOKEN }}
        run: true
`) as Workflow;
    expect(secretsRead(called as Record<string, unknown>)).toEqual([
      "APPLE_CERTIFICATE",
      "LEGACY_NAME",
      "OPTIONAL_ONE",
    ]);
    const declared = callTrigger(called).secrets ?? {};
    expect(secretProblems("mac", "signing.yml", undefined, declared)).toEqual([
      "mac: does not pass secret APPLE_CERTIFICATE, which signing.yml requires (pass it by name, or `secrets: inherit`)",
    ]);
    expect(
      secretProblems(
        "mac",
        "signing.yml",
        // As written in the call: `${{ secrets.APPLE_CERTIFICATE }}`. Only the name is checked.
        { APPLE_CERTIFICATE: "secrets.APPLE_CERTIFICATE" },
        declared,
      ),
    ).toEqual([]);
    expect(secretProblems("mac", "signing.yml", "inherit", declared)).toEqual(
      [],
    );
    expect(
      secretProblems("mac", "signing.yml", { STRAY: "x" }, declared),
    ).toEqual([
      "mac: passes secret STRAY, which signing.yml does not declare",
      "mac: does not pass secret APPLE_CERTIFICATE, which signing.yml requires (pass it by name, or `secrets: inherit`)",
    ]);
  });
});
