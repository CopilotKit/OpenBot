/**
 * What a pull request cannot narrow (.github/ci-run-everything.json, scripts/ci-changes.ts): a pull
 * request runs only the tests its own diff reaches by the import graph, except when it changes a
 * file every test or job reads however it is imported. Those are the files on the list, and the test
 * harness, which is generated from the real imports: every preload a bunfig.toml names, the scripts
 * that run and select the tests, and every module they import (scripts/ci-affected.ts, testHarness).
 *
 * Held against this checkout's own files, so a new configuration file (a lockfile, a tsconfig, a
 * workflow, a bundler or test config, a preload) fails here until it is on the list or excluded with
 * a reason, and the list cannot keep a glob or an exclusion that names nothing.
 */
// Every tracked file: any new one may be a configuration file the list has to name.
// ci-reads: **
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";
import { testHarness } from "./ci-affected";
import {
  BUNFIGS,
  CI_TEST_ENTRIES,
  decide,
  isCode,
  type PullRequest,
  RUN_EVERYTHING,
  rulesOf,
  runsEverything,
} from "./ci-changes";

setDefaultTimeout(15_000);

const ROOT = join(import.meta.dir, "..");

const tracked = Bun.spawnSync(["git", "ls-files", "-z"], { cwd: ROOT })
  .stdout.toString()
  .split("\0")
  .filter(Boolean);

const harness = testHarness(ROOT, BUNFIGS, CI_TEST_ENTRIES);

const matcher = (...patterns: string[]) => {
  const globs = patterns.map((pattern) => new Bun.Glob(pattern));
  return (path: string) => globs.some((glob) => glob.match(path));
};

/**
 * A configuration file, by what kind of file it is rather than by this tree's names: what installs
 * dependencies, configures the compiler, the linter, a bundler or the test runner, sets the
 * environment, or runs CI, and the test runner's setup.
 */
const configuration = matcher(
  ".github/**",
  "**/package.json",
  "**/package-lock.json",
  "**/bun.lock",
  "**/bun.lockb",
  "**/yarn.lock",
  "**/pnpm-lock.yaml",
  "**/bunfig.toml",
  "**/tsconfig*.json",
  "**/biome.json",
  "**/biome.jsonc",
  "**/*.config.{ts,js,mjs,cjs,mts,cts,json}",
  "**/{playwright,vitest,jest}.*",
  "**/.env*",
  "**/.npmrc",
  "**/.nvmrc",
  "**/.bun-version",
  "**/.tool-versions",
  "**/.editorconfig",
  "**/.gitignore",
  "**/.gitattributes",
  "**/.dockerignore",
  "tests/support/**",
  "**/tests/preload*",
  "**/test-setup*",
  "**/setup-tests*",
);

/** Configuration a pull request can change: code, not documents or tests. */
const configurationFiles = tracked.filter(
  (path) => isCode(path) && (configuration(path) || harness.has(path)),
);

describe("the list of what runs everything", () => {
  test("every configuration file in the tree runs everything, or is excluded with a reason", () => {
    const unlisted = configurationFiles.filter(
      (path) =>
        !runsEverything(path) &&
        !harness.has(path) &&
        !RUN_EVERYTHING.notRunEverything[path],
    );
    // Add each to runEverything in .github/ci-run-everything.json, or to notRunEverything with why a
    // change to it cannot reach a test the import graph misses.
    expect(unlisted).toEqual([]);
  });

  test("every exclusion names a configuration file in the tree that the list does not cover, and says why", () => {
    for (const [path, reason] of Object.entries(
      RUN_EVERYTHING.notRunEverything,
    )) {
      expect({
        path,
        tracked: tracked.includes(path),
        configuration: configurationFiles.includes(path),
        alsoRunsEverything: runsEverything(path) || harness.has(path),
        reasoned: reason.trim().length >= 20,
      }).toEqual({
        path,
        tracked: true,
        configuration: true,
        alsoRunsEverything: false,
        reasoned: true,
      });
    }
  });

  test("every glob on the list names a file in the tree", () => {
    const dead = RUN_EVERYTHING.runEverything.filter(
      (pattern) => !tracked.some((path) => new Bun.Glob(pattern).match(path)),
    );
    expect(dead).toEqual([]);
  });
});

describe("the test harness, from the real imports", () => {
  test("the preloads, what they import, and the scripts that run the tests", () => {
    const files = [...harness];
    // Named in bunfig.toml's preload.
    expect(files).toContain("tests/support/network-guard.ts");
    expect(files).toContain("app/tests/preload.ts");
    // Imported by app/tests/preload.ts, so run before every test file: no list names it.
    expect(files).toContain("app/src/lib/client.ts");
    // What `bun run test:ci` runs, and what that imports.
    expect(files).toContain("scripts/test-ci.ts");
    expect(files).toContain("scripts/flaky-tests.ts");
    // The pretest hook every `bun run test` fires.
    expect(files).toContain("scripts/generate-app-config.ts");
    // A module only a test imports is no part of it.
    expect(files).not.toContain("shared/context-window.ts");
  });

  test("a pull request changing a module a preload imports runs everything", () => {
    const pr: PullRequest = {
      labels: [],
      headRef: "fix/a-thing",
      headRepository: "CopilotKit/OpenBot",
      repository: "CopilotKit/OpenBot",
      head: "c1",
      base: "m0",
    };
    const outputs = rulesOf("ci").map((rule) => rule.output);
    const decision = decide("ci", pr, {
      ancestors: () => ["c1", "m0"],
      passed: () => new Set(rulesOf("ci").flatMap((rule) => rule.checks)),
      diff: () => [
        { path: "app/src/lib/organizations/current.ts", deleted: false },
      ],
      mentions: () => [],
      read: () => undefined,
      releaseViolations: () => [],
      harness: () => harness,
    });
    expect(outputs.filter((output) => !decision.run[output])).toEqual([]);
    expect(decision.run.partial).toBe(false);
  });
});
