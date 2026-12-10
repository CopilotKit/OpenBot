/**
 * The pull request's fast path (scripts/ci-changes.ts, narrowPullRequest): a pull request runs the
 * suite, the real-browser jobs and `startup` only for the test files its changes reach by the module
 * graph (scripts/ci-affected.ts), in `tests (changed files)`; shared infrastructure, a removed test,
 * a module only the app's own build reaches, too many reached files, a job with nothing to compare
 * with, `full-ci`, a merge group and every other event run each job whole.
 *
 * Decided against this checkout's real module graph and real pull requests' files, as GitHub listed
 * them, so a change to the graph, the rules or the tree that would narrow a pull request wrongly
 * fails here. The last test runs the real entry point in a repository of its own.
 */
import { describe, expect, test } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { buildTestGraph, entryModules } from "./ci-affected";
import {
  CI_RULES,
  type Deps,
  decide,
  decideMergeGroup,
  isBunTest,
  type PullRequest,
  SUITE_RULE,
} from "./ci-changes";

const ROOT = join(import.meta.dir, "..");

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

/** The suite's tests that name any of these paths, as ci-changes.ts finds them. */
const mentions = (paths: string[]) =>
  paths.length === 0
    ? []
    : Bun.spawnSync(
        [
          "git",
          "grep",
          "-l",
          "-z",
          "-F",
          ...paths.flatMap((path) => ["-e", path]),
          "--",
          "*.test.ts",
          "*.test.tsx",
        ],
        { cwd: ROOT },
      )
        .stdout.toString()
        .split("\0")
        .filter((file) => file && isBunTest(file));

let graph: ReturnType<typeof buildTestGraph> | undefined;
/** This checkout's graph, as `changes` builds it, once for every test here. */
const realGraph = () => {
  graph ??= buildTestGraph(
    ROOT,
    listed("*.test.ts", "*.test.tsx").filter(isBunTest),
    read,
    entryModules(
      ROOT,
      listed("*.html").filter((page) => !page.includes("workbench/")),
      read,
    ),
  );
  return graph;
};

const ALL_CHECKS = [...CI_RULES, SUITE_RULE].flatMap((rule) => rule.checks);

/**
 * A pull request at `c1` on main's `m0`, where every job passed, changing `files`. `passed: false`
 * is a pull request with no passing commit in reach.
 */
function pullRequest(
  files: string[],
  options: { deleted?: string[]; passed?: boolean; labels?: string[] } = {},
) {
  const deps: Deps = {
    ancestors: () => ["c1", "m0"],
    passed: (sha) =>
      new Set(sha === "m0" && options.passed !== false ? ALL_CHECKS : []),
    diff: () =>
      files.map((path) => ({
        path,
        deleted: options.deleted?.includes(path) ?? false,
      })),
    mentions,
    read,
    releaseViolations: () => [],
    graph: realGraph,
  };
  const pr: PullRequest = {
    labels: options.labels ?? [],
    headRef: "fix/a-thing",
    headRepository: "CopilotKit/OpenBot",
    repository: "CopilotKit/OpenBot",
    head: "c1",
    base: "m0",
  };
  return decide("ci", pr, deps);
}

const NARROWED = ["suite", "app_browser", "app_browser_webkit", "startup"];
const whole = (decision: ReturnType<typeof decide>) =>
  Object.fromEntries(NARROWED.map((output) => [output, decision.run[output]]));

describe("a pull request's fast path, on real pull requests' files", () => {
  test("#3279, a harness's Python lock and the model lock: their tests alone, no browser, no startup", () => {
    const decision = pullRequest([
      "agent-crewai/requirements.in",
      "agent-crewai/requirements.txt",
      "shared/model-lock.json",
    ]);
    expect(whole(decision)).toEqual({
      suite: false,
      app_browser: false,
      app_browser_webkit: false,
      startup: false,
    });
    expect(decision.run.partial).toBe(true);
    // The test that reads every harness's lock by its name, and the model lock's own.
    expect(decision.tests).toContain("scripts/python-locks.test.ts");
    expect(decision.tests).toContain("shared/model-lock.test.ts");
    expect(decision.browserTests).toEqual([]);
    // Jobs the fast path does not narrow keep their own rules.
    expect(decision.run.python_harness).toBe(true);
    expect(decision.run.static).toBe(true);
  });

  test("#3127, docker-compose.yml: the compose tests alone", () => {
    const decision = pullRequest([
      "docker-compose.yml",
      "tests/compose.test.ts",
    ]);
    expect(whole(decision)).toEqual({
      suite: false,
      app_browser: false,
      app_browser_webkit: false,
      startup: false,
    });
    expect(decision.tests).toContain("tests/compose.test.ts");
  });

  test("#2867, another workflow: the tests that read every workflow", () => {
    const decision = pullRequest([".github/workflows/mobile-update.yml"]);
    expect(decision.run.suite).toBe(false);
    for (const test of [
      "scripts/action-pins.test.ts",
      "scripts/workflow-concurrency.test.ts",
    ]) {
      expect(decision.tests).toContain(test);
    }
  });

  test("the phone app, as #3235 changed it: its own tests, and its screens no test here reads add none", () => {
    // #3235's screen, and a module of the phone app's that is still in the tree with its test.
    const decision = pullRequest([
      "mobile/app/conversation.tsx",
      "mobile/src/turn-origin-line.ts",
    ]);
    expect(whole(decision)).toEqual({
      suite: false,
      app_browser: false,
      app_browser_webkit: false,
      startup: false,
    });
    expect(decision.tests).toContain("mobile/tests/turn-origin-line.test.ts");
  });

  test("a browser test's fixture: that test alone, in the engines its list runs it in", () => {
    // checkbox-contrast is in the Chromium list, a2ui-canvas in the Chromium and WebKit one.
    const decision = pullRequest([
      "app/tests/checkbox-contrast.fixture.tsx",
      "app/tests/a2ui-canvas.fixture.tsx",
    ]);
    expect(whole(decision)).toEqual({
      suite: false,
      app_browser: false,
      app_browser_webkit: false,
      startup: false,
    });
    expect(decision.browserTests).toEqual([
      "app/tests/a2ui-canvas.test.tsx",
      "app/tests/checkbox-contrast.test.tsx",
    ]);
    // The WebKit list's file runs in WebKit too, as its job runs it.
    expect(decision.webkitTests).toContain("app/tests/a2ui-canvas.test.tsx");
    // No suite test reaches either fixture; this file names them, so it runs as well.
    expect(decision.tests).toEqual(["scripts/ci-fast-path.test.ts"]);
  });

  test("#3343, the app's components: every job whole, the app reaches most of the suite", () => {
    const decision = pullRequest([
      "app/src/components/channels/channel-chat.tsx",
      "app/src/components/channels/tool-activity.tsx",
      "app/src/lib/copilot/live-window.ts",
      "app/tests/live-window.test.ts",
    ]);
    expect(whole(decision)).toEqual({
      suite: true,
      app_browser: true,
      app_browser_webkit: true,
      startup: true,
    });
  });
});

describe("what runs each job whole", () => {
  test.each([
    [".github/workflows/ci.yml"],
    ["package.json"],
    ["bun.lock"],
    ["app/package.json"],
    ["app/tsconfig.json"],
    ["app/vite.config.ts"],
    ["app/src/styles.css"],
    ["app/index.html"],
    ["bunfig.toml"],
    ["tests/support/network-guard.ts"],
    ["scripts/ci-affected.ts"],
  ])("%s, shared infrastructure, beside a change that would narrow", (path) => {
    const decision = pullRequest([path, "docker-compose.yml"]);
    expect(whole(decision)).toEqual({
      suite: true,
      app_browser: true,
      app_browser_webkit: true,
      startup: true,
    });
  });

  test("a removed test: the suite's count is held to its floor again", () => {
    const decision = pullRequest(
      ["docker-compose.yml", "tests/compose.test.ts"],
      { deleted: ["tests/compose.test.ts"] },
    );
    expect(decision.run.suite).toBe(true);
  });

  test("a module the app loads that no test reaches: each job whole", () => {
    const unreached = listed(
      "app/src/*.ts",
      "app/src/*.tsx",
      "app/src/**/*.tsx",
    )
      .filter(
        (path) => !path.endsWith(".test.tsx") && !path.endsWith(".test.ts"),
      )
      .find(
        (path) =>
          realGraph().testsReaching(path).length === 0 &&
          realGraph().reachesEntry(path) &&
          mentions([path]).length === 0,
      );
    expect(unreached).toBeDefined();
    const decision = pullRequest([unreached as string, "docker-compose.yml"]);
    expect(decision.run.suite).toBe(true);
    expect(decision.run.app_browser).toBe(true);
  });

  test("a module half the suite imports: over the standard runner's budget, each job whole", () => {
    const decision = pullRequest(["app/src/lib/marks.ts"]);
    expect(decision.run.suite).toBe(true);
    expect(decision.run.app_browser).toBe(true);
    expect(decision.run.app_browser_webkit).toBe(true);
  });

  test("no passing commit to compare with: each job whole", () => {
    const decision = pullRequest(["docker-compose.yml"], { passed: false });
    expect(whole(decision)).toEqual({
      suite: true,
      app_browser: true,
      app_browser_webkit: true,
      startup: true,
    });
  });

  test("labelled full-ci: everything", () => {
    const decision = pullRequest(["docker-compose.yml"], {
      labels: ["full-ci"],
    });
    expect(Object.values(decision.run).filter((run) => !run)).toEqual([false]);
    expect(decision.run.partial).toBe(false);
  });

  test("a merge group is never narrowed, nor the release's call", () => {
    const files = ["app/tests/checkbox-contrast.fixture.tsx"];
    const group = decideMergeGroup(
      "ci",
      files,
      {
        ancestors: () => ["g1", "m0"],
        passed: (sha) => new Set(sha === "m0" ? ALL_CHECKS : []),
        diff: () => files.map((path) => ({ path, deleted: false })),
        mentions,
        read,
        releaseViolations: () => [],
        graph: realGraph,
      },
      { head: "g1", base: "m0", pr: { labels: [] } },
    );
    expect(group.run.app_browser).toBe(true);
    expect(group.run.suite).toBe(true);
    // The release's workflow_call, a schedule and a push are no pull request.
    const call = decide("ci", undefined, {
      ancestors: () => [],
      passed: () => new Set(),
      diff: () => [],
      mentions,
      read,
      releaseViolations: () => [],
      graph: realGraph,
    });
    expect(Object.entries(call.run).filter(([, run]) => !run)).toEqual([
      ["partial", false],
    ]);
  });
});

describe("the fast path in Actions", () => {
  test("the real entry point narrows the suite to the test that imports the changed module", () => {
    const directory = mkdtempSync(join(tmpdir(), "openbot-ci-fast-path-"));
    try {
      const git = (...args: string[]) => {
        const result = Bun.spawnSync(
          [
            "git",
            "-c",
            "commit.gpgsign=false",
            "-c",
            "user.name=CI",
            "-c",
            "user.email=ci@example.test",
            ...args,
          ],
          { cwd: directory },
        );
        if (result.exitCode !== 0) throw new Error(result.stderr.toString());
        return result.stdout.toString().trim();
      };
      const write = (files: Record<string, string>) => {
        for (const [path, text] of Object.entries(files)) {
          mkdirSync(dirname(join(directory, path)), { recursive: true });
          writeFileSync(join(directory, path), text);
        }
        git("add", "--all");
        git("commit", "--quiet", "-m", "next");
        return git("rev-parse", "HEAD");
      };
      git("init", "--quiet");
      const base = write({
        "lib/sum.ts": "export const sum = (a: number, b: number) => a + b;\n",
        "lib/sum.test.ts": 'import { sum } from "./sum";\n',
        "lib/other.test.ts": "export {};\n",
      });
      const head = write({
        "lib/sum.ts": "export const sum = (a: number, b: number) => b + a;\n",
      });
      const repository = "CopilotKit/OpenBot";
      // main's merge-queue run of the base passed every check.
      const responses: Record<string, unknown> = {
        [`repos/${repository}/actions/runs?head_sha=${base}&per_page=100`]: {
          workflow_runs: [
            {
              id: 1,
              event: "merge_group",
              path: ".github/workflows/ci.yml",
              head_branch: `gh-readonly-queue/main/pr-1-${base}`,
              head_repository: { full_name: repository },
            },
          ],
        },
        [`repos/${repository}/actions/runs/1/jobs?filter=all&per_page=100`]: {
          jobs: [
            ...ALL_CHECKS.map((name) => ({ name, conclusion: "success" })),
            { name: "tests (changed files)", conclusion: "skipped" },
          ],
        },
      };
      const fixture = join(directory, "fixture.json");
      writeFileSync(fixture, JSON.stringify(responses));
      const gh = join(directory, "gh");
      writeFileSync(
        gh,
        `#!${process.execPath}
const responses = JSON.parse(require("node:fs").readFileSync(process.env.CI_FIXTURE, "utf8"));
const endpoint = process.argv.slice(2).find((arg) => arg.startsWith("repos/"));
if (!(endpoint in responses)) process.exit(1);
const response = responses[endpoint];
console.log(JSON.stringify(process.argv.includes("--slurp") ? [response] : response));
`,
      );
      chmodSync(gh, 0o755);
      const event = join(directory, "event.json");
      writeFileSync(
        event,
        JSON.stringify({
          pull_request: {
            labels: [],
            head: { ref: "fix", sha: head, repo: { full_name: repository } },
            base: { sha: base },
          },
        }),
      );
      const output = join(directory, "outputs");
      const result = Bun.spawnSync(
        [process.execPath, join(ROOT, "scripts/ci-changes.ts"), "ci"],
        {
          cwd: directory,
          env: {
            ...process.env,
            PATH: `${directory}:${process.env.PATH}`,
            CI_FIXTURE: fixture,
            GITHUB_EVENT_NAME: "pull_request",
            GITHUB_EVENT_PATH: event,
            GITHUB_REPOSITORY: repository,
            GITHUB_SHA: head,
            GITHUB_REF: "refs/pull/7/merge",
            GITHUB_RUN_ID: "2",
            WORKFLOW_NAME: "CI",
            GITHUB_OUTPUT: output,
            GITHUB_STEP_SUMMARY: "",
          },
        },
      );
      expect(result.exitCode).toBe(0);
      const outputs = Object.fromEntries(
        [
          ...readFileSync(output, "utf8").matchAll(
            /^(\w+)<<([^\n]+)\n([^\n]*)\n\2$/gm,
          ),
        ].map((match) => [match[1], match[3]]),
      );
      expect(outputs.suite).toBe("false");
      expect(outputs.startup).toBe("false");
      expect(outputs.partial).toBe("true");
      expect(JSON.parse(outputs.tests ?? "[]")).toEqual(["lib/sum.test.ts"]);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
