import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CI_RULES } from "./ci-changes";

// A check that runs first on the day of the release finds on that day what a pull request merged
// days before. 1.2.16's policy upgraded databases from where no release had left them, and only
// Publish release's `verify` found it. So every script Publish release runs on the release commit
// also runs in CI on the pull request that changes what it reads, or is named below with the
// reason only a release can run it, so a new release-time check is placed one way or the other
// the day it is added.

const root = join(import.meta.dir, "..");
type Step = { run?: string };
type Job = { needs?: string | string[]; if?: string; steps?: Step[] };
const workflow = (file: string) =>
  Bun.YAML.parse(
    readFileSync(join(root, ".github/workflows", file), "utf8"),
  ) as { jobs: Record<string, Job> };

/** Each repository script a step runs, with the flags it passes: `scripts/x.ts --flag`. */
function commands(job: Job): string[] {
  const found: string[] = [];
  for (const step of job.steps ?? [])
    for (const match of (step.run ?? "").matchAll(
      /(?:^|[\s"'(=])((?:desktop\/)?scripts\/[\w./-]+\.(?:ts|sh))((?:[ \t]+--?[a-z][\w-]*)*)/g,
    ))
      found.push(
        [
          match[1],
          ...(match[2] ?? "").trim().split(/\s+/).filter(Boolean),
        ].join(" "),
      );
  return found;
}

/**
 * What Publish release runs that a pull request cannot: it needs the release's tag, its built
 * assets or its refs, or it decides something about this release alone.
 */
const RELEASE_ONLY: Record<string, string> = {
  "scripts/release-candidate-check.ts":
    "compares a final with its last candidate's tag, which exists only once that is cut",
  "scripts/release-becomes-latest.sh":
    "decides whether this release becomes Latest among those published",
  "scripts/release-ci-gate.ts":
    "decides which of CI's checks the release commit runs again",
  "scripts/release-manifest.ts":
    "writes the release manifest from the images the release itself built",
  "scripts/release-manifest.ts --adopt-provenance":
    "keeps the provenance of an asset the release already published",
  "scripts/release-attach-installers.sh":
    "attaches the release's own installers to its GitHub release",
  "scripts/release-main-images.sh":
    "moves main back to main's images once the release is out",
  "desktop/scripts/cli-bundle.ts":
    "bundles the release's CLI for its image list; desktop.yml builds it on a pull request",
};

/** Every script a pull request's run of ci.yml can start: all jobs but those held to a push. */
function pullRequestCommands(): Set<string> {
  const found = new Set<string>();
  for (const job of Object.values(workflow("ci.yml").jobs)) {
    if (/event_name == 'push'/.test(job.if ?? "")) continue;
    for (const command of commands(job)) found.add(command);
  }
  return found;
}

describe("the release's checks run on the pull requests that change what they read", () => {
  const release = new Set(
    Object.values(workflow("publish-release.yml").jobs).flatMap(commands),
  );

  test("the publish's scripts are read from the file (a rename here cannot empty the list)", () => {
    expect(release).toContain("scripts/release-manifest.ts --validate-policy");
    expect(release.size).toBeGreaterThan(8);
  });

  test("every script Publish release runs also runs in CI on a pull request, or says why it cannot", () => {
    const onPullRequests = pullRequestCommands();
    const unplaced = [...release].filter(
      (command) => !onPullRequests.has(command) && !(command in RELEASE_ONLY),
    );
    expect(unplaced).toEqual([]);
  });

  test("no script is named release-only that the publish no longer runs, or a pull request runs", () => {
    const onPullRequests = pullRequestCommands();
    const stale = Object.keys(RELEASE_ONLY).filter(
      (command) => !release.has(command) || onPullRequests.has(command),
    );
    expect(stale).toEqual([]);
  });

  test("the policy check is a job of ci.yml that verify waits on, started by what it reads", () => {
    const ci = workflow("ci.yml");
    const [name, job] =
      Object.entries(ci.jobs).find(([, job]) =>
        commands(job).includes("scripts/release-manifest.ts --validate-policy"),
      ) ?? [];
    expect(name).toBeDefined();
    const needs = ci.jobs.verify?.needs;
    expect(Array.isArray(needs) ? needs : [needs]).toContain(name);
    const output = /needs\.changes\.outputs\.(\w+) == 'true'/.exec(
      job?.if ?? "",
    )?.[1];
    expect(output).toBeDefined();
    const rule = CI_RULES.find((candidate) => candidate.output === output);
    expect(rule).toBeDefined();
    // The policy, the version it is held to, the images it reads the database from, the check.
    for (const path of [
      "release-policy.json",
      "package.json",
      "backend-images.env",
      "scripts/release-manifest.ts",
      "scripts/release-files.sh",
    ])
      expect(rule?.reads(path)).toBe(true);
    // A change to the app alone does not start it.
    expect(rule?.reads("app/src/main.tsx")).toBe(false);
  });
});
