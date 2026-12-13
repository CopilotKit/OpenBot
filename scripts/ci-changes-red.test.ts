/**
 * THE FIX FOR A RED MAIN RUNS WHAT IS RED (scripts/ci-changes.ts, redOutputs). A pull request
 * labelled `fixes-main-red` may merge while main is red (scripts/main-is-green.ts); its fast path
 * used to run only what its own diff reaches, so a fix could merge without running the job that was
 * red (13 December 2026: a fix for a red end-to-end journey merged without its own run running it).
 *
 * Decided as ci-fast-path.test.ts decides real pull requests, against this checkout's module graph,
 * with main's red run as GitHub listed it: run 48921359792 on 12 December 2026, where
 * `app (real browser, Chromium) (shard 4 of 8)` failed.
 */
import { beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { buildTestGraph, entryModules, testHarness } from "./ci-affected";
import {
  BUNFIGS,
  CI_RULES,
  CI_TEST_ENTRIES,
  type Deps,
  decide,
  isBunTest,
  type PullRequest,
  redOutputs,
  SUITE_RULE,
} from "./ci-changes";
import { FIX_LABEL } from "./main-is-green";

// Builds the checkout's module graph once (scripts/test-timeouts.ts): well past bun's default 5 s.
setDefaultTimeout(15_000);

const ROOT = join(import.meta.dir, "..");
const RED_RUN = JSON.parse(
  readFileSync(
    join(import.meta.dir, "ci-changes-red.fixtures", "jobs-48921359792.json"),
    "utf8",
  ),
) as { run: number; jobs: { name: string; conclusion: string | null }[] };
const FAILED = RED_RUN.jobs
  .filter((job) => job.conclusion === "failure")
  .map((job) => job.name);

const listed = (...patterns: string[]) =>
  Bun.spawnSync(["git", "ls-files", "-z", "--", ...patterns], { cwd: ROOT })
    .stdout.toString()
    .split("\0")
    .filter(Boolean);
const read = (path: string) => {
  try {
    return readFileSync(join(ROOT, path), "utf8");
  } catch {
    return undefined;
  }
};

let graph: ReturnType<typeof buildTestGraph> | undefined;
let harness: Set<string> | undefined;
beforeAll(() => {
  graph = buildTestGraph(
    ROOT,
    listed("*.test.ts", "*.test.tsx").filter(isBunTest),
    read,
    entryModules(
      ROOT,
      listed("*.html").filter((page) => !page.includes("workbench/")),
      read,
    ),
  );
}, 60_000);

const ALL_CHECKS = [...CI_RULES, SUITE_RULE].flatMap((rule) => rule.checks);

/**
 * #3279's files (a harness's Python lock and the model lock), which reach no browser test, on main's
 * `m0` where every job passed, with `mainRed` answering as GitHub would.
 */
function pullRequest(labels: string[], mainRed: Deps["mainRed"]) {
  let asked = 0;
  const deps: Deps = {
    ancestors: () => ["c1", "b1", "m0"],
    passed: (sha) => new Set(sha === "m0" ? ALL_CHECKS : []),
    diff: () =>
      [
        "agent-crewai/requirements.in",
        "agent-crewai/requirements.txt",
        "shared/model-lock.json",
      ].map((path) => ({ path, deleted: false })),
    mentions: () => [],
    read,
    releaseViolations: () => [],
    graph: () => graph,
    harness: () => (harness ??= testHarness(ROOT, BUNFIGS, CI_TEST_ENTRIES)),
    mainRed: mainRed
      ? () => {
          asked++;
          return mainRed();
        }
      : undefined,
  };
  const pr: PullRequest = {
    labels,
    headRef: "fix/main-red",
    headRepository: "CopilotKit/OpenBot",
    repository: "CopilotKit/OpenBot",
    head: "c1",
    base: "b1",
  };
  return { decision: decide("ci", pr, deps), asked: () => asked };
}

const whole = (decision: ReturnType<typeof decide>) => ({
  suite: decision.run.suite,
  app_browser: decision.run.app_browser,
  app_browser_webkit: decision.run.app_browser_webkit,
  startup: decision.run.startup,
});

describe("a pull request labelled fixes-main-red runs what failed in main's run", () => {
  test("main's failed browser shard runs whole, and the rest keeps its fast path", () => {
    expect(FAILED).toContain("app (real browser, Chromium) (shard 4 of 8)");
    const { decision } = pullRequest([FIX_LABEL], () => FAILED);
    // The two browser jobs narrow together (narrowPullRequest), so both run whole.
    expect(whole(decision)).toEqual({
      suite: false,
      app_browser: true,
      app_browser_webkit: true,
      startup: false,
    });
    expect(decision.unproven?.has("app_browser_webkit")).toBe(true);
  });

  test("the same pull request unlabelled runs no browser job, and reads nothing of main", () => {
    const { decision, asked } = pullRequest([], () => FAILED);
    expect(whole(decision).app_browser_webkit).toBe(false);
    expect(asked()).toBe(0);
  });

  test("labelled, once main is green, nothing extra runs", () => {
    const { decision } = pullRequest([FIX_LABEL], () => undefined);
    expect(whole(decision).app_browser_webkit).toBe(false);
  });

  test("a failed job no rule names, or main's runs unreadable: everything runs", () => {
    for (const mainRed of [
      () => ["a job no rule names"],
      () => {
        throw new Error("HTTP 502");
      },
    ]) {
      const { decision } = pullRequest([FIX_LABEL], mainRed);
      expect(whole(decision)).toEqual({
        suite: true,
        app_browser: true,
        app_browser_webkit: true,
        startup: true,
      });
    }
  });

  test("every job the real run failed is named by a rule, verify left out", () => {
    expect(redOutputs("ci", FAILED)).toEqual({
      outputs: ["app_browser_webkit"],
      unanswered: [],
    });
  });
});
