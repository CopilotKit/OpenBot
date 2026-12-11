/**
 * What publishing a release runs on the release commit: the whole CI suite again, or only what no
 * passing run has already checked.
 *
 * The rule is that a test is not run again on code that already passed it. So the gate looks for a
 * commit whose CI passed and whose tree differs from the release commit's in nothing a run would
 * check differently, and runs only the difference:
 *
 * - `reuse`: the same tree. Nothing runs again (publish-release.yml still checks the support window,
 *   which counts from the day of the release, not from the tree).
 * - `release-files`: only the release files differ: CHANGELOG.md and release-policy.json, which may
 *   change freely, and the `version` in package.json, the `OPENBOT_BACKEND_TAG` line in
 *   backend-images.env and the `openbot-desktop` version line in desktop/src-tauri/Cargo.toml and
 *   Cargo.lock, which may change nothing else. The checks that read the release files run.
 * - `tests`: only the release files and the suite's test files differ, each test added or changed
 *   (not deleted). Those test files run, in each engine they run in, with every test that names one,
 *   plus format, lint and types and the release-file checks.
 * - `full`: anything else. Any other path (the app, shared/, desktop/src-tauri, the server-facing
 *   code, a workflow, a fixture, a Python harness's test), a deleted test, a version file that
 *   changed beyond its version, a diff that could not be read, or no such commit whose CI passed.
 *
 * The commits looked at are the release commit itself, its first parents (main, or the release
 * branch it publishes on), and main's first parents, MAX_CANDIDATES of each. They are compared by
 * tree, not by history: a revert back to a tree that passed is that tree, and a release branch that
 * carries main's tree at a commit is that commit's tree.
 *
 * A commit's CI passed when one run that tested it finished with every job succeeded or skipped:
 * ci.yml for a push to this repository's main at exactly that commit, or a Publish release run at that commit whose own `checks` ran and passed. A pull request's run tests a
 * merge of the PR rather than the commit, so it never counts, and neither does the current run. A run
 * still in progress on an older commit is waited for, up to MAX_WAIT_SECONDS; the release commit's
 * own push run is not, since waiting for it only starts the same suite later.
 *
 * Fail closed: anything this cannot read or is not sure of runs the full suite.
 *
 * Usage, from the repository root of a checkout with the history (fetch-depth 0):
 *
 *   bun scripts/release-ci-gate.ts <release commit>
 *
 * Env: GITHUB_REPOSITORY and GH_TOKEN, for `gh`; GITHUB_RUN_ID, the current run, left out;
 * CI_WAIT_SECONDS (default and most MAX_WAIT_SECONDS), how long to wait for a run still in progress;
 * CI_POLL_SECONDS (default 30). Writes `mode`, `full_checks` (`true` only for `full`), `parent`,
 * `baseline` and the test files to run as JSON arrays (`tests`, `browser_tests`, `webkit_tests`,
 * `desktop_browser_tests`) to $GITHUB_OUTPUT, and why to $GITHUB_STEP_SUMMARY, when set.
 */
import { randomBytes } from "node:crypto";
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { browserJobOf, discoveryLine } from "./browser-files";
import {
  byEngine,
  isBunTest,
  type TestsByEngine,
  unusualPath,
} from "./ci-changes";
import { GH } from "./gh";
import { VERSION_ONLY_RULES } from "./release-candidate-check";

/** The workflow whose runs stand in for the release commit's own checks. */
export const CI_WORKFLOW = ".github/workflows/ci.yml";

/** This workflow, whose `checks` call of ci.yml on an earlier release commit also counts. */
export const PUBLISH_WORKFLOW = ".github/workflows/publish-release.yml";

/** A Publish release run's job that passes only when every one of its `checks` jobs did. */
export const PUBLISH_CHECKS_VERIFY = "checks / verify";

/** What a release PR may change freely: the notes, and the policy a person writes for it. */
export const FREE_RELEASE_FILES = ["CHANGELOG.md", "release-policy.json"];

/** What a release PR may change only by its version. */
export const VERSION_ONLY_RELEASE_FILES = [
  "package.json",
  "backend-images.env",
  "desktop/src-tauri/Cargo.toml",
  "desktop/src-tauri/Cargo.lock",
];

/** How many commits along each line of first parents are compared with the release commit. */
export const MAX_CANDIDATES = 50;

/** How many of the commits whose trees qualify are asked about, best first. */
export const MAX_ASKED = 10;

/**
 * The paths that make a diff more than a release: every path outside the release files, and every
 * version file that changed beyond its version. Empty means the diff is the release files alone.
 */
export function releaseFileViolations(
  files: Map<string, { before: string; after: string }>,
): string[] {
  const violations: string[] = [];
  for (const [path, { before, after }] of files) {
    if (FREE_RELEASE_FILES.includes(path)) continue;
    const normalize = VERSION_ONLY_RELEASE_FILES.includes(path)
      ? VERSION_ONLY_RULES[path]
      : undefined;
    if (!normalize) {
      violations.push(`${path} is not a release file`);
    } else if (!before || !after) {
      violations.push(`${path} was ${before ? "removed" : "added"}`);
    } else if (!sameBesidesVersion(normalize, before, after)) {
      violations.push(`${path} changed beyond its version`);
    }
  }
  return violations;
}

/** Whether two versions of a file differ only in their version. A file that no longer parses does not. */
function sameBesidesVersion(
  normalize: (text: string) => string,
  before: string,
  after: string,
): boolean {
  try {
    return normalize(before) === normalize(after);
  } catch {
    return false;
  }
}

/** One path that differs between two trees, with git's status letter (A, M, D, T). */
export type TreeChange = { path: string; status: string };

export type Mode = "reuse" | "release-files" | "tests" | "full";

/** How a commit's tree differs from the release commit's, or why it cannot stand in for it. */
export type Comparison =
  | { mode: Exclude<Mode, "full">; tests: string[] }
  | { reason: string };

const RANK: Record<Exclude<Mode, "full">, number> = {
  reuse: 0,
  "release-files": 1,
  tests: 2,
};

/**
 * What the release commit `to` differs from `from` in, as far as the checks are concerned. Only the
 * release files and the suite's own test files may differ; anything else, or a diff this cannot
 * read, gives the reason the full suite runs.
 */
export function compareTrees(
  from: string,
  to: string,
  deps: Pick<GateDeps, "diff" | "show">,
): Comparison {
  let changes: TreeChange[];
  try {
    changes = deps.diff(from, to);
  } catch (error) {
    return { reason: `the diff could not be read: ${message(error)}` };
  }
  const release = new Map<string, { before: string; after: string }>();
  const tests: string[] = [];
  for (const { path, status } of changes) {
    if (unusualPath(path)) {
      return { reason: "a changed path has control characters" };
    }
    // Added, modified or deleted; a file turned into a link (T) or anything else is not reasoned about.
    if (status !== "A" && status !== "M" && status !== "D") {
      return { reason: `${path} changed (${status})` };
    }
    if (
      FREE_RELEASE_FILES.includes(path) ||
      VERSION_ONLY_RELEASE_FILES.includes(path)
    ) {
      // A side that cannot be read is empty, which a version file reads as added or removed.
      release.set(path, {
        before: status === "A" ? "" : (deps.show(from, path) ?? ""),
        after: status === "D" ? "" : (deps.show(to, path) ?? ""),
      });
    } else if (isBunTest(path) && status !== "D") {
      tests.push(path);
    } else if (isBunTest(path)) {
      // A deleted test is one fewer the suite runs, which only the suite's own floor checks.
      return { reason: `${path} was deleted` };
    } else {
      return { reason: `${path} is not a release file or a test` };
    }
  }
  const violations = releaseFileViolations(release);
  if (violations.length > 0) return { reason: violations.join("; ") };
  return {
    mode:
      changes.length === 0
        ? "reuse"
        : tests.length > 0
          ? "tests"
          : "release-files",
    tests: tests.sort(),
  };
}

/** The fields of a workflow run this reads, as the Actions API returns them. */
export type CiRun = {
  id: number;
  html_url: string;
  path: string;
  event: string;
  head_branch: string | null;
  head_sha: string;
  status: string;
  conclusion: string | null;
  head_repository?: { full_name?: string } | null;
};

/** The fields of a run's job this reads, as the Actions API returns them. */
export type CiJob = { name: string; conclusion: string | null };

export type CiState =
  | { state: "passed"; run: CiRun }
  | { state: "running"; run: CiRun }
  | { state: "none"; reason: string };

const sameRepository = (run: CiRun, repository: string) =>
  run.head_repository?.full_name?.toLowerCase() === repository.toLowerCase();

/**
 * Whether a run of ci.yml in this repository tested exactly `sha` as main has it: main's own run for
 * the push, which runs every check (scripts/ci-changes.ts). A pull request's run tests a merge of the
 * PR onto an older main, never main's tree, so it never counts.
 */
export function testedMainAt(
  run: CiRun,
  sha: string,
  repository: string,
): boolean {
  return (
    run.path === CI_WORKFLOW &&
    run.head_sha === sha &&
    sameRepository(run, repository) &&
    run.event === "push" &&
    run.head_branch === "main"
  );
}

/**
 * Whether a run is Publish release on a push of exactly `sha` to main or a release branch of this
 * repository: the run whose `checks` call ci.yml on that commit, with every check.
 */
export function publishedAt(
  run: CiRun,
  sha: string,
  repository: string,
): boolean {
  const branch = run.head_branch ?? "";
  return (
    run.path === PUBLISH_WORKFLOW &&
    run.head_sha === sha &&
    run.event === "push" &&
    sameRepository(run, repository) &&
    (branch === "main" ||
      (branch.startsWith("release/") && !branch.startsWith("release/publish/")))
  );
}

/** Every job of a finished run succeeded or was skipped, and there was at least one. */
const everyJobPassed = (jobs: CiJob[]) =>
  jobs.length > 0 &&
  jobs.every(
    (job) => job.conclusion === "success" || job.conclusion === "skipped",
  );

/**
 * What CI says about `sha`: a run that tested it and finished with every job succeeded or skipped,
 * a run of ci.yml still in progress on it, or neither. A Publish release run counts only when its
 * own `checks` ran (PUBLISH_CHECKS_VERIFY succeeded): one whose gate relied on another run proves
 * nothing new. `currentRun` is left out.
 */
export function ciAt(
  runs: CiRun[],
  sha: string,
  repository: string,
  jobsOf: (run: CiRun) => CiJob[],
  currentRun?: number,
): CiState {
  const others = runs.filter((run) => run.id !== currentRun);
  const ci = others.filter((run) => testedMainAt(run, sha, repository));
  const publish = others.filter((run) => publishedAt(run, sha, repository));
  const outcomes: string[] = [];
  for (const run of [...ci, ...publish]) {
    if (run.status !== "completed") continue;
    if (run.conclusion !== "success") {
      outcomes.push(run.conclusion ?? "unknown");
      continue;
    }
    const jobs = jobsOf(run);
    if (!everyJobPassed(jobs)) {
      outcomes.push("a job did not pass");
    } else if (
      run.path === PUBLISH_WORKFLOW &&
      !jobs.some(
        (job) =>
          job.name === PUBLISH_CHECKS_VERIFY && job.conclusion === "success",
      )
    ) {
      outcomes.push("a publish whose checks did not run");
    } else {
      return { state: "passed", run };
    }
  }
  const running = ci.find((run) => run.status !== "completed");
  if (running) return { state: "running", run: running };
  if (outcomes.length === 0) {
    return { state: "none", reason: `CI never ran on ${sha}` };
  }
  return {
    state: "none",
    reason: `CI on ${sha} did not pass (${[...new Set(outcomes)].join(", ")})`,
  };
}

export type Decision = TestsByEngine & {
  mode: Mode;
  /** Whether the full suite runs: `mode` is `full`. */
  fullChecks: boolean;
  parent: string;
  /** The commit whose passing run stands in, when the suite does not run. */
  baseline?: string;
  reason: string;
  run?: CiRun;
};

export type GateDeps = {
  /** The release commit's first parent. */
  parent: (sha: string) => string;
  /** The commits whose trees are compared, nearest first, the release commit included. */
  candidates: (sha: string) => string[];
  /** Every path that differs between two commits, renames read as a removal and an addition. */
  diff: (from: string, to: string) => TreeChange[];
  /** A file at a commit, or undefined. */
  show: (commit: string, path: string) => string | undefined;
  /** A file in the checkout of the release commit, or undefined. */
  read: (path: string) => string | undefined;
  /** The suite's test files that name any of these (paths, or file names without their extension). */
  mentions: (names: string[]) => string[];
  /** Every workflow run at a commit. */
  runs: (sha: string) => CiRun[];
  /** Every job of a run's latest attempt. */
  jobs: (run: CiRun) => CiJob[];
  /** The run deciding, which never stands in for itself. */
  currentRun?: number;
  sleep: (seconds: number) => void;
  now: () => number;
  log: (line: string) => void;
};

/**
 * The longest the gate waits for a run still in progress, which is also the default. Past it the full
 * suite runs on the release commit, rather than a hotfix waiting on main's slowest run.
 */
export const MAX_WAIT_SECONDS = 600;

const NO_TESTS: TestsByEngine = {
  tests: [],
  browserTests: [],
  webkitTests: [],
  desktopBrowserTests: [],
};

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** A test file's name without its extension, which is how another test imports it. */
const importName = (path: string) =>
  (path.split("/").pop() ?? path).replace(/\.tsx?$/, "");

/** The job in ci.yml that runs its list of the app's tests in WebKit as well as Chromium. */
export const WEBKIT_JOB = "app-browser-webkit";

/**
 * The app's tests CI's WebKit job runs, as its steps say in ci.yml: the files a step names, and
 * the files its discovery line finds (scripts/browser-files.ts), worked out with the same function
 * on this tree. A workflow this cannot find the list in throws, and the full suite runs.
 */
export function webkitList(
  ciWorkflow: string | undefined,
  read: (path: string) => string | undefined,
): { has: (file: string) => boolean } {
  if (ciWorkflow === undefined) throw new Error(`${CI_WORKFLOW} is missing`);
  const workflow = Bun.YAML.parse(ciWorkflow) as {
    jobs?: Record<string, { steps?: { run?: string }[] }>;
  };
  const files = new Set<string>();
  let discovers = false;
  for (const step of workflow.jobs?.[WEBKIT_JOB]?.steps ?? []) {
    const run = step.run ?? "";
    if (
      run.split("\n").some((line) => line.trim() === discoveryLine(WEBKIT_JOB))
    )
      discovers = true;
    for (const match of run.matchAll(
      /(?:^|\s)(app\/tests\/[^\s"'$]+\.test\.tsx?)(?=\s|$)/gm,
    )) {
      if (match[1]) files.add(match[1]);
    }
  }
  if (files.size === 0 && !discovers) {
    throw new Error(`${CI_WORKFLOW}'s ${WEBKIT_JOB} job names no test`);
  }
  return {
    has: (file) =>
      files.has(file) || (discovers && browserJobOf(file, read) === WEBKIT_JOB),
  };
}

/**
 * The tests to run for `changed`: those files, and every test of the suite that names one, by its
 * path or by the name another file imports it by, each in every engine CI runs it in: `bun test`,
 * a real browser, WebKit too for one on the WebKit job's list or that asks for it, and the desktop
 * setup window's browser.
 */
export function testsFor(
  changed: string[],
  deps: Pick<GateDeps, "mentions" | "read">,
): TestsByEngine {
  const names = [
    ...new Set(changed.flatMap((path) => [path, importName(path)])),
  ];
  const files = [...changed, ...deps.mentions(names)].filter(
    (path) => isBunTest(path) && deps.read(path) !== undefined,
  );
  const sorted = byEngine(files, deps.read);
  const webkit = webkitList(deps.read(CI_WORKFLOW), deps.read);
  for (const file of files.filter((path) => webkit.has(path))) {
    if (!sorted.browserTests.includes(file)) sorted.browserTests.push(file);
    if (!sorted.webkitTests.includes(file)) sorted.webkitTests.push(file);
  }
  sorted.browserTests.sort();
  sorted.webkitTests.sort();
  return sorted;
}

/** Decides, waiting while a run on a commit that would stand in is still in progress. */
export function decide(
  sha: string,
  repository: string,
  deps: GateDeps,
  { waitSeconds: asked = MAX_WAIT_SECONDS, pollSeconds = 30 } = {},
): Decision {
  const waitSeconds = Math.min(
    Number.isFinite(asked) && asked >= 0 ? asked : MAX_WAIT_SECONDS,
    MAX_WAIT_SECONDS,
  );
  const parent = deps.parent(sha);
  const full = (reason: string): Decision => ({
    ...NO_TESTS,
    mode: "full",
    fullChecks: true,
    parent,
    reason,
  });

  let candidates: string[];
  try {
    candidates = [...new Set([sha, ...deps.candidates(sha)])];
  } catch (error) {
    return full(`The history could not be read: ${message(error)}`);
  }

  // The trees first, which are local and cheap; only the commits that qualify are asked about.
  const usable: {
    sha: string;
    mode: Exclude<Mode, "full">;
    tests: string[];
    index: number;
  }[] = [];
  let againstParent = "";
  for (const [index, candidate] of candidates.entries()) {
    const comparison = compareTrees(candidate, sha, deps);
    if ("reason" in comparison) {
      if (candidate === parent) againstParent = comparison.reason;
      continue;
    }
    usable.push({ sha: candidate, ...comparison, index });
  }
  if (usable.length === 0) {
    return full(
      `No commit within reach differs from the release commit only in release files and tests. Against its parent ${parent}: ${againstParent || "it was not compared"}.`,
    );
  }
  // Least left to run first, then the nearest.
  usable.sort(
    (a, b) =>
      RANK[a.mode] - RANK[b.mode] ||
      a.tests.length - b.tests.length ||
      a.index - b.index,
  );
  const asking = usable.slice(0, MAX_ASKED);

  const deadline = deps.now() + waitSeconds * 1000;
  const settled = new Map<string, string>();
  for (;;) {
    let running: CiRun | undefined;
    for (const candidate of asking) {
      if (settled.has(candidate.sha)) continue;
      // An answer the API could not give is not a pass: the full suite runs, which is never wrong.
      let ci: CiState;
      try {
        ci = ciAt(
          deps.runs(candidate.sha),
          candidate.sha,
          repository,
          deps.jobs,
          deps.currentRun,
        );
      } catch (error) {
        return full(
          `CI on ${candidate.sha}, whose tree would stand in, could not be read: ${message(error)}`,
        );
      }
      if (ci.state === "passed") {
        let tests = NO_TESTS;
        try {
          if (candidate.mode === "tests")
            tests = testsFor(candidate.tests, deps);
        } catch (error) {
          return full(
            `The release commit differs from ${candidate.sha} in ${candidate.tests.join(", ")}, but which engines they run in could not be read: ${message(error)}`,
          );
        }
        if (
          candidate.mode === "tests" &&
          tests.tests.length +
            tests.browserTests.length +
            tests.desktopBrowserTests.length ===
            0
        ) {
          // Nothing to run for a diff that has tests in it is a guess, not a pass.
          return full(
            `The release commit differs from ${candidate.sha} in ${candidate.tests.join(", ")}, and none of them could be read to run.`,
          );
        }
        return {
          ...tests,
          mode: candidate.mode,
          fullChecks: false,
          parent,
          baseline: candidate.sha,
          run: ci.run,
          reason: describe(candidate, sha, ci.run),
        };
      }
      // The release commit's own push run is the full suite on this tree, just started: waiting for
      // it would only start the same suite later.
      if (ci.state === "none") {
        settled.set(candidate.sha, ci.reason);
      } else if (candidate.sha !== sha) {
        running ??= ci.run;
      } else {
        settled.set(
          candidate.sha,
          `main's run of the release commit is still running: ${ci.run.html_url}`,
        );
      }
    }
    if (!running) {
      return full(
        `No commit whose tree would stand in passed CI: ${[...settled.values()].join("; ")}.${
          againstParent
            ? ` Against its parent ${parent}: ${againstParent}.`
            : ""
        }`,
      );
    }
    if (deps.now() >= deadline) {
      return full(
        `CI on a commit whose tree would stand in was still running after ${waitSeconds} seconds: ${running.html_url}`,
      );
    }
    deps.log(
      `CI on ${running.head_sha} is ${running.status}; waiting for it: ${running.html_url}`,
    );
    deps.sleep(pollSeconds);
  }
}

function describe(
  candidate: { sha: string; mode: Exclude<Mode, "full">; tests: string[] },
  sha: string,
  run: CiRun,
): string {
  const where = candidate.sha === sha ? "the release commit" : candidate.sha;
  switch (candidate.mode) {
    case "reuse":
      return `CI already passed on this tree, at ${where}: ${run.html_url}. Nothing runs again.`;
    case "release-files":
      return `The release commit differs from ${where}, where CI passed, only in the release files: ${run.html_url}. The checks that read them run.`;
    case "tests":
      return `The release commit differs from ${where}, where CI passed, only in the release files and ${candidate.tests.join(", ")}: ${run.html_url}. Those tests run, with the checks that read the release files.`;
  }
}

function run(cmd: string[], cwd?: string): string {
  const result = Bun.spawnSync(cmd, { cwd, stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) {
    throw new Error(`${cmd.join(" ")}: ${result.stderr.toString().trim()}`);
  }
  return result.stdout.toString();
}

/** The branch a release branch's tree is compared with too. */
export const MAIN_REF = "refs/remotes/origin/main";

/**
 * What the decision reads from the checkout at `cwd`, a checkout of the release commit with its
 * history: the commits to compare, their trees and files, and the tests that name a file.
 */
export function localDeps(
  cwd: string,
): Pick<
  GateDeps,
  "parent" | "candidates" | "diff" | "show" | "read" | "mentions"
> {
  const git = (...args: string[]) => run(["git", ...args], cwd);
  const firstParents = (ref: string) =>
    git("rev-list", "--first-parent", `--max-count=${MAX_CANDIDATES}`, ref)
      .split("\n")
      .filter(Boolean);
  return {
    parent: (commit) => git("rev-parse", "--verify", `${commit}^1`).trim(),
    candidates: (commit) => {
      const main = Bun.spawnSync(
        ["git", "rev-parse", "--verify", "--quiet", MAIN_REF],
        { cwd, stdout: "pipe", stderr: "pipe" },
      );
      return [
        ...firstParents(commit),
        ...(main.exitCode === 0 ? firstParents(MAIN_REF) : []),
      ];
    },
    diff: (from, to) => {
      const out = git(
        "diff",
        "--no-renames",
        "--name-status",
        "-z",
        from,
        to,
      ).split("\0");
      // Entries come in status, path pairs, and the output ends in a separator.
      if (out.pop() !== "" || out.length % 2 !== 0) {
        throw new Error(`git diff ${from} ${to} gave output it could not read`);
      }
      const changes: TreeChange[] = [];
      for (let index = 0; index < out.length; index += 2) {
        const status = out[index] ?? "";
        const path = out[index + 1] ?? "";
        if (!/^[A-Z]/.test(status) || !path) {
          throw new Error(
            `git diff ${from} ${to} gave an entry it could not read`,
          );
        }
        changes.push({ path, status: status.charAt(0) });
      }
      return changes;
    },
    show: (commit, path) => {
      const result = Bun.spawnSync(["git", "show", `${commit}:${path}`], {
        cwd,
        stdout: "pipe",
        stderr: "pipe",
      });
      return result.exitCode === 0 ? result.stdout.toString() : undefined;
    },
    read: (path) => {
      try {
        return readFileSync(join(cwd, path), "utf8");
      } catch {
        return undefined;
      }
    },
    mentions: (names) => {
      if (names.length === 0) return [];
      const result = Bun.spawnSync(
        [
          "git",
          "grep",
          "-l",
          "-z",
          "-F",
          ...names.flatMap((name) => ["-e", name]),
          "--",
          "*.test.ts",
          "*.test.tsx",
        ],
        { cwd, stdout: "pipe", stderr: "pipe" },
      );
      // Exit 1 is "no file names any of them"; anything else is an answer this cannot trust.
      if (result.exitCode !== 0 && result.exitCode !== 1) {
        throw new Error(`git grep: ${result.stderr.toString().trim()}`);
      }
      return result.stdout.toString().split("\0").filter(Boolean);
    },
  };
}

/** Every page of a list the Actions API returns through `gh api`, `key` naming the list in each. */
function pages<T>(path: string, key: string): T[] {
  const all: T[] = [];
  for (let page = 1; ; page++) {
    const body = JSON.parse(
      run([...GH, "api", `${path}&per_page=100&page=${page}`]),
    ) as Record<string, unknown> & { total_count: number };
    const items = body[key];
    if (!Array.isArray(items) || typeof body.total_count !== "number") {
      throw new Error(`gh api ${path} gave no ${key}`);
    }
    all.push(...(items as T[]));
    if (items.length < 100 || all.length >= body.total_count) return all;
  }
}

/** What the decision reads from the Actions API. */
export function apiDeps(repository: string): Pick<GateDeps, "runs" | "jobs"> {
  return {
    runs: (commit) =>
      pages<CiRun>(
        `repos/${repository}/actions/runs?head_sha=${commit}`,
        "workflow_runs",
      ),
    jobs: (ciRun) =>
      pages<CiJob>(
        `repos/${repository}/actions/runs/${ciRun.id}/jobs?filter=latest`,
        "jobs",
      ),
  };
}

function writeOutput(name: string, value: string) {
  const file = process.env.GITHUB_OUTPUT;
  if (!file) return;
  const delimiter = `EOF_${randomBytes(16).toString("hex")}`;
  appendFileSync(file, `${name}<<${delimiter}\n${value}\n${delimiter}\n`);
}

if (import.meta.main) {
  try {
    const sha = process.argv[2];
    const repository = process.env.GITHUB_REPOSITORY ?? "";
    if (!sha || !repository) {
      throw new Error(
        "Usage: GITHUB_REPOSITORY=<owner/repo> bun scripts/release-ci-gate.ts <release commit>",
      );
    }
    const decision = decide(
      sha,
      repository,
      {
        ...localDeps(process.cwd()),
        ...apiDeps(repository),
        currentRun: Number(process.env.GITHUB_RUN_ID) || undefined,
        sleep: (seconds) => Bun.sleepSync(seconds * 1000),
        now: () => Date.now(),
        log: (line) => console.log(line),
      },
      {
        waitSeconds: Number(process.env.CI_WAIT_SECONDS ?? MAX_WAIT_SECONDS),
        pollSeconds: Number(process.env.CI_POLL_SECONDS ?? 30),
      },
    );
    const runs = {
      full: "The full CI suite runs on the release commit.",
      reuse:
        "The full CI suite is not run again, and neither is anything else it ran on this tree.",
      "release-files":
        "The full CI suite is not run again. The checks that read the release files run in this job.",
      tests:
        "The full CI suite is not run again. The changed tests run in `release tests`, and the checks that read the release files in this job.",
    }[decision.mode];
    const tests = [
      ...decision.tests,
      ...decision.browserTests,
      ...decision.desktopBrowserTests,
    ];
    console.log(decision.reason);
    console.log(runs);
    if (tests.length > 0) console.log(`Tests: ${tests.join(", ")}`);
    writeOutput("mode", decision.mode);
    writeOutput("full_checks", String(decision.fullChecks));
    writeOutput("parent", decision.parent);
    writeOutput("baseline", decision.baseline ?? "");
    writeOutput("tests", JSON.stringify(decision.tests));
    writeOutput("browser_tests", JSON.stringify(decision.browserTests));
    writeOutput("webkit_tests", JSON.stringify(decision.webkitTests));
    writeOutput(
      "desktop_browser_tests",
      JSON.stringify(decision.desktopBrowserTests),
    );
    if (process.env.GITHUB_STEP_SUMMARY) {
      appendFileSync(
        process.env.GITHUB_STEP_SUMMARY,
        `### Checks for this release\n\n${decision.reason}\n\n${runs}\n${
          tests.length > 0
            ? `\n${tests.map((file) => `- \`${file}\``).join("\n")}\n`
            : ""
        }`,
      );
    }
  } catch (error) {
    console.error(message(error));
    process.exitCode = 1;
  }
}
