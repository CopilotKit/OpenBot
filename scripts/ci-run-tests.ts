/**
 * Runs the test files ci.yml's `changes` job picked (scripts/ci-changes.ts), for `tests (changed
 * files)`: the suite's tests with `bun test`, and the browser tests in a real browser, the way
 * `app (real browser)` and its WebKit and desktop setup window jobs run them.
 *
 * Each group has to pass and has to run at least one test: a file that throws while it is imported
 * registers nothing and would otherwise pass, which is the failure the suite's floor guards against
 * (scripts/test-floor.ts).
 *
 * Env, each a JSON array of paths from the repository root: TESTS, BROWSER_TESTS, WEBKIT_TESTS (the
 * browser tests that also want WebKit) and DESKTOP_BROWSER_TESTS (run from desktop/). CHANGED_BASE,
 * set when a pull request's suite was narrowed, runs `bun test --changed=<it>` first, Bun's own
 * module-graph selection, and then only the files of TESTS it did not run.
 */
import { existsSync, lstatSync, mkdtempSync, readFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import { BROWSER_TEST_TIMEOUT_MS } from "./browser-test-timeout";
import { isBunTest, unusualPath } from "./ci-changes";
import {
  judge,
  parseBunOutput,
  type Quarantine,
  readableBunEnv,
  readQuarantine,
  report,
} from "./flaky-tests";
import { testsRan } from "./test-floor";

/**
 * The suite's files run side by side, a worker process per core, as the suite's shards run them
 * (`bun test --parallel`, which gives each file a fresh global, as --isolate does). A narrowed pull
 * request can reach a few hundred files (scripts/ci-changes.ts, NARROW_BUDGET_MS), which one after
 * another on one runner took longer than the whole suite's shards.
 */
export const SUITE_PARALLEL = ["--parallel"];

/**
 * The browser files side by side as ci.yml's real-browser jobs run them: a worker for every two
 * cores (eight on Depot's 16, two on a fork's 4), and in a file that marks its groups
 * `describe.concurrent`, up to four of its tests at once (one on 4 cores). One file at a time, a
 * narrowed pull request's browser files ran up to five minutes on 16 idle cores.
 */
export function browserParallel(cores: number): string[] {
  const workers = Math.max(1, Math.floor(cores / 2));
  return [`--parallel=${workers}`, `--max-concurrency=${cores >= 8 ? 4 : 1}`];
}

/** A path from the changes job, held to being a test file inside this checkout. */
export function testPaths(json: string | undefined, name: string): string[] {
  const parsed: unknown = JSON.parse(json || "[]");
  if (!Array.isArray(parsed)) throw new Error(`${name} is not a JSON array`);
  return parsed.map((path) => {
    if (
      typeof path !== "string" ||
      !isBunTest(path) ||
      path.startsWith("/") ||
      path.split("/").includes("..") ||
      unusualPath(path)
    ) {
      throw new Error(
        `${name} holds ${JSON.stringify(path)}, which is not a test file here`,
      );
    }
    if (!existsSync(path) || !lstatSync(path).isFile()) {
      throw new Error(
        `${name} holds ${path}, which is not a file in this checkout`,
      );
    }
    return path;
  });
}

/** The tests set aside, from the job's list (FLAKY_TESTS_QUARANTINE), read once for every group. */
let quarantine: Quarantine | undefined;

/**
 * A browser group's command, run in Playwright's own image (PLAYWRIGHT_IMAGE) when the job names
 * one, as every real-browser job in ci.yml runs it: the image has the browsers and every system
 * package they need, so nothing is installed from the Ubuntu mirror, which stalled installs for
 * minutes and failed jobs whose tests had not run (https://playwright.dev/docs/ci,
 * https://playwright.dev/docs/docker). The checkout and the runner's Bun are handed to the image,
 * so the tests run the same Bun, from the same directory, with the group's settings.
 */
export function inPlaywrightImage(
  command: string[],
  options: {
    image: string;
    workspace: string;
    cwd?: string;
    env?: Record<string, string>;
    bun: string;
  },
): string[] {
  const workdir = options.cwd
    ? `${options.workspace}/${options.cwd}`
    : options.workspace;
  return [
    "docker",
    "run",
    "--rm",
    "--ipc=host",
    "--volume",
    `${options.workspace}:${options.workspace}`,
    "--workdir",
    workdir,
    "--volume",
    `${options.bun}:/usr/local/bin/bun:ro`,
    ...Object.entries(options.env ?? {}).flatMap(([key, value]) => [
      "--env",
      `${key}=${value}`,
    ]),
    options.image,
    ...command,
  ];
}

async function runGroup(
  label: string,
  command: string[],
  files: string[],
  options: {
    cwd?: string;
    env?: Record<string, string>;
    /** Run with no files named: a command that selects its own (`--changed`). */
    selectsItsOwn?: boolean;
    /** A real-browser group: run in Playwright's image when the job names one. */
    browser?: boolean;
  } = {},
): Promise<boolean> {
  if (files.length === 0 && !options.selectsItsOwn) return true;
  console.log(`\n${label}: ${files.join(" ") || command.slice(1).join(" ")}`);
  quarantine ??= readQuarantine();
  const image = process.env.PLAYWRIGHT_IMAGE?.trim();
  const full = [...command, "--retry=1", ...files];
  // A failed test runs once more; one that then passes is flaky, and named in the run's notes, and
  // a test set aside does not fail the group (scripts/flaky-tests.ts).
  const proc = Bun.spawn(
    options.browser && image
      ? inPlaywrightImage(full, {
          image,
          workspace: process.cwd(),
          cwd: options.cwd,
          env: options.env,
          bun: process.execPath,
        })
      : full,
    {
      cwd: options.browser && image ? undefined : options.cwd,
      env: readableBunEnv({ ...process.env, ...options.env }),
      stdout: "inherit",
      stderr: "pipe",
    },
  );
  const stderr = await new Response(proc.stderr).text();
  process.stderr.write(stderr);
  const setAside = quarantine;
  const verdict = judge(
    parseBunOutput(stderr, options.cwd ?? ""),
    await proc.exited,
    setAside.tests,
  );
  process.stdout.write(report(verdict, setAside));
  if (verdict.blocking) return false;
  const count = testsRan(stderr);
  // Bun's `--changed` may find nothing of the import graph to run: the rest is named after it.
  // Bun says "--changed: N changed files, but no test files are affected" (or running 0/N).
  if (
    options.selectsItsOwn &&
    !count &&
    /no test files are affected|running 0\//.test(stderr)
  )
    return true;
  if (!count) {
    console.error(
      `\n${label}: ${count === 0 ? "no test ran" : "could not read how many tests ran"}. A file that throws while it is imported registers nothing, so this is a failure.`,
    );
    return false;
  }
  console.log(`\n${label}: ${count} tests ran.`);
  return true;
}

/** The test files a JUnit report from `bun test` names. */
export function junitFiles(xml: string): Set<string> {
  return new Set(
    [...xml.matchAll(/<testsuite\b[^>]*\bfile="([^"]+)"/g)].flatMap((match) =>
      match[1] ? [match[1].replace(/^\.\//, "")] : [],
    ),
  );
}

/**
 * `bun test --changed=<base>`: Bun's own selection by its module graph, from the repository root,
 * with the files it ran read back from its JUnit report. The base commit is fetched first when the
 * checkout lacks it (a shallow checkout of the pull request's merge).
 */
async function runChanged(
  base: string,
): Promise<{ ran: Set<string>; passed: boolean }> {
  if (!/^[0-9a-f]{40}$/.test(base))
    throw new Error(`CHANGED_BASE ${base} is not a commit`);
  const present = Bun.spawnSync(["git", "cat-file", "-e", `${base}^{commit}`]);
  if (present.exitCode !== 0) {
    const fetched = Bun.spawnSync([
      "git",
      "fetch",
      "--no-tags",
      "--depth=1",
      "origin",
      base,
    ]);
    if (fetched.exitCode !== 0) {
      throw new Error(
        `Could not fetch ${base} for bun test --changed: ${fetched.stderr.toString().trim()}`,
      );
    }
  }
  const report = join(
    mkdtempSync(join(tmpdir(), "openbot-changed-")),
    "junit.xml",
  );
  const passed = await runGroup(
    "Changed tests, by Bun's module graph",
    [
      "bun",
      "run",
      "test",
      ...SUITE_PARALLEL,
      `--changed=${base}`,
      "--pass-with-no-tests",
      "--reporter=junit",
      `--reporter-outfile=${report}`,
    ],
    [],
    { selectsItsOwn: true },
  );
  const ran = existsSync(report)
    ? junitFiles(readFileSync(report, "utf8"))
    : new Set<string>();
  return { ran, passed };
}

if (import.meta.main) {
  const tests = testPaths(process.env.TESTS, "TESTS");
  const webkit = new Set(testPaths(process.env.WEBKIT_TESTS, "WEBKIT_TESTS"));
  const browser = testPaths(process.env.BROWSER_TESTS, "BROWSER_TESTS");
  const desktop = testPaths(
    process.env.DESKTOP_BROWSER_TESTS,
    "DESKTOP_BROWSER_TESTS",
  );
  if (desktop.some((path) => !path.startsWith("desktop/"))) {
    throw new Error("DESKTOP_BROWSER_TESTS holds a path outside desktop/");
  }
  // `./` so no file name can read as a flag.
  const own = (paths: string[]) => paths.map((path) => `./${path}`);
  const browserEnv = { OPENBOT_APP_BROWSER: "1" };
  // A browser test's default time, as ci.yml's real-browser jobs give it (scripts/browser-test-timeout.ts).
  const browserTimeout = `--timeout=${BROWSER_TEST_TIMEOUT_MS}`;
  const sideBySide = browserParallel(availableParallelism());
  const base = process.env.CHANGED_BASE ?? "";
  const results: boolean[] = [];
  if (base) {
    // The fast path's suite (scripts/ci-changes.ts, narrowPullRequest): Bun's own module-graph
    // selection first, then the files only what Bun's graph cannot see reaches.
    const { ran, passed } = await runChanged(base);
    results.push(passed);
    const rest = tests.filter((path) => !ran.has(path));
    console.log(
      `\nbun test --changed=${base} ran ${ran.size} files; ${rest.length} more are named: ${rest.join(" ") || "none"}.`,
    );
    results.push(
      await runGroup(
        "Changed tests Bun's graph does not reach",
        ["bun", "run", "test", ...SUITE_PARALLEL],
        own(rest),
      ),
    );
  } else {
    // `bun run test`, so the pretest hook writes the generated app config the tests import.
    results.push(
      await runGroup(
        "Changed tests",
        ["bun", "run", "test", ...SUITE_PARALLEL],
        own(tests),
      ),
    );
  }
  results.push(
    await runGroup(
      "Changed browser tests",
      ["bun", "run", "test", browserTimeout, ...sideBySide],
      own(browser.filter((path) => !webkit.has(path))),
      { env: browserEnv, browser: true },
    ),
    await runGroup(
      "Changed browser tests, in Chromium and WebKit",
      ["bun", "run", "test", browserTimeout, ...sideBySide],
      own(browser.filter((path) => webkit.has(path))),
      {
        env: { ...browserEnv, OPENBOT_APP_ENGINES: "chromium,webkit" },
        browser: true,
      },
    ),
    await runGroup(
      "Changed desktop browser tests",
      ["bun", "test", browserTimeout, ...sideBySide],
      desktop.map((path) => `./${path.slice("desktop/".length)}`),
      { cwd: "desktop", env: browserEnv, browser: true },
    ),
    // Match the desktop browser job's WebKit coverage for test-only edits too.
    await runGroup(
      "Changed desktop setup-window test, in WebKit",
      ["bun", "test", browserTimeout, "-t", "the key field and the tab row"],
      desktop
        .filter((path) => path === "desktop/src/setupLayout.browser.test.ts")
        .map((path) => `./${path.slice("desktop/".length)}`),
      {
        cwd: "desktop",
        env: { ...browserEnv, OPENBOT_APP_ENGINE: "webkit" },
        browser: true,
      },
    ),
  );
  if (results.some((passed) => !passed)) process.exitCode = 1;
}
