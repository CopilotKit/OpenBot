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
 *
 * Each group's output reaches the log as it is written, and a group gets GROUP_LIMIT_MS
 * (CI_TEST_GROUP_LIMIT_MS overrides it): past that it is stopped with every process it started, the
 * log names where it stood, and the job fails then rather than at its own timeout.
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
import { fetchRefs, gitIn } from "./git-file";
import { inCi, processesAtOnce } from "./processes-at-once";
import { testsRan } from "./test-floor";

/**
 * The suite's files run side by side, a worker process per core, as the suite's shards run them
 * (`bun test --parallel`, which gives each file a fresh global, as --isolate does). A narrowed pull
 * request can reach a few hundred files (scripts/ci-changes.ts, NARROW_BUDGET_MS), which one after
 * another on one runner took longer than the whole suite's shards. On a machine a run shares, one
 * worker, still a fresh global for each file, and PARALLEL when given (scripts/processes-at-once.ts).
 */
export function suiteParallel(
  env: Record<string, string | undefined>,
): string[] {
  const workers = processesAtOnce(env, ["PARALLEL"], "per core");
  return [workers === "per core" ? "--parallel" : `--parallel=${workers}`];
}

/**
 * The browser files side by side as ci.yml's real-browser jobs run them: a worker for every two
 * cores (eight on Depot's 16, two on a fork's 4), and in a file that marks its groups
 * `describe.concurrent`, up to four of its tests at once (one on 4 cores). One file at a time, a
 * narrowed pull request's browser files ran up to five minutes on 16 idle cores. On a machine a run
 * shares, one file and one test at a time, and PARALLEL files when given
 * (scripts/processes-at-once.ts).
 */
export function browserParallel(
  cores: number,
  env: Record<string, string | undefined>,
): string[] {
  const workers = processesAtOnce(
    env,
    ["PARALLEL"],
    Math.max(1, Math.floor(cores / 2)),
  );
  const tests = inCi(env) && cores >= 8 ? 4 : 1;
  return [`--parallel=${workers}`, `--max-concurrency=${tests}`];
}

/**
 * How long one group may run before it is stopped: 10 minutes, where the job has 25.
 *
 * Bun's `--timeout` is per test, and none of Bun, Vitest or Jest limits a file or a worker, so a
 * group that keeps failing slowly, or hangs past its tests' own limits, had only the job's 25 minutes:
 * on 1 January 2027 a pull request's layout test waited 30 s on each click, retried, in two engines,
 * and the job was cancelled at 25 minutes with nothing in its log to say which test. A run-wide cap
 * that fails the run and names what was running is what Playwright (`globalTimeout`) and Go
 * (`go test -timeout`, 10 minutes by default, whose panic lists the tests still running) do.
 *
 * Measured over REST on the 71 `tests (changed files)` jobs of CI's last 200 runs (1 January 2027):
 * the slowest group that passed took 172 s (the Chromium and WebKit browser tests), and the whole
 * step 371 s at most. 10 minutes is over three times that slowest group, for a fork's slower
 * runner and a cold image pull, and leaves the job's setup and earlier groups room inside its 25.
 */
const GROUP_LIMIT_MS = 10 * 60_000;

/** The group limit, or CI_TEST_GROUP_LIMIT_MS's when set: how a test sees a group stopped. */
function groupLimitMs(value: string | undefined): number {
  if (value === undefined || value.trim() === "") return GROUP_LIMIT_MS;
  const ms = Number(value);
  if (!Number.isInteger(ms) || ms <= 0) {
    throw new Error(
      `CI_TEST_GROUP_LIMIT_MS is ${JSON.stringify(value)}, not a whole number of milliseconds above 0`,
    );
  }
  return ms;
}

/**
 * How long a stopped group's processes get to end on SIGTERM, so a test's own cleanup (Playwright
 * closing its browsers) can run, before the rest are killed: GitHub's runner stops a cancelled step
 * the same way (SIGINT, then SIGTERM, then it kills the process tree;
 * https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-cancellation).
 */
const GRACE_MS = 5_000;

const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");

/**
 * Where a group stood when it was stopped, from what Bun's console reporter had written: the last
 * file it named, and the last test it named there. Bun names a test when it ends, not when it starts,
 * so the test that hung is the one after that one, or the file's first when none had ended. Lines
 * are read as scripts/flaky-tests.ts's parseBunOutput reads them; `root` is put before a file's name.
 */
function whereItStood(
  stderr: string,
  root = "",
): { file?: string; lastFinished?: string } {
  const prefix = root ? `${root.replace(/\/+$/, "")}/` : "";
  let file: string | undefined;
  const last = new Map<string, string>();
  for (const raw of stderr.split("\n")) {
    const line = raw
      .replace(ANSI, "")
      .replace(/^(::group::|##\[group\])/, "")
      .trim();
    const header = /^([^\s()][^\s]*\.[cm]?[jt]sx?):$/.exec(line);
    if (header?.[1]) {
      file = `${prefix}${header[1].replace(/^\.\//, "")}`;
      continue;
    }
    const result =
      /^\((?:pass|fail|skip|todo)\) (.+?)(?: \(attempt \d+\))?(?: \[[\d.]+m?s\])?$/.exec(
        line,
      );
    if (result?.[1] && file) last.set(file, result[1]);
  }
  return { file, lastFinished: file ? last.get(file) : undefined };
}

/** Every process below `roots`, from a `ps -A -o pid=,ppid=,stat=` table, each once. */
function descendants(roots: number[], table: string): number[] {
  const children = new Map<number, number[]>();
  for (const line of table.split("\n")) {
    const [pid, ppid] = line.trim().split(/\s+/).map(Number);
    if (!pid || ppid === undefined || Number.isNaN(ppid)) continue;
    children.set(ppid, [...(children.get(ppid) ?? []), pid]);
  }
  const found = new Set<number>();
  const queue = [...roots];
  for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
    for (const child of children.get(next) ?? []) {
      if (found.has(child) || roots.includes(child)) continue;
      found.add(child);
      queue.push(child);
    }
  }
  return [...found];
}

/** This machine's processes: pid, parent and state, one a line. */
function processTable(): string {
  const ps = Bun.spawnSync(["ps", "-A", "-o", "pid=,ppid=,stat="]);
  if (ps.exitCode !== 0) {
    throw new Error(`ps could not list processes: ${ps.stderr.toString()}`);
  }
  return ps.stdout.toString();
}

/** Those of `pids` still running: listed, and not a zombie waiting for its parent to reap it. */
function running(pids: number[], table = processTable()): number[] {
  const alive = new Set<number>();
  for (const line of table.split("\n")) {
    const [pid, , stat] = line.trim().split(/\s+/);
    if (pid && !stat?.startsWith("Z")) alive.add(Number(pid));
  }
  return pids.filter((pid) => alive.has(pid));
}

function signal(pids: number[], name: NodeJS.Signals) {
  for (const pid of pids) {
    try {
      process.kill(pid, name);
    } catch (error) {
      // Gone since the table was read.
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
    }
  }
}

/** Waits, up to GRACE_MS, for every one of `pids` to end, and returns those still running. */
async function ended(pids: number[]): Promise<number[]> {
  let left = running(pids);
  for (let tries = GRACE_MS / 100; left.length > 0 && tries > 0; tries--) {
    await Bun.sleep(100);
    left = running(left);
  }
  return left;
}

/**
 * Stops a group and every process it started, and returns any that would not stop. The whole tree
 * is read before anything is signalled: a process whose parent ends is handed to init, and no
 * parent leads to it any more. It follows parents, not a process group, because Playwright starts
 * each browser in a session of its own (setsid). A browser group in Playwright's image runs in a
 * container, whose processes are the container's and not below the `docker` client here, so the
 * container is killed by name.
 */
async function stopGroup(pid: number, container?: string): Promise<number[]> {
  const tree = [pid, ...descendants([pid], processTable())];
  if (container) {
    Bun.spawnSync(["docker", "kill", container], {
      stdout: "ignore",
      stderr: "inherit",
    });
  }
  signal(tree, "SIGTERM");
  const stubborn = await ended(tree);
  const rest = [
    ...new Set([...stubborn, ...descendants(stubborn, processTable())]),
  ];
  signal(rest, "SIGKILL");
  return ended(rest);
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
/** Groups started so far, for each browser group's container name. */
let groupsStarted = 0;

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
    /** The container's name, so a group past its limit can be killed by it. */
    name?: string;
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
    ...(options.name ? ["--name", options.name] : []),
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
  const limit = groupLimitMs(process.env.CI_TEST_GROUP_LIMIT_MS);
  const image = process.env.PLAYWRIGHT_IMAGE?.trim();
  const container =
    options.browser && image
      ? `openbot-ci-tests-${process.pid}-${++groupsStarted}`
      : undefined;
  const full = [...command, "--retry=1", ...files];
  // A failed test runs once more; one that then passes is flaky, and named in the run's notes, and
  // a test set aside does not fail the group (scripts/flaky-tests.ts).
  const proc = Bun.spawn(
    image && container
      ? inPlaywrightImage(full, {
          image,
          workspace: process.cwd(),
          cwd: options.cwd,
          env: options.env,
          bun: process.execPath,
          name: container,
        })
      : full,
    {
      cwd: container ? undefined : options.cwd,
      env: readableBunEnv({ ...process.env, ...options.env }),
      stdout: "inherit",
      stderr: "pipe",
    },
  );
  // Bun's report, passed through as it is written and kept to be read after: held until the group
  // ended, a group that never ended left nothing in the log to say where it was.
  const chunks: string[] = [];
  const decoder = new TextDecoder();
  const passing = (async () => {
    for await (const chunk of proc.stderr) {
      process.stderr.write(chunk);
      chunks.push(decoder.decode(chunk, { stream: true }));
    }
    chunks.push(decoder.decode());
  })();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const exitCode = await Promise.race([
    proc.exited,
    new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), limit);
    }),
  ]);
  clearTimeout(timer);
  if (exitCode === undefined) {
    const stuck = await stopGroup(proc.pid, container);
    // What a process that would not stop still holds open is not waited for.
    await Promise.race([passing, Bun.sleep(GRACE_MS)]);
    const { file, lastFinished } = whereItStood(
      chunks.join(""),
      options.cwd ?? "",
    );
    console.error(
      `\n::error::${label}: still running after ${Math.round(limit / 1000)} s, its limit (GROUP_LIMIT_MS in scripts/ci-run-tests.ts), so it was stopped with every process it started.`,
    );
    console.error(
      file && lastFinished
        ? `${label}: it was in ${file}, where the last test to finish was "${lastFinished}": the test after it had started and not finished.`
        : file
          ? `${label}: it was in ${file}, where no test had finished: its first test, or a hook before it, had started and not finished.`
          : `${label}: Bun had named no test file yet, so it stopped while loading or starting: ${files.join(" ") || command.join(" ")}.`,
    );
    if (stuck.length > 0) {
      console.error(`${label}: processes ${stuck.join(", ")} would not stop.`);
    }
    // The job fails here, without the groups after this one: they would only push it to its own limit.
    process.exit(1);
  }
  await passing;
  const stderr = chunks.join("");
  const setAside = quarantine;
  const verdict = judge(
    parseBunOutput(stderr, options.cwd ?? ""),
    exitCode,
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
  // A base the checkout lacks comes in one retried fetch (scripts/git-file.ts), not one try.
  try {
    fetchRefs([base], gitIn(process.cwd()));
  } catch (error) {
    throw new Error(
      `Could not fetch ${base} for bun test --changed: ${error instanceof Error ? error.message : String(error)}`,
    );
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
      ...suiteParallel(process.env),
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
  const sideBySide = browserParallel(availableParallelism(), process.env);
  const suite = suiteParallel(process.env);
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
        ["bun", "run", "test", ...suite],
        own(rest),
      ),
    );
  } else {
    // `bun run test`, so the pretest hook writes the generated app config the tests import.
    results.push(
      await runGroup(
        "Changed tests",
        ["bun", "run", "test", ...suite],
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
