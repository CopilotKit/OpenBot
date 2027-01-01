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
  dependenciesOf,
  entryModules,
  readTsconfig,
  resolver,
  testHarness,
  undeclaredComputedReads,
} from "./ci-affected";
import {
  BUNFIGS,
  CI_RULES,
  CI_TEST_ENTRIES,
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
let harness: Set<string> | undefined;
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
    graph?: ReturnType<typeof buildTestGraph> | "unreadable";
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
    graph: () => {
      if (options.graph === "unreadable") throw new Error("no graph");
      return options.graph ?? realGraph();
    },
    harness: () => (harness ??= testHarness(ROOT, BUNFIGS, CI_TEST_ENTRIES)),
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

  test("#2867, another workflow: everything, as every change to .github/ does", () => {
    const decision = pullRequest([".github/workflows/mobile-update.yml"]);
    expect(whole(decision)).toEqual({
      suite: true,
      app_browser: true,
      app_browser_webkit: true,
      startup: true,
    });
    expect(decision.run.partial).toBe(false);
  });

  test("a shared lib under app/src/lib: the tests in other packages that import it, and nothing unrelated", () => {
    // A Skill's form schema: the app's own test imports it, and so does the API spec's test, in
    // api/, by a relative import out of its package.
    const decision = pullRequest(["app/src/lib/skills/form.ts"]);
    expect(decision.run.suite).toBe(false);
    expect(decision.tests).toContain("api/openapi-components.test.ts");
    expect(decision.tests).toContain("app/tests/skill-form.test.ts");
    // Tests that import nothing it reaches stay out, in its package and in others.
    for (const unrelated of [
      "shared/tests/context-window.test.ts",
      "mobile/tests/turn-origin-line.test.ts",
      "tests/compose.test.ts",
      "tests/release-policy.test.ts",
    ]) {
      expect(decision.tests).not.toContain(unrelated);
    }
    // A small fraction of the suite, not most of it.
    expect(decision.tests.length).toBeLessThan(
      listed("*.test.ts", "*.test.tsx").filter(isBunTest).length / 4,
    );
  });

  test("a module whose doc comment names another file reaches only what imports it", () => {
    // FOUND REPLAYING #3510 and #3522 (11 December 2026): app/src/lib/trusted-types.ts says in a
    // comment that `main.tsx` imports it first. Read as a path, every module the app loads reached
    // 940 of 1,685 test files through it, and a one-file change to the app ran the whole suite.
    //
    // So the check is on that pair. The comment is no edge: trusted-types.ts's dependencies leave
    // main.tsx out, and main.tsx is reached by a small part of the tests that import trusted-types.ts,
    // where the comment read as a path made it reached by every one of them. Until 1 January 2027 it
    // was a ceiling of 400 tests on app/src/lib/routines/events.ts, a module main.tsx loads, standing
    // in for this. On redesign-1.5 every conversation reaches the routines' views in code, through the
    // side panel's openers (dynamic imports, which Bun's, Jest's and Vite's graphs all follow), and
    // events.ts reached 690 tests with no comment in the way: the ceiling measured how the app is
    // built, not this bug.
    const graph = realGraph();
    const commented = "app/src/lib/trusted-types.ts";
    const named = "app/src/main.tsx";
    const text = read(commented) ?? "";
    // The comment that misled it is still there, so this still tests something.
    expect(text).toContain("`main.tsx` imports this");
    const { added, imports } = dependenciesOf(
      commented,
      text,
      resolver(ROOT),
      ROOT,
    );
    expect([...added, ...imports]).not.toContain(named);
    const importers = graph.testsReachingByImports(commented);
    expect(importers.length).toBeGreaterThan(100);
    expect(graph.testsReaching(named).length).toBeLessThan(
      importers.length / 4,
    );
    // And a module the app loads is still reached by every test that imports it.
    const events = "app/src/lib/routines/events.ts";
    expect(graph.testsReaching(events)).toEqual(
      expect.arrayContaining(graph.testsReachingByImports(events)),
    );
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
    // The pins: what the release ships.
    ["release-policy.json"],
    ["backend-images.env"],
    // Any workflow, not only ci.yml.
    [".github/workflows/release.yml"],
    // A module the app's preload imports: it runs before every test file.
    ["app/src/lib/organizations/current.ts"],
  ])("%s, shared infrastructure, beside a change that would narrow", (path) => {
    const decision = pullRequest([path, "docker-compose.yml"]);
    expect(whole(decision)).toEqual({
      suite: true,
      app_browser: true,
      app_browser_webkit: true,
      startup: true,
    });
  });

  test("what main took on without the suite passing on it yet is main's to run, not the pull request's", () => {
    // Presubmit is the pull request's own diff, as Google's TAP runs it: main's push runs everything
    // on each commit, and a red main is reverted (main-red-revert.yml). Before (#3375, 10 December
    // 2026) the fast path added main's untested changes, and one CI-only package.json change on main
    // ran the whole suite on every pull request opened before main's own run of it finished.
    const decision = pullRequest(["docker-compose.yml"], {
      mainSince: ["package.json", "scripts/ci-of-ci.ts"],
    });
    expect(decision.run.suite).toBe(false);
    expect(decision.tests).toContain("tests/compose.test.ts");
    // The same change in the pull request's own diff runs everything.
    expect(whole(pullRequest(["docker-compose.yml", "package.json"]))).toEqual({
      suite: true,
      app_browser: true,
      app_browser_webkit: true,
      startup: true,
    });
  });

  test("a changed real-browser test still runs in a browser when the fast path turns off the jobs that would have run it", () => {
    // FOUND ON #3661 (11 December 2026): a pull request that only added a real-browser test, opened
    // while main's workflow change had not passed yet. The browser jobs ran for main's change, so
    // the new test was left to them; the fast path then turned them off for the pull request's own
    // diff, which reaches no module, and the test ran only outside a browser, skipped.
    const decision = pullRequest(
      [
        // A file of the Chromium list, and one of the Chromium and WebKit list.
        "app/tests/checkbox-contrast.test.tsx",
        "app/tests/a2ui-canvas.test.tsx",
      ],
      { mainSince: [".github/workflows/ci.yml"] },
    );
    expect(decision.run.app_browser).toBe(false);
    expect(decision.run.app_browser_webkit).toBe(false);
    expect(decision.browserTests).toEqual([
      "app/tests/a2ui-canvas.test.tsx",
      "app/tests/checkbox-contrast.test.tsx",
    ]);
    expect(decision.webkitTests).toContain("app/tests/a2ui-canvas.test.tsx");
    expect(decision.run.partial).toBe(true);
  });

  test("a pull request labelled webkit runs the whole cross-browser list where the fast path would narrow it", () => {
    // The label asks for WebKit (scripts/ci-changes.ts, browserEngines): a suspected WebKit bug,
    // checked across the whole list. Found by review of #3931: the fast path still turned the list
    // off for a change that reaches one of its files, so the label ran no more than no label.
    const files = [
      "app/tests/checkbox-contrast.test.tsx",
      "app/tests/a2ui-canvas.test.tsx",
    ];
    const labelled = pullRequest(files, {
      labels: ["webkit"],
      mainSince: [".github/workflows/ci.yml"],
    });
    expect(labelled.run.app_browser_webkit).toBe(true);
    // The Chromium-only list still narrows; the list's own file runs there, in both engines.
    expect(labelled.run.app_browser).toBe(false);
    expect(labelled.browserTests).toEqual([
      "app/tests/checkbox-contrast.test.tsx",
    ]);
    expect(labelled.webkitTests).not.toContain(
      "app/tests/a2ui-canvas.test.tsx",
    );
    // Without the label, the same pull request narrows both.
    const unlabelled = pullRequest(files, {
      mainSince: [".github/workflows/ci.yml"],
    });
    expect(unlabelled.run.app_browser_webkit).toBe(false);
  });

  test("a removed test: the suite's count is held to its floor again", () => {
    const decision = pullRequest(
      ["docker-compose.yml", "tests/compose.test.ts"],
      { deleted: ["tests/compose.test.ts"] },
    );
    expect(decision.run.suite).toBe(true);
  });

  test("a module the app loads that no test reaches: the jobs that load the whole app run whole", () => {
    // Every module of this app is reached by the tests that list app/src today, so the rule is
    // held on this checkout's graph with one module no test reaches.
    // Built, so this file does not name it and so reach it.
    const unreached = ["app/src/components", "new-screen.tsx"].join("/");
    const decision = pullRequest([unreached, "docker-compose.yml"], {
      graph: {
        folderReaders: realGraph().folderReaders,
        testsReaching: (path) =>
          path === unreached ? [] : realGraph().testsReaching(path),
        testsReachingByImports: (path) =>
          path === unreached ? [] : realGraph().testsReachingByImports(path),
        reachesEntry: (path) =>
          path === unreached || realGraph().reachesEntry(path),
      },
    });
    // No suite test imports or names it: the suite runs what the other change reaches.
    expect(decision.run.suite).toBe(false);
    expect(decision.tests).toContain("tests/compose.test.ts");
    expect(decision.run.app_browser).toBe(true);
    expect(decision.run.app_browser_webkit).toBe(true);
    expect(decision.run.startup).toBe(true);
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

describe("a test that lists a folder runs for a change in it", () => {
  // FOUND ON #4732 (1 January 2027): green on its pull request, red on main. It changed a
  // real-browser test, and app/tests/no-fixed-settle-waits.test.ts reads every one of them.
  const MOVED = [
    "api/client-boundary.allow.ts",
    "app/tests/moved-apps-reconnect.test.tsx",
    "desktop/src-tauri/src/connected/fake_openbot_tests.rs",
    "desktop/src-tauri/src/connected/relay.rs",
    "desktop/src-tauri/src/connected/window_e2e_tests.rs",
    "desktop/src-tauri/src/desktop_connected.rs",
    "desktop/src-tauri/src/desktop_move.rs",
    "desktop/src/MoveToCloud.test.tsx",
    "desktop/src/MoveToCloud.tsx",
    "docs/using-openbot.md",
  ];
  const GUARD = "app/tests/no-fixed-settle-waits.test.ts";

  test("#4732's own files pick the guard that turned main red, and still narrow the suite", () => {
    const decision = pullRequest(MOVED);
    expect(decision.run.suite).toBe(false);
    expect(decision.tests).toContain(GUARD);
  });

  test("so does a real-browser test alone, one the guard does not name, and one removed or renamed", () => {
    expect(
      pullRequest(["app/tests/moved-apps-reconnect.test.tsx"]).tests,
    ).toContain(GUARD);
    // Built, so that nothing names it: a file added next year.
    const added = ["app/tests", "added-next-year.fixture.tsx"].join("/");
    const gone = ["app/tests", "gone-next-year.fixture.tsx"].join("/");
    expect(pullRequest([added]).tests).toContain(GUARD);
    expect(pullRequest([gone], { deleted: [gone] }).tests).toContain(GUARD);
    expect(pullRequest([gone, added], { deleted: [gone] }).tests).toContain(
      GUARD,
    );
  });

  // Tests written next year, in a tree of their own: each lists notes/, in one of the ways to.
  const PLANTED: Record<string, string> = {
    "guards/by-readdir.test.ts": "for (const n of readdirSync(at)) check(n);",
    "guards/by-variable.test.ts":
      "const entries = await readdir(folder, { recursive: true });",
    "guards/by-glob.test.ts":
      "for (const f of new Glob(pattern).scanSync(at));",
    "guards/by-git.test.ts": 'Bun.spawnSync(["git", "ls-files", "-z"]);',
    "guards/by-helper.test.ts": 'import { all } from "./support/walk";\nall();',
    "guards/support/walk.ts": 'export { all } from "./list";',
    "guards/support/list.ts": "export const all = () => readdirSync(where());",
    "guards/declared.test.ts":
      "// ci-reads: notes/** (each note)\nreaddirSync(where());",
    "guards/declared-in-a-block.test.ts":
      "/**\n * ci-reads: notes/** other/**\n */\nreaddirSync(where());",
    "guards/its-own-output.test.ts":
      "// ci-reads: none (what it wrote)\nreaddirSync(out);",
    "guards/lists-nothing.test.ts": "check(1);",
    // The code under test lists a folder as it runs; that is not the test reading the repository.
    "app/src/files.ts": "export const files = () => readdirSync(where());",
    "guards/of-the-app.test.ts": 'import { files } from "../app/src/files";',
    "notes/one.md": "One.\n",
  };
  const ANY = ["by-git", "by-glob", "by-helper", "by-readdir", "by-variable"];
  const DECLARED = ["declared", "declared-in-a-block"];

  test("one written next year is picked, unless it says what it reads and that did not change", () => {
    const directory = mkdtempSync(join(tmpdir(), "openbot-ci-folders-"));
    try {
      for (const [path, text] of Object.entries(PLANTED)) {
        mkdirSync(dirname(join(directory, path)), { recursive: true });
        writeFileSync(join(directory, path), text);
      }
      const planted = buildTestGraph(
        directory,
        Object.keys(PLANTED).filter((path) => path.endsWith(".test.ts")),
        (path) => PLANTED[path],
        [],
      );
      const picked = (files: string[], deleted: string[] = []) =>
        pullRequest(files, { deleted, graph: planted })
          .tests.filter((file) => file.startsWith("guards/"))
          .map((file) => file.slice("guards/".length, -".test.ts".length))
          .sort();
      const all = [...ANY, ...DECLARED].sort();
      // Code, a doc and data; there already, added and removed.
      for (const path of ["notes/one.md", "notes/new.ts", "notes/new.json"]) {
        expect({ path, picked: picked([path]) }).toEqual({ path, picked: all });
        expect({ path, picked: picked([path], [path]) }).toEqual({
          path,
          picked: all,
        });
      }
      // Renamed out of the folder.
      expect(picked(["notes/one.md", "x/one.md"], ["notes/one.md"])).toEqual(
        all,
      );
      // Elsewhere: those that declare nothing may read it, those that declare notes/ do not.
      expect(picked(["x/one.ts"])).toEqual(ANY);
      // CHANGELOG.md still runs nothing.
      expect(picked(["CHANGELOG.md"])).toEqual([]);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test("where the graph cannot be read, a pull request of tests or docs runs the suite whole", () => {
    for (const path of [
      "docs/using-openbot.md",
      "app/tests/moved-apps-reconnect.test.tsx",
    ])
      expect(pullRequest([path], { graph: "unreadable" }).run.suite).toBe(true);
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
