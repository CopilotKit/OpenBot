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
import { beforeAll, describe, expect, test, setDefaultTimeout } from "bun:test";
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
import {
  buildTestGraph,
  entryModules,
  readTsconfig,
  undeclaredComputedReads,
} from "./ci-affected";
import {
  CI_RULES,
  type Deps,
  decide,
  isBunTest,
  type PullRequest,
  SUITE_RULE,
} from "./ci-changes";

// It starts real processes (scripts/test-timeouts.ts): 5x its slowest test (925 ms on a laptop), at least 15 s, not bun's default 5 s.
setDefaultTimeout(15_000);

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

// The graph of the whole checkout, built once before any test rather than inside the first: in
// #3279's test it pushed that test to 5,003 ms on a busy runner, past bun's default of 5 seconds.
beforeAll(() => {
  realGraph();
}, 60_000);

const ALL_CHECKS = [...CI_RULES, SUITE_RULE].flatMap((rule) => rule.checks);

/**
 * A pull request at `c1` on main's `m0`, where every job passed, changing `files`. `passed: false`
 * is a pull request with no passing commit in reach.
 */
function pullRequest(
  files: string[],
  options: {
    deleted?: string[];
    passed?: boolean;
    labels?: string[];
    graph?: ReturnType<typeof buildTestGraph>;
    /**
     * What main took on between `m0`, where every job last passed, and `b1`, the pull request's
     * base, without those jobs passing on it. Unset, the pull request branches from `m0` itself.
     */
    mainSince?: string[];
  } = {},
) {
  const deps: Deps = {
    ancestors: () => ["c1", "b1", "m0"],
    passed: (sha) =>
      new Set(sha === "m0" && options.passed !== false ? ALL_CHECKS : []),
    diff: (from) =>
      [...files, ...(from === "m0" ? (options.mainSince ?? []) : [])].map(
        (path) => ({
          path,
          deleted: options.deleted?.includes(path) ?? false,
        }),
      ),
    mentions,
    read,
    releaseViolations: () => [],
    graph: () => options.graph ?? realGraph(),
  };
  const pr: PullRequest = {
    labels: options.labels ?? [],
    headRef: "fix/a-thing",
    headRepository: "CopilotKit/OpenBot",
    repository: "CopilotKit/OpenBot",
    head: "c1",
    base: "b1",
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
    // The suite's own tests that name them or list their directory run too, outside a browser.
    expect(decision.tests).toContain("scripts/ci-fast-path.test.ts");
    expect(decision.tests).not.toContain("app/tests/a2ui-canvas.test.tsx");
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

  test("shared infrastructure main took on since the job last passed, though the pull request's own diff is small", () => {
    // FOUND ON CI (#3375's first real run, 10 December 2026): a pull request changing one workflow
    // ran 50 files while main carried a package.json change no suite had passed on yet, merged as a
    // CI-only change. The fast path read only the pull request's own diff.
    const decision = pullRequest([".github/workflows/mobile-update.yml"], {
      mainSince: ["package.json", "scripts/ci-of-ci.ts"],
    });
    expect(whole(decision)).toEqual({
      suite: true,
      app_browser: true,
      app_browser_webkit: true,
      startup: true,
    });
    // Without it, the same pull request narrows.
    expect(pullRequest([".github/workflows/mobile-update.yml"]).run.suite).toBe(
      false,
    );
  });

  test("a removed test: the suite's count is held to its floor again", () => {
    const decision = pullRequest(
      ["docker-compose.yml", "tests/compose.test.ts"],
      { deleted: ["tests/compose.test.ts"] },
    );
    expect(decision.run.suite).toBe(true);
  });

  test("a module the app loads that no test reaches: each job whole", () => {
    // Every module of this app is reached by the tests that list app/src today, so the rule is
    // held on this checkout's graph with one module no test reaches.
    // Built, so this file does not name it and so reach it.
    const unreached = ["app/src/components", "new-screen.tsx"].join("/");
    const decision = pullRequest([unreached, "docker-compose.yml"], {
      graph: {
        testsReaching: (path) =>
          path === unreached ? [] : realGraph().testsReaching(path),
        testsReachingByImports: (path) =>
          path === unreached ? [] : realGraph().testsReachingByImports(path),
        reachesEntry: (path) =>
          path === unreached || realGraph().reachesEntry(path),
      },
    });
    expect(decision.run.suite).toBe(true);
    expect(decision.run.app_browser).toBe(true);
  });

  test("a module half the suite imports: over the standard runner's budget, each job whole", () => {
    const decision = pullRequest(["app/src/lib/marks.ts"]);
    expect(decision.run.suite).toBe(true);
    expect(decision.run.app_browser).toBe(true);
    expect(decision.run.app_browser_webkit).toBe(true);
  });

  test("every tsconfig is read as TypeScript reads it, comments and all, so its aliases resolve", () => {
    const configs = listed("tsconfig*.json", "**/tsconfig*.json");
    expect(configs).toContain("app/tsconfig.json");
    for (const config of configs) {
      expect({
        config,
        read: readTsconfig(join(ROOT, config)) !== undefined,
      }).toEqual({
        config,
        read: true,
      });
    }
    const app = readTsconfig(join(ROOT, "app/tsconfig.json")) as {
      compilerOptions?: { paths?: Record<string, string[]> };
    };
    expect(app.compilerOptions?.paths?.["@/*"]).toEqual(["./src/*"]);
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

  test("main's push and the release's call are never narrowed", () => {
    // The release's workflow_call, a schedule and a push to main are no pull request.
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

describe("what a test reads, declared where no static reading can tell", () => {
  test("every suite test that reads, lists or spawns a path built at run time says what it reads", () => {
    // Add `// ci-reads: <glob>, <glob>` (from the repository root), or `// ci-reads: none` with why,
    // to a test this names: the fast path cannot otherwise tell which changes reach it.
    const undeclared = listed("*.test.ts", "*.test.tsx")
      .filter(isBunTest)
      .flatMap((test) => {
        const reads = undeclaredComputedReads(read(test) ?? "");
        return reads.length > 0 ? [{ test, reads }] : [];
      });
    expect(undeclared).toEqual([]);
  });

  test("a declared read, a joined path, a directory listing and a workspace package all reach the test", () => {
    const graph = realGraph();
    // shared/marks.test.ts declares shared/marks/*.svg.
    expect(graph.testsReaching("shared/marks/mastra.svg")).toContain(
      "shared/marks.test.ts",
    );
    // checkbox-contrast bundles its fixture by name, which Bun's import graph cannot see.
    expect(
      graph.testsReaching("app/tests/checkbox-contrast.fixture.tsx"),
    ).toContain("app/tests/checkbox-contrast.test.tsx");
    expect(
      graph.testsReachingByImports("app/tests/checkbox-contrast.fixture.tsx"),
    ).not.toContain("app/tests/checkbox-contrast.test.tsx");
    // Every workflow, for the test that lists .github/workflows.
    expect(
      graph.testsReaching(".github/workflows/mobile-update.yml"),
    ).toContain("scripts/action-pins.test.ts");
  });

  test("the guard finds a computed read and accepts a declared one", () => {
    // Built, so the guard does not find it in this file.
    const computed = `const text = ${"readFile"}Sync(\`\${dir}/\${name}.json\`, "utf8");\n`;
    expect(undeclaredComputedReads(computed)).toHaveLength(1);
    expect(
      undeclaredComputedReads(`// ci-reads: data/*.json\n${computed}`),
    ).toEqual([]);
    // Beside the test, by its own directory, is a static path the graph reads itself.
    expect(
      undeclaredComputedReads(
        `Bun.file(\`\${import.meta.dir}/marks/mastra.svg\`);\n`,
      ),
    ).toEqual([]);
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
        "package.json": '{"name":"probe","scripts":{"test":"bun test"}}\n',
        "lib/sum.ts": "export const sum = (a: number, b: number) => a + b;\n",
        "lib/sum.test.ts": [
          'import { expect, test } from "bun:test";',
          'import { sum } from "./sum";',
          'test("sums", () => expect(sum(1, 2)).toBe(3));',
          "",
        ].join("\n"),
        // Reads its data by path: Bun's graph cannot see it, the additions can.
        "lib/data.json": '{"answer":42}\n',
        "lib/named.test.ts": [
          'import { expect, test } from "bun:test";',
          'import { readFileSync } from "node:fs";',
          'import { join } from "node:path";',
          'test("reads its data", () => {',
          '  const data = JSON.parse(readFileSync(join(import.meta.dir, "data.json"), "utf8"));',
          "  expect(data.answer).toBe(43);",
          "});",
          "",
        ].join("\n"),
        "lib/other.test.ts": [
          'import { test } from "bun:test";',
          'test("reaches nothing that changed", () => { throw new Error("ran other.test.ts"); });',
          "",
        ].join("\n"),
      });
      const head = write({
        "lib/sum.ts": "export const sum = (a: number, b: number) => b + a;\n",
        "lib/data.json": '{"answer":43}\n',
      });
      const repository = "CopilotKit/OpenBot";
      // main's push run of the base passed every check.
      const responses: Record<string, unknown> = {
        [`repos/${repository}/actions/runs?head_sha=${base}&per_page=100`]: {
          workflow_runs: [
            {
              id: 1,
              event: "push",
              path: ".github/workflows/ci.yml",
              head_branch: "main",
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
      expect(outputs.changed_base).toBe(base);
      expect(JSON.parse(outputs.tests ?? "[]")).toEqual([
        "lib/named.test.ts",
        "lib/sum.test.ts",
      ]);

      // `tests (changed files)`: Bun's own `bun test --changed=<base>` runs the test that imports
      // the change, then the one only the additions reach runs by name; the third never runs.
      const ran = Bun.spawnSync(
        [process.execPath, join(ROOT, "scripts/ci-run-tests.ts")],
        {
          cwd: directory,
          env: {
            ...process.env,
            TESTS: outputs.tests,
            BROWSER_TESTS: "[]",
            WEBKIT_TESTS: "[]",
            DESKTOP_BROWSER_TESTS: "[]",
            CHANGED_BASE: outputs.changed_base,
          },
        },
      );
      const log = `${ran.stdout.toString()}\n${ran.stderr.toString()}`;
      expect(ran.exitCode).toBe(0);
      expect(log).toContain(
        `bun test --changed=${base} ran 1 files; 1 more are named: lib/named.test.ts.`,
      );
      expect(log).not.toContain("ran other.test.ts");

      // A change Bun's graph reaches no test from: its `--changed` runs nothing, which is no
      // failure, and the named test still runs.
      const next = write({ "lib/data.json": '{ "answer": 43 }\n' });
      expect(next).not.toBe(head);
      const dataOnly = Bun.spawnSync(
        [process.execPath, join(ROOT, "scripts/ci-run-tests.ts")],
        {
          cwd: directory,
          env: {
            ...process.env,
            TESTS: JSON.stringify(["lib/named.test.ts"]),
            BROWSER_TESTS: "[]",
            WEBKIT_TESTS: "[]",
            DESKTOP_BROWSER_TESTS: "[]",
            CHANGED_BASE: head,
          },
        },
      );
      const dataLog = `${dataOnly.stdout.toString()}\n${dataOnly.stderr.toString()}`;
      expect({ exit: dataOnly.exitCode, log: dataLog }).toMatchObject({
        exit: 0,
      });
      expect(dataLog).toContain(
        `bun test --changed=${head} ran 0 files; 1 more are named: lib/named.test.ts.`,
      );
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
