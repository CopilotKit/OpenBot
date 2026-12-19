import { describe, expect, test, setDefaultTimeout } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import { data, Evaluator, Lexer, Parser } from "@actions/expressions";
import { browserParallel } from "./ci-run-tests";

// It starts real processes (scripts/test-timeouts.ts): 5x its slowest test (170 ms on a laptop), at least 15 s, not bun's default 5 s.
setDefaultTimeout(15_000);

const ROOT = join(import.meta.dir, "..");
const SETUP_TEST = "desktop/src/setupLayout.browser.test.ts";

test("the partial job builds the shipped app only for the print-page browser test, before testing", () => {
  const workflow = Bun.YAML.parse(
    readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8"),
  ) as {
    jobs: Record<string, { steps: { run?: string; if?: string }[] }>;
  };
  const steps = workflow.jobs["changed-tests"].steps;
  const build = steps.findIndex(
    (step) => step.run === "bun run --cwd app build",
  );
  const install = steps.findIndex(
    (step) => step.run === "bun install --frozen-lockfile",
  );
  const tests = steps.findIndex(
    (step) => step.run === "bun scripts/ci-run-tests.ts",
  );
  expect(build).toBeGreaterThan(install);
  expect(build).toBeLessThan(tests);
  const condition = steps[build]?.if;
  expect(condition).toBeDefined();
  const tree = new Parser(
    new Lexer(condition ?? "").lex().tokens,
    ["needs"],
    [],
  ).parse();
  const print = "app/tests/artifact-print-browser.test.ts";
  for (const [files, expected] of [
    [[], false],
    [["app/tests/composer-dictation-language.test.tsx"], false],
    [[print], true],
    [["app/tests/composer-dictation-language.test.tsx", print], true],
    [[`${print}.other.test.ts`], false],
    [[SETUP_TEST], false],
  ] as const) {
    const context = JSON.parse(
      JSON.stringify({
        needs: {
          changes: { outputs: { browser_tests: JSON.stringify(files) } },
        },
      }),
      data.reviver,
    ) as data.Dictionary;
    expect(new Evaluator(tree, context).evaluate()).toEqual(
      new data.BooleanData(expected),
    );
  }
});

function runDesktopTests(files: string[], failWebKit = false, image = "") {
  const directory = mkdtempSync(join(tmpdir(), "openbot-ci-run-tests-"));
  try {
    mkdirSync(join(directory, "desktop/src"), { recursive: true });
    for (const file of files) writeFileSync(join(directory, file), "");
    const log = join(directory, "calls.jsonl");
    // Docker as the job's runner has it: records what it was asked to run, and says what bun would.
    const docker = join(directory, "docker");
    writeFileSync(
      docker,
      `#!${process.execPath}
import { appendFileSync } from "node:fs";
appendFileSync(process.env.TEST_CALLS, JSON.stringify({ docker: process.argv.slice(2) }) + "\\n");
console.error("Ran 1 test across 1 file.");
`,
    );
    chmodSync(docker, 0o755);
    const bun = join(directory, "bun");
    writeFileSync(
      bun,
      `#!${process.execPath}
import { appendFileSync } from "node:fs";
appendFileSync(process.env.TEST_CALLS, JSON.stringify({
  args: process.argv.slice(2), cwd: process.cwd(),
  browser: process.env.OPENBOT_APP_BROWSER,
  engine: process.env.OPENBOT_APP_ENGINE ?? "chromium",
}) + "\\n");
console.error("Ran 1 test across 1 file.");
if (process.env.FAIL_WEBKIT === "1" && process.env.OPENBOT_APP_ENGINE === "webkit") process.exit(1);
`,
    );
    chmodSync(bun, 0o755);
    const result = Bun.spawnSync(
      [process.execPath, join(ROOT, "scripts/ci-run-tests.ts")],
      {
        cwd: directory,
        env: {
          ...process.env,
          PATH: `${directory}:${process.env.PATH}`,
          TEST_CALLS: log,
          FAIL_WEBKIT: failWebKit ? "1" : "0",
          TESTS: "[]",
          BROWSER_TESTS: "[]",
          WEBKIT_TESTS: "[]",
          DESKTOP_BROWSER_TESTS: JSON.stringify(files),
          // Not a narrowed suite, whatever the job running this test was given.
          CHANGED_BASE: "",
          OPENBOT_APP_ENGINE: "",
          PLAYWRIGHT_IMAGE: image,
        },
      },
    );
    const calls = readFileSync(log, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line)) as {
      args: string[];
      cwd: string;
      browser: string;
      engine: string;
      docker?: string[];
    }[];
    return {
      status: result.exitCode,
      calls,
      root: realpathSync(directory),
      cwd: realpathSync(join(directory, "desktop")),
    };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test("changed browser files run side by side as a shard runs them, and gently on a fork's 4 cores", () => {
  // Depot's 16 cores: eight files at once, four of a file's tests at a time, as ci.yml's lists.
  expect(browserParallel(16)).toEqual(["--parallel=8", "--max-concurrency=4"]);
  // GitHub's standard runner, a fork's: two files, one test at a time each.
  expect(browserParallel(4)).toEqual(["--parallel=2", "--max-concurrency=1"]);
  expect(browserParallel(1)[0]).toBe("--parallel=1");
});

describe("changed desktop browser tests", () => {
  test("setup-window test-only edits retain the full job's WebKit scenario", () => {
    const result = runDesktopTests([
      SETUP_TEST,
      "desktop/src/other.browser.test.ts",
    ]);
    expect(result.status).toBe(0);
    // Each run retries a failed test once (scripts/flaky-tests.ts).
    expect(result.calls).toEqual([
      {
        // A browser test's default time (scripts/browser-test-timeout.ts), not the unit tests' 5 s.
        args: [
          "test",
          "--timeout=15000",
          // Side by side, as the desktop setup window's job runs them.
          ...browserParallel(availableParallelism()),
          "--retry=1",
          "./src/setupLayout.browser.test.ts",
          "./src/other.browser.test.ts",
        ],
        cwd: result.cwd,
        browser: "1",
        engine: "",
      },
      {
        args: [
          "test",
          "--timeout=15000",
          "-t",
          "the key field and the tab row",
          "--retry=1",
          "./src/setupLayout.browser.test.ts",
        ],
        cwd: result.cwd,
        browser: "1",
        engine: "webkit",
      },
    ]);
  });

  test("a failed WebKit setup-window scenario fails the changed-tests job", () => {
    expect(runDesktopTests([SETUP_TEST], true).status).toBe(1);
  });

  test("other desktop browser tests do not add a WebKit run", () => {
    const result = runDesktopTests(["desktop/src/other.browser.test.ts"]);
    expect(result.status).toBe(0);
    expect(result.calls).toHaveLength(1);
  });

  test("with Playwright's image named, browser tests run in it, from desktop/, with their engine", () => {
    // The job installs no browser: the image has them and their system packages.
    const image =
      "mcr.microsoft.com/playwright:v1.66.0-noble@sha256:0000000000000000000000000000000000000000000000000000000000000000";
    const result = runDesktopTests([SETUP_TEST], false, image);
    expect(result.status).toBe(0);
    const runs = result.calls.map((call) => call.docker);
    expect(runs).toHaveLength(2);
    for (const [index, engine] of [
      [0, ""],
      [1, "webkit"],
    ] as const) {
      const args = runs[index] ?? [];
      expect(args.slice(0, 3)).toEqual(["run", "--rm", "--ipc=host"]);
      expect(args).toContain(`${result.root}:${result.root}`);
      expect(args[args.indexOf("--workdir") + 1]).toBe(result.cwd);
      expect(args).toContain("OPENBOT_APP_BROWSER=1");
      if (engine) expect(args).toContain(`OPENBOT_APP_ENGINE=${engine}`);
      expect(args).toContain(image);
      expect(
        args.slice(args.indexOf(image) + 1, args.indexOf(image) + 3),
      ).toEqual(["bun", "test"]);
    }
  });

  test("the changed-tests job installs no browser and names Playwright's image", () => {
    const workflow = Bun.YAML.parse(
      readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8"),
    ) as {
      jobs: Record<
        string,
        {
          steps: {
            name?: string;
            run?: string;
            env?: Record<string, string>;
          }[];
        }
      >;
    };
    const steps = workflow.jobs["changed-tests"].steps;
    expect(steps.map((step) => step.run ?? "").join("\n")).not.toContain(
      "playwright-core install",
    );
    const runner = steps.find(
      (step) => step.run === "bun scripts/ci-run-tests.ts",
    );
    expect(runner?.env?.PLAYWRIGHT_IMAGE).toMatch(
      /^mcr\.microsoft\.com\/playwright:v[\d.]+-noble@sha256:[0-9a-f]{64}$/,
    );
  });
});
