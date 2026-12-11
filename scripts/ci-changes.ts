/**
 * Which jobs a pull request's push has to run (the `changes` job of ci.yml and of desktop.yml).
 *
 * A job whose inputs are unchanged since a commit where it passed is not run again: the job is
 * skipped, and `verify`, the one required check, reads a skipped job as a pass. For each job this
 * walks back from the pushed commit along its first parents, finds the newest commit where that job
 * passed in this workflow (a run of this pull request, or main's own run of a commit the branch
 * sits on), and asks whether anything the job reads changed since. Anything it cannot answer (no
 * such commit within reach, the API unreadable, a path it will not handle) runs the job: a wrong
 * answer here can only ever cost minutes, never skip a check that was owed.
 *
 * Three shapes of change come out small:
 *
 * - Test files only, with none removed. The suite's shards are skipped and changed files run on their own,
 *   with any test that names one of them, in `tests (changed files)`; `format, lint, types` still
 *   runs, since it formats, lints and type checks the tests. A test file that drives a real browser
 *   runs in one there.
 * - Docs only. Nothing runs but the tests that name a changed document. CHANGELOG.md runs nothing at
 *   all, not even the tests that name it.
 * - A release PR: labelled `release`, from this repository's `release/publish/v*` branch, changing
 *   only the release files, each version file only by its version (scripts/release-ci-gate.ts says
 *   which). Only the checks the release gate itself re-runs on such a commit run: `format, lint,
 *   types`, the tests that read CHANGELOG.md or release-policy.json, and `API spec`, whose
 *   support window counts a new deprecation's days from the release.
 *
 * main's own run of a commit the merge queue merged runs none of CI's checks again: the queue's run
 * tested that very commit, so it skips them and names that run (decideMainPush), keeping only the
 * jobs that write a cache the push changed the key of, and macOS startup when the queue ran only
 * Windows. A push the queue did not test (an admin's
 * merge, a direct push) runs everything. A merge group (decideMergeGroup) runs nothing when all it
 * changes is files no check reads (CHANGELOG.md, docs no test names); otherwise each job is decided
 * from two histories, main's and the queued pull request's, and runs unless nothing it reads changed
 * since it passed on one of them. Every other event (the release's own call of CI, a schedule), and a
 * pull request labelled `full-ci`, in its own runs and in the queue, runs everything. Desktop's run
 * of a release commit on main (decideDesktopMainPush) builds nothing: the signing runs build it.
 *
 * CHANGELOG.md is never a reason to run anything (isIgnored): the release writes it, and a change
 * to it is left out of every decision above.
 *
 * Usage, from the root of a checkout with the history (fetch-depth 0):
 *
 *   bun scripts/ci-changes.ts ci|desktop
 *
 * Env: GITHUB_EVENT_PATH, GITHUB_EVENT_NAME, GITHUB_REF, GITHUB_SHA, GITHUB_REPOSITORY,
 * GITHUB_RUN_ID and GH_TOKEN, as Actions sets them, and WORKFLOW_NAME (`github.workflow`).
 * CI_HISTORY_BUDGET_MS can shorten the 45000 ms historical-proof deadline (0..45000); each remote
 * history call is limited to the remaining time or 5000 ms, whichever is less. The optional queued
 * PR lookup's API call has a separate 5000 ms deadline and the fetch of its head 15000 ms, both
 * shortened by the same override (0 skips them); a fetch that fails or runs out is named in the
 * summary. Writes one
 * output per job (`true` to run it), the changed tests as JSON arrays, and `queue_run` (the merge
 * queue's run that stands in for this one, or empty) to $GITHUB_OUTPUT, and what it decided and why
 * to $GITHUB_STEP_SUMMARY.
 */

import { randomBytes } from "node:crypto";
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildTestGraph, entryModules, type TestGraph } from "./ci-affected";
import { changedFiles } from "./release-candidate-check";
import {
  type CiRun,
  releaseFileViolations,
  testedMainAt,
} from "./release-ci-gate";

/** How far back along the first parents a commit where a job passed is looked for. */
export const MAX_ANCESTORS = 50;

/** The number of shards ci.yml's `test` job runs the suite in. */
export const SHARDS = 5;

/**
 * The number of shards ci.yml's `app-browser-webkit` job runs its list in, per engine. Sized so no
 * shard runs past the 8-minute job budget by its engine's recorded durations
 * (scripts/browser-timings.ts, `shardBudgets`): with three, Chromium's shards took 9 to 10 minutes.
 */
export const WEBKIT_SHARDS = 6;

const matcher = (...patterns: string[]) => {
  const globs = patterns.map((pattern) => new Bun.Glob(pattern));
  return (path: string) => globs.some((glob) => glob.match(path));
};

/**
 * What CI never reacts to. CHANGELOG.md is written by the release from the notes in pull requests'
 * descriptions (scripts/release-notes.ts), never by hand, and no check runs because it changed: not
 * a job, not a test that names it, not in a pull request, a merge group or anywhere else CI decides.
 * The release's own gate still holds a release PR's changelog to the release tests
 * (publish-release.yml's `checks needed`).
 */
export const isIgnored = (path: string) => path === "CHANGELOG.md";

/**
 * Writing for people: no job compiles, bundles, lints or runs it, so a change to one runs no job. A
 * test that names one by its path still runs (`mentions`), and a job whose rule reads one still does
 * (the API job reads api/**'s Markdown). Each kind was checked against every test, script, build,
 * lint and workflow in the tree before it was listed:
 *
 * - `**\/*.md`: the docs, READMEs, AGENTS.md and CLAUDE.md files, the PR template. Biome formats
 *   and lints no Markdown, no Dockerfile copies one into an image, and no app imports one.
 * - `docs/**`'s pictures: the diagrams the docs show. Nothing else under docs/ is: docs/cosign.pub
 *   is the key scripts/release-files.sh verifies a release with, and docs/telemetry-queries.sql is
 *   kept as code.
 * - `.claude/**`: the coding agents' skills. Tests cite them in comments; none reads one.
 * - LICENSE, and .github/CODEOWNERS and issue templates, which only GitHub reads.
 *
 * Never a test's fixture, whatever its extension: a test reads it by a name that is not its path.
 * Not .editorconfig either: Biome formats by it.
 */
export const isDocs = (path: string) =>
  !isFixture(path) &&
  matcher(
    "**/*.md",
    "docs/**/*.{svg,png,jpg,jpeg,gif,webp}",
    ".claude/**",
    "LICENSE",
    "LICENSE.*",
    ".github/CODEOWNERS",
    ".github/ISSUE_TEMPLATE/**",
  )(path);

/** A test's input, which the test reads however it is named. */
const isFixture = matcher(
  "**/fixtures/**",
  "**/*.fixtures/**",
  "**/__fixtures__/**",
  "**/*.fixture.*",
  "**/*.fixture-*",
);

/** The TypeScript LangGraph engine's tests are Node's; bunfig.toml keeps the suite out of there. */
const inLanggraphTs = matcher("agent-langgraph-ts/**");

/** Dev-tool inputs do not schedule production checks; fake-native source still can. */
const manualOnly = matcher(
  "app/workbench/**",
  "desktop/workbench/**",
  "**/vite.workbench.config.ts",
  "**/fakeNative/**/*.test.ts",
  "**/fakeNative/**/*.test.tsx",
);

/** A test file the root suite runs (`bun test`). */
export const isBunTest = (path: string) =>
  matcher("**/*.test.ts", "**/*.test.tsx")(path) &&
  !inLanggraphTs(path) &&
  !manualOnly(path);

/** A Python harness's pytest file. */
export const isPythonTest = matcher("agent-*/tests/**/*.py");

/** Any test file: the suite's, the Python harnesses' and the TypeScript engine's. */
export const isTestFile = (path: string) =>
  isBunTest(path) ||
  isPythonTest(path) ||
  matcher(
    "agent-langgraph-ts/**/*.test.ts",
    "agent-langgraph-ts/test/**",
    "agent-langgraph-ts/tests/**",
  )(path);

/** Neither docs nor a test: source, configuration, lockfiles, fixtures, workflows. */
export const isCode = (path: string) =>
  !isDocs(path) && !isTestFile(path) && !manualOnly(path);

/** A change to how CI itself runs, which every job of that workflow reads. */
const ciInputs = matcher(
  ".github/workflows/ci.yml",
  ".github/actions/**",
  "scripts/ci-changes.ts",
  "scripts/ci-affected.ts",
  "scripts/ci-run-tests.ts",
);
const desktopInputs = matcher(
  ".github/workflows/desktop.yml",
  ".github/workflows/desktop-build.yml",
  "desktop/scripts/install-linux-build-deps.sh",
  "scripts/ci-changes.ts",
  "scripts/ci-affected.ts",
);

/**
 * What the app's browser tests load: the app and its tests, the packages it imports (shared, tokens),
 * the root test support and the desktop parts its tests import, the scripts that generate its
 * configuration, and what every install reads.
 */
const appInputs = matcher(
  "app/**",
  "shared/**",
  "tokens/**",
  "tests/**",
  "desktop/src/**",
  "scripts/**",
  // connect-your-ai's browser fixture reads the API's own response examples.
  "api/openapi.yaml",
  "package.json",
  "bun.lock",
  "bunfig.toml",
  "tsconfig*.json",
);

/** One job: the outputs it is named by, the checks that must have passed, and what it reads. */
export type Rule = {
  output: string;
  /** Job names, as the Actions API reports them, that must all have passed on one commit. */
  checks: string[];
  reads: (path: string) => boolean;
};

const pythonHarness = matcher(
  "agent-*/**",
  "shared/**",
  "examples/**",
  "*.yml",
  "*.yaml",
  ".env*",
  "backend-images.env",
  "desktop/src-tauri/telemetry.compose.yml",
  "tests/compose.test.ts",
  "package.json",
  "bun.lock",
);

/** The images the release publishes from this tree, one `component dockerfile` job each in ci.yml. */
export const PUBLISHED_IMAGES = JSON.parse(
  readFileSync(
    join(import.meta.dir, "..", ".github", "published-images.json"),
    "utf8",
  ),
) as string[];

/** The harnesses ci.yml's `python-harness` matrix tests, one job each. */
export const PYTHON_HARNESSES = [
  "agent-crewai",
  "agent-claude-sdk",
  "agent-openai-agents",
  "agent-langgraph-agui",
  "agent-llamaindex",
  "agent-agno",
  "agent-strands",
  "agent-strands-harness",
  "agent-pydantic-ai",
  "agent-adk",
  "agent-antigravity",
  "agent-langroid",
  "agent-ag2",
  "agent-microsoft",
];

export const CI_RULES: Rule[] = [
  {
    output: "static",
    checks: ["format, lint, types"],
    // Formats, lints and type checks the tests too.
    reads: (path) => !isDocs(path) || ciInputs(path),
  },
  {
    output: "api",
    checks: ["API spec"],
    // The accepted breaking changes are Markdown the job reads.
    reads: (path) => isCode(path) || matcher("api/**")(path),
  },
  {
    output: "mobile",
    checks: ["native types"],
    // Type checks the phone app: its AGENTS.md and CLAUDE.md are for the people and agents writing it.
    reads: (path) =>
      (!isDocs(path) && matcher("mobile/**")(path)) || ciInputs(path),
  },
  {
    output: "app_browser",
    checks: ["app (real browser)", "app (real browser, desktop setup window)"],
    reads: isCode,
  },
  {
    // The app's list in WebKit, the longest job of a run on the 16-core runners. It loads the app,
    // the packages the app imports and its own tests, and no server: a pull request runs it when one
    // of those changes. A merge group and main run it every time.
    output: "app_browser_webkit",
    // Every shard of both engines must pass before the expanded list is reusable.
    checks: ["Chromium", "WebKit"].flatMap((engine) =>
      Array.from(
        { length: WEBKIT_SHARDS },
        (_, index) =>
          `app (real browser, ${engine}) (shard ${index + 1} of ${WEBKIT_SHARDS})`,
      ),
    ),
    reads: (path) => (isCode(path) && appInputs(path)) || ciInputs(path),
  },
  {
    output: "startup",
    checks: ["startup (macos-latest)", "startup (windows-latest)"],
    reads: (path) => isCode(path) || path === "app/tests/build-cache.test.ts",
  },
  {
    output: "langgraph_ts",
    checks: ["typescript langgraph engine"],
    reads: (path) =>
      (!isDocs(path) && matcher("agent-langgraph-ts/**", "shared/**")(path)) ||
      ciInputs(path),
  },
  {
    output: "python_harness",
    checks: [
      ...PYTHON_HARNESSES.map((harness) => `python harness (${harness})`),
      "compose config",
    ],
    // Of the tests, only the harnesses' own: the suite's and the TypeScript engine's run elsewhere.
    reads: (path) =>
      (!isDocs(path) &&
        pythonHarness(path) &&
        (!isTestFile(path) || isPythonTest(path))) ||
      ciInputs(path),
  },
  {
    output: "build",
    checks: ["build"],
    reads: isCode,
  },
  {
    // The published images' Dockerfiles, and the check that the list and the tree agree. Each
    // Dockerfile copies only its own directory and shared/ (the build context is the root, trimmed by
    // .dockerignore), and `component list` reads every Dockerfile one level down. Only a merge group
    // reads this decision: a pull request builds them only when labelled `full-ci`, and main and the
    // release's call always build them, to keep the images' build cache warm (ci.yml).
    output: "components",
    checks: [
      "component list",
      ...PUBLISHED_IMAGES.map((image) => `component dockerfile (${image})`),
    ],
    // Not the harnesses' tests: no Dockerfile copies one.
    reads: (path) =>
      (!isDocs(path) &&
        !isTestFile(path) &&
        matcher(
          "agent-*/**",
          "shared/**",
          "*/Dockerfile",
          ".dockerignore",
          ".github/published-images.json",
        )(path)) ||
      ciInputs(path),
  },
];

/** The suite: every shard and the aggregate count/floor check must have passed. */
export const SUITE_RULE: Rule = {
  output: "suite",
  checks: [
    ...Array.from(
      { length: SHARDS },
      (_, index) => `tests (shard ${index + 1} of ${SHARDS})`,
    ),
    "tests",
  ],
  reads: isCode,
};

export const DESKTOP_RULES: Rule[] = [
  {
    output: "core",
    checks: ["core"],
    reads: (path) =>
      (!isDocs(path) && matcher("desktop/src-tauri/**")(path)) ||
      desktopInputs(path),
  },
  {
    output: "app",
    // The builds, and the Docker regression tests desktop.yml runs beside them on the same gate.
    checks: [
      "app / app (macos)",
      "app / app (windows)",
      "app / app (linux)",
      "live (images)",
      "live (engines)",
    ],
    // desktop.yml's own path filter, less the docs and the tests the suite runs.
    reads: (path) =>
      (!isDocs(path) &&
        !isBunTest(path) &&
        matcher(
          "desktop/**",
          "shared/harnesses.json",
          "shared/marks/**",
          "shared/recorder-extension.json",
          "shared/fixtures/client-version/**",
          "package.json",
        )(path)) ||
      desktopInputs(path),
  },
];

export type Workflow = "ci" | "desktop";

export const WORKFLOW_PATH: Record<Workflow, string> = {
  ci: ".github/workflows/ci.yml",
  desktop: ".github/workflows/desktop.yml",
};

/** A pull request as its event describes it. */
export type PullRequest = {
  labels: string[];
  headRef: string;
  headRepository: string;
  repository: string;
  head: string;
  /** The actual CI checkout (a PR's synthetic merge). Desktop's jobs test the head itself. */
  checkout?: string;
  base: string;
};

export type Change = { path: string; deleted: boolean };

export type Deps = {
  /** The pushed commit and its first parents, newest first, the pushed commit included. */
  ancestors: (head: string) => string[];
  /** The job names that passed on a commit in this workflow's runs, the current run left out. */
  passed: (sha: string) => Set<string>;
  /** Actual checkout trees where these jobs passed, rather than the run's PR head SHA. */
  testedTrees?: (sha: string, checks: string[]) => string[];
  /** What changed between two commits. */
  diff: (from: string, to: string) => Change[];
  /** The suite's test files that name any of these paths. */
  mentions: (paths: string[]) => string[];
  /** A file's text in the checkout, or undefined. */
  read: (path: string) => string | undefined;
  /** Why the PR's diff is more than the release files; empty when it is only them. */
  releaseViolations: (base: string, head: string) => string[];
  /**
   * The checkout's module graph of every suite test (scripts/ci-affected.ts), for a pull request's
   * fast path. Absent, or undefined, and nothing is narrowed.
   */
  graph?: () => TestGraph | undefined;
};

/** The tests that read the release files, as publish-release.yml's `checks needed` finds them. */
export const RELEASE_FILES_READ_BY_TESTS = [
  "CHANGELOG.md",
  "release-policy.json",
];

export type Decision = {
  /** One entry per rule's output, plus `partial`. */
  run: Record<string, boolean>;
  /** Suite test files to run on their own. */
  tests: string[];
  /** App test files to run in a real browser. */
  browserTests: string[];
  /** Of those, the ones that also want WebKit. */
  webkitTests: string[];
  /** The desktop setup window's browser tests, run from desktop/. */
  desktopBrowserTests: string[];
  /** Why, a line per job, for the step summary. */
  reasons: string[];
  /**
   * The outputs that run because no passing commit could be compared with, rather than because
   * something they read changed. The fast path never narrows these.
   */
  unproven?: Set<string>;
  /**
   * Per output, what changed since the commit where its job last passed: the files that run has to
   * answer for, the pull request's own and anything main took on since without that job passing.
   */
  untested?: Record<string, Change[]>;
  /**
   * The commit a narrowed suite is selected against: `tests (changed files)` runs `bun test
   * --changed=<it>` for Bun's import graph before the files only the additions reach.
   */
  changedBase?: string;
};

const RELEASE_BRANCH =
  /^release\/publish\/v\d+\.\d+\.\d+(-(rc|beta)\.[1-9]\d*)?$/;

/** Whether the PR is a release PR by its name, label and repository; its diff is checked after. */
export function releaseShaped(pr: PullRequest): boolean {
  return (
    pr.labels.includes("release") &&
    RELEASE_BRANCH.test(pr.headRef) &&
    pr.headRepository.toLowerCase() === pr.repository.toLowerCase()
  );
}

/** A path this will not reason about: anything a shell, a glob or an output line could misread. */
export const unusualPath = (path: string) =>
  [...path].some((character) => {
    const code = character.charCodeAt(0);
    return code < 0x20 || code === 0x7f;
  });

function everything(rules: Rule[], why: string): Decision {
  const run: Record<string, boolean> = { partial: false };
  for (const rule of rules) run[rule.output] = true;
  return {
    run,
    tests: [],
    browserTests: [],
    webkitTests: [],
    desktopBrowserTests: [],
    reasons: [why],
  };
}

/** The rules a workflow decides, the suite included for CI. */
export function rulesOf(workflow: Workflow): Rule[] {
  return workflow === "ci" ? [...CI_RULES, SUITE_RULE] : DESKTOP_RULES;
}

/** Full fixed-list jobs still need the browser files changed outside those lists. No history read. */
function fullDecision(
  workflow: Workflow,
  why: string,
  deps: Pick<Deps, "read" | "mentions">,
  currentChanges: () => Change[],
): Decision {
  const decision = everything(rulesOf(workflow), why);
  if (workflow === "ci") {
    decideSuite(decision, undefined, () => undefined, deps, currentChanges);
  }
  return decision;
}

/**
 * Decides every job of a workflow for one pull request push. `pr` undefined is any other event,
 * which runs everything.
 */
export function decide(
  workflow: Workflow,
  pr: PullRequest | undefined,
  deps: Deps,
): Decision {
  const rules = rulesOf(workflow);
  if (!pr) return everything(rules, "Not a pull request: everything runs.");
  if (pr.labels.includes("full-ci")) {
    return fullDecision(
      workflow,
      "Labelled full-ci: everything runs.",
      deps,
      () => deps.diff(pr.base, pr.checkout ?? pr.head),
    );
  }

  if (releaseShaped(pr)) {
    let violations: string[];
    try {
      violations = deps.releaseViolations(pr.base, pr.head);
    } catch (error) {
      violations = [`its diff could not be read: ${String(error)}`];
    }
    if (violations.length === 0) {
      return releaseDecision(workflow, rules, deps);
    }
    // A release PR that changes more than the release files is checked like any other PR.
  }

  const checkout = workflow === "ci" ? (pr.checkout ?? pr.head) : pr.head;
  const histories = [deps.ancestors(checkout)];
  if (workflow === "ci" && checkout !== pr.head)
    histories.push(deps.ancestors(pr.head));
  const decision = decideFrom(workflow, checkout, histories, deps, () =>
    deps.diff(pr.base, checkout),
  );
  if (workflow === "ci") {
    narrowPullRequest(
      decision,
      pr.base,
      () => deps.diff(pr.base, checkout),
      deps,
    );
  }
  return decision;
}

/**
 * Changes the module graph cannot answer for: what every test or build reads however it is
 * imported (installs, compiler and runner configuration, the stylesheets every page is drawn with,
 * the test runner's preloads and support), and how CI itself runs. A pull request that changes one
 * runs every job that reads it whole.
 */
export const isSharedInfra = (path: string) =>
  ciInputs(path) || sharedInfra(path);
const sharedInfra = matcher(
  "**/package.json",
  "**/bun.lock",
  "**/package-lock.json",
  "**/bunfig.toml",
  "**/tsconfig*.json",
  "biome.json",
  "**/vite.config.ts",
  "**/*.d.ts",
  "**/*.css",
  "tokens/**",
  "app/index.html",
  "app/tests/preload.ts",
  "tests/support/**",
  ".env*",
  "scripts/ci-*",
  "scripts/test-ci*",
  "scripts/test-floor.ts",
  "scripts/test-timings.json",
  "scripts/browser-timings/**",
  "scripts/flaky-tests*",
  "scripts/generate-app-config.ts",
);

/** A file a test imports, the module graph's kind; anything else a test can only name. */
const isModule = (path: string) => /\.(?:[cm]?[jt]sx?)$/.test(path);

/**
 * What a narrowed pull request may run on the standard runner of `tests (changed files)`, by the
 * files' recorded durations (scripts/test-timings.json, scripts/browser-timings/). More than this
 * and the job's sharded run on the larger runners is the faster way, so it runs instead.
 */
export const NARROW_BUDGET_MS = { suite: 180_000, browser: 300_000 };

/** A test's recorded duration when it has none: a new file. */
const UNKNOWN_MS = { suite: 2_000, browser: 30_000 };

/** The test `startup (...)` runs on macOS and Windows. */
const STARTUP_TEST = "app/tests/build-cache.test.ts";

/**
 * The fast path of a pull request: the suite, the real-browser jobs and `startup` run only the test
 * files the pull request's changes can reach, in `tests (changed files)`, as `bun test --changed`
 * and Playwright's `--only-changed` select them, by the module graph (scripts/ci-affected.ts). The
 * merge queue, main and the release's call never narrow: they run each job whole.
 *
 * Each of the three narrows on its own, and only when every file it reads that the pull request
 * changed is answered: a module some test reaches by an import or a fixture it bundles, or another
 * file a test names by its path or its name. A job runs whole when the pull request changes shared
 * infrastructure (isSharedInfra), removes a file, changes a module no test reaches (the app's own
 * entry reaches it, and only whole-app builds test that), or reaches more tests than the standard
 * runner finishes sooner than the sharded job (NARROW_BUDGET_MS).
 */
export function narrowPullRequest(
  decision: Decision,
  base: string,
  changes: () => Change[],
  deps: Pick<Deps, "graph" | "mentions" | "read">,
) {
  const { run, reasons } = decision;
  // Only a job that runs because something it reads changed: one with no passing commit to compare
  // with runs whole, as it always has.
  const changedFor = (output: string) =>
    run[output] === true && !decision.unproven?.has(output);
  const suite = changedFor("suite");
  const browser =
    (run.app_browser === true || run.app_browser_webkit === true) &&
    ["app_browser", "app_browser_webkit"].every(
      (output) => !decision.unproven?.has(output),
    );
  const startup = changedFor("startup");
  if ((!suite && !browser && !startup) || !deps.graph) return;
  const whole = (why: string) => reasons.push(`Fast path: none, ${why}`);
  let changed: Change[];
  let graph: ReturnType<NonNullable<Deps["graph"]>>;
  try {
    // Everything each narrowed job has not passed on yet: the pull request's own changes, and what
    // main took on since the job last passed there. A change main merged without that job (a CI-only
    // change merged by an admin) is owed by the next run that narrows it, not dropped.
    const owed = new Map<string, Change>();
    for (const change of changes()) owed.set(change.path, change);
    for (const output of [
      "suite",
      "app_browser",
      "app_browser_webkit",
      "startup",
    ]) {
      for (const change of decision.untested?.[output] ?? []) {
        if (!owed.has(change.path)) owed.set(change.path, change);
      }
    }
    changed = [...owed.values()].filter(
      (change) => !isIgnored(change.path) && !manualOnly(change.path),
    );
    graph = deps.graph?.();
  } catch (error) {
    whole(`the module graph could not be read: ${String(error)}.`);
    return;
  }
  if (!graph) return whole("no module graph.");
  // A removed test file leaves the suite's count to be checked against its floor, which only the
  // whole suite can do.
  const removedTest = changed.find(
    (change) => change.deleted && isBunTest(change.path),
  );
  if (removedTest) {
    return whole(`${removedTest.path} is removed: each job runs whole.`);
  }
  const code = changed.filter((change) => isCode(change.path));
  const blocker = code.find(
    (change) => unusualPath(change.path) || isSharedInfra(change.path),
  );
  if (blocker) {
    return whole(
      `${blocker.path} is shared infrastructure: each job runs whole.`,
    );
  }
  const selected = new Set<string>();
  /** Of those, what `bun test --changed` selects itself: the changed tests and their importers. */
  const byImports = new Set<string>(
    changed
      .filter((change) => !change.deleted && isBunTest(change.path))
      .map((change) => change.path),
  );
  // A removed module selects nothing itself: what imported it changed with it (and is selected), or
  // still imports it and fails `format, lint, types`, which runs on every code change.
  for (const { path } of code.filter((change) => !change.deleted)) {
    // Named by its path. A file a test cannot import, also by its directory, as a test that reads
    // every file in one names it (every workflow), and by its name alone (every harness's
    // requirements.txt). Not a top-level directory: "shared" or "app" is a word half the tests say.
    const parts = path.split("/");
    const named = deps.mentions(
      isModule(path)
        ? [path]
        : [
            path,
            ...(parts.length > 2 ? [parts.slice(0, -1).join("/")] : []),
            parts.at(-1) ?? path,
          ],
    );
    const reached = [...graph.testsReaching(path), ...named].filter(isBunTest);
    // A module no test reaches but a page loads is tested only by the builds of the whole app,
    // which the suite and the browser jobs run. One neither reaches (the phone app's screens, which
    // `native types` checks) no test here reads.
    if (reached.length === 0 && isModule(path) && graph.reachesEntry(path)) {
      return whole(
        `${path} is a module no test reaches but the app loads: each job runs whole.`,
      );
    }
    for (const test of reached) selected.add(test);
    for (const test of graph.testsReachingByImports(path)) byImports.add(test);
  }
  const timings = (path: string) => {
    try {
      return (
        JSON.parse(deps.read(path) ?? "") as { files: Record<string, number> }
      ).files;
    } catch {
      return {};
    }
  };
  const isBrowser = (file: string) => isBrowserTest(file, deps);
  const files = [...selected];
  const lists = {
    tests: [...decision.tests],
    browser: [...decision.browserTests, ...decision.desktopBrowserTests],
    webkit: new Set(decision.webkitTests),
  };

  if (suite) {
    const unit = files.filter((file) => !isBrowser(file));
    const recorded = timings("scripts/test-timings.json");
    const ms = unit.reduce(
      (sum, file) => sum + (recorded[file] ?? UNKNOWN_MS.suite),
      0,
    );
    if (ms > NARROW_BUDGET_MS.suite) {
      reasons.push(
        `Fast path: the suite runs whole, its ${unit.length} reached files take ${Math.round(ms / 1000)} s.`,
      );
    } else {
      run.suite = false;
      lists.tests.push(...unit);
      // `tests (changed files)` runs Bun's own `bun test --changed=<base>` for the import graph, then
      // the files only the additions reach (scripts/ci-run-tests.ts).
      decision.changedBase = base;
      const added = unit.filter((file) => !byImports.has(file)).sort();
      reasons.push(
        `Fast path: the suite runs only the ${unit.length} files the changes reach, in tests (changed files): ${unit.length - added.length} by Bun's import graph (bun test --changed), ${added.length} only by what it cannot see${added.length ? `: ${added.join(", ")}` : ""}.`,
      );
    }
  }

  if (browser) {
    const webkitList = fullBrowserFiles(deps, ["app-browser-webkit"]);
    const picked = files.filter(isBrowser);
    const chromium = timings("scripts/browser-timings/chromium.json");
    const webkit = timings("scripts/browser-timings/webkit.json");
    const ms = picked.reduce(
      (sum, file) =>
        sum +
        (chromium[file] ?? UNKNOWN_MS.browser) +
        (webkitList.has(file) ? (webkit[file] ?? UNKNOWN_MS.browser) : 0),
      0,
    );
    if (webkitList.size === 0) {
      reasons.push(
        "Fast path: the real-browser jobs run whole, their WebKit list could not be read.",
      );
    } else if (ms > NARROW_BUDGET_MS.browser) {
      reasons.push(
        `Fast path: the real-browser jobs run whole, their ${picked.length} reached files take ${Math.round(ms / 1000)} s.`,
      );
    } else {
      run.app_browser = false;
      run.app_browser_webkit = false;
      lists.browser.push(...picked);
      for (const file of picked)
        if (webkitList.has(file)) lists.webkit.add(file);
      reasons.push(
        `Fast path: the real-browser jobs run only the ${picked.length} files the changes reach, in tests (changed files).`,
      );
    }
  }

  if (startup && !selected.has(STARTUP_TEST)) {
    run.startup = false;
    reasons.push(
      `Fast path: startup skipped, no change reaches ${STARTUP_TEST}.`,
    );
  }

  Object.assign(
    decision,
    byEngine([...lists.tests, ...lists.browser], deps.read, lists.webkit),
  );
  const partial = [
    ...decision.tests,
    ...decision.browserTests,
    ...decision.desktopBrowserTests,
  ];
  // A narrowed suite always runs Bun's own `--changed`, even where the graph here found nothing.
  run.partial = partial.length > 0 || decision.changedBase !== undefined;
  if (partial.length > 0) {
    reasons.push(
      `tests (changed files), with the fast path: ${partial.join(", ")}.`,
    );
  }
}

/**
 * Decides every job for the tree at `head`, from the commits where each job last passed. `histories`
 * are lists of commits newest first, each a line of first parents: CI uses the checkout/main and PR
 * lines, Desktop the PR head alone. A job is skipped when, along any one of them, nothing it
 * reads changed between the newest commit where it passed and `head`: its inputs are then the very
 * files a passing run already checked.
 */
function decideFrom(
  workflow: Workflow,
  head: string,
  histories: string[][],
  deps: Deps,
  currentChanges?: () => Change[],
): Decision {
  const rules = rulesOf(workflow);
  const passedAt = new Map<string, Set<string>>();
  const passed = (sha: string) => {
    let names = passedAt.get(sha);
    if (!names) {
      names = deps.passed(sha);
      passedAt.set(sha, names);
    }
    return names;
  };
  /** Visit each history at the same depth before looking farther back on either one. */
  const baselinesOf = (checks: string[]) => {
    const baselines: string[][] = histories.map(() => []);
    const found = new Set<number>();
    const depth = Math.max(0, ...histories.map((history) => history.length));
    for (let index = 0; index < depth; index++) {
      for (const [lane, ancestors] of histories.entries()) {
        if (found.has(lane)) continue;
        const sha = ancestors[index];
        if (!sha) continue;
        const trees = deps.testedTrees
          ? deps.testedTrees(sha, checks)
          : checks.every((check) => passed(sha).has(check))
            ? [sha]
            : [];
        if (trees.length > 0) found.add(lane);
        for (const tree of trees) {
          baselines[lane].push(tree);
          if (since(tree).length === 0) return baselines.flat();
        }
      }
      if (found.size === histories.length) break;
    }
    // Equal-input ties prefer the checkout/main lane, independent of interleaved discovery order.
    return baselines.flat();
  };
  const changesSince = new Map<string, Change[]>();
  const since = (sha: string) => {
    let changes = changesSince.get(sha);
    if (!changes) {
      changes = deps
        .diff(sha, head)
        .filter((change) => !isIgnored(change.path));
      changesSince.set(sha, changes);
    }
    return changes;
  };
  const searched = histories.reduce((sum, list) => sum + list.length, 0);

  const run: Record<string, boolean> = { partial: false };
  const reasons: string[] = [];
  const unproven = new Set<string>();
  const untested: Record<string, Change[]> = {};
  const decision: Decision = {
    run,
    tests: [],
    browserTests: [],
    webkitTests: [],
    desktopBrowserTests: [],
    reasons,
    unproven,
    untested,
  };
  /**
   * What changed since the rule's job last passed, or undefined to run it regardless. With more than
   * one history, the changes since the passing commit that leaves the job the least to read.
   */
  const changesFor = (rule: Rule): Change[] | undefined => {
    const baselines = baselinesOf(rule.checks);
    if (baselines.length === 0) {
      reasons.push(
        `${rule.output}: runs, no commit within ${searched} where it passed.`,
      );
      unproven.add(rule.output);
      return undefined;
    }
    const usable = baselines
      .map((baseline) => since(baseline))
      .filter((changes) => !changes.some((change) => unusualPath(change.path)));
    if (usable.length === 0) {
      reasons.push(
        `${rule.output}: runs, a changed path has control characters.`,
      );
      unproven.add(rule.output);
      return undefined;
    }
    const readBy = (changes: Change[]) =>
      changes.filter(
        (change) => !manualOnly(change.path) && rule.reads(change.path),
      ).length;
    const chosen =
      usable.find((changes) => changes.length === 0) ??
      usable.reduce((best, changes) =>
        readBy(changes) < readBy(best) ? changes : best,
      );
    untested[rule.output] = chosen;
    return chosen;
  };

  for (const rule of rules) {
    if (rule === SUITE_RULE) continue;
    const changes = changesFor(rule);
    if (!changes) {
      run[rule.output] = true;
      continue;
    }
    const read = changes.filter(
      (change) => !manualOnly(change.path) && rule.reads(change.path),
    );
    run[rule.output] = read.length > 0;
    reasons.push(
      read.length > 0
        ? `${rule.output}: runs, ${describe(read)} changed.`
        : `${rule.output}: skipped, nothing it reads changed since it passed.`,
    );
  }

  if (workflow === "ci") {
    // A changed WebKit test runs on its own (`tests (changed files)`) only when the browser jobs do
    // not run. When they run for a change to code the WebKit list does not read, the WebKit list
    // runs too, so the changed test still runs in WebKit.
    if (run.app_browser && run.app_browser_webkit === false) {
      const webkitRule = rules.find(
        (rule) => rule.output === "app_browser_webkit",
      );
      const changed = webkitRule ? changesFor(webkitRule) : undefined;
      const webkitTest = changed?.find(
        (change) =>
          !change.deleted &&
          isBunTest(change.path) &&
          isBrowserTest(change.path, deps) &&
          (deps.read(change.path)?.includes("OPENBOT_APP_ENGINES") ?? false),
      );
      if (webkitTest) {
        run.app_browser_webkit = true;
        reasons.push(
          `app_browser_webkit: runs, ${webkitTest.path} asks for WebKit and the browser jobs run.`,
        );
      }
    }
    decideSuite(
      decision,
      changesFor(SUITE_RULE),
      changesFor,
      deps,
      currentChanges,
    );
  }
  return decision;
}

/** The suite, and the test files that run on their own when it does not. */
function decideSuite(
  decision: Decision,
  suiteChanges: Change[] | undefined,
  changesFor: (rule: Rule) => Change[] | undefined,
  deps: Pick<Deps, "read" | "mentions">,
  currentChanges?: () => Change[],
) {
  const { run, reasons } = decision;
  const code = suiteChanges?.filter((change) => isCode(change.path));
  const removed = suiteChanges?.filter(
    (change) => change.deleted && isBunTest(change.path),
  );
  run.suite = !suiteChanges || (code?.length ?? 0) + (removed?.length ?? 0) > 0;
  if (suiteChanges && removed && removed.length > 0) {
    reasons.push(
      `suite: runs, ${describe(removed)} removed; the aggregate test floor must be checked again.`,
    );
  } else if (suiteChanges && code && code.length > 0) {
    reasons.push(`suite: runs, ${describe(code)} changed.`);
  } else if (suiteChanges) {
    reasons.push(
      "suite: skipped, only tests and docs changed since it passed.",
    );
  }

  // Non-browser tests can reuse the suite. Browser jobs run fixed file lists, so changed browser
  // files remain candidates even when those jobs run. Each browser rule has its own passing tree.
  const candidates = new Set<string>();
  const webkit = new Set<string>();
  const add = (
    changes: Change[] | undefined,
    browser: boolean,
    fullJob = false,
    forceWebKit = false,
    covered?: Set<string>,
  ) => {
    if (!changes) return;
    const named = changes
      .filter(
        (change) =>
          !manualOnly(change.path) &&
          (!fullJob || isTestFile(change.path) || isDocs(change.path)),
      )
      .map((change) => change.path);
    const files = [
      ...changes
        .filter((change) => !change.deleted && isBunTest(change.path))
        .map((change) => change.path),
      ...deps.mentions(named),
    ];
    for (const file of files) {
      if (
        isBunTest(file) &&
        isBrowserTest(file, deps) === browser &&
        !covered?.has(file)
      ) {
        candidates.add(file);
        if (forceWebKit && !file.startsWith("desktop/")) webkit.add(file);
      }
    }
  };
  if (!run.suite) add(suiteChanges, false);
  let current: Change[] | undefined;
  // A job that runs its full list covers the changed files in that list, whichever rule's changes
  // name them: running them again in `tests (changed files)` repeats work (the desktop setup
  // window's file alone is 12 minutes).
  const runningJobs = Object.entries(BROWSER_JOBS)
    .filter(([output]) => run[output])
    .flatMap(([, jobs]) => jobs);
  const coveredByRunning =
    runningJobs.length > 0
      ? fullBrowserFiles(deps, runningJobs)
      : new Set<string>();
  for (const output of ["app_browser", "app_browser_webkit"]) {
    // Without a historical pass, full jobs still cannot cover edited files outside their lists.
    // Only then fall back to this PR/group's diff; an old PR edit may already have passed later.
    let changes = changesFor(
      CI_RULES.find((rule) => rule.output === output) as Rule,
    );
    if (!changes) {
      current ??= currentChanges?.().filter(
        (change) => !isIgnored(change.path),
      );
      changes = current;
    }
    add(
      changes,
      true,
      run[output],
      output === "app_browser_webkit",
      coveredByRunning,
    );
  }
  // Passing fixed lists prove nothing about files outside them, even when an older passing tree
  // is restored exactly. Keep those files owed by this PR/group's own diff until they join a list.
  current ??= currentChanges?.().filter((change) => !isIgnored(change.path));
  add(current, true, true, true, fullBrowserFiles(deps));

  // A changed file in the cross-browser list runs there, in each engine it asks for, when that job
  // runs; running it again in `tests (changed files)` repeats work.
  const coveredByCrossBrowser = run.app_browser_webkit
    ? fullBrowserFiles(deps, ["app-browser-webkit"])
    : new Set<string>();
  Object.assign(
    decision,
    byEngine(
      [...candidates].filter(
        (file) =>
          file.startsWith("desktop/") ||
          !coveredByCrossBrowser.has(file) ||
          !isBrowserTest(file, deps),
      ),
      deps.read,
      webkit,
    ),
  );
  run.partial =
    decision.tests.length +
      decision.browserTests.length +
      decision.desktopBrowserTests.length >
    0;
  if (run.partial) {
    reasons.push(
      `tests (changed files): ${[
        ...decision.tests,
        ...decision.browserTests,
        ...decision.desktopBrowserTests,
      ].join(", ")}.`,
    );
  }
}

/** The real-browser jobs each browser rule's output runs, by job id in ci.yml. */
const BROWSER_JOBS: Record<string, string[]> = {
  app_browser: ["app-browser", "app-browser-desktop"],
  app_browser_webkit: ["app-browser-webkit"],
};

/** Only literal full arrays in the current browser jobs prove file coverage. Unknown is no proof. */
function fullBrowserFiles(
  deps: Pick<Deps, "read">,
  jobs = ["app-browser", "app-browser-webkit", "app-browser-desktop"],
): Set<string> {
  const files = new Set<string>();
  try {
    const workflow = Bun.YAML.parse(
      deps.read(".github/workflows/ci.yml") ?? "",
    ) as {
      jobs?: Record<
        string,
        {
          name?: string;
          if?: unknown;
          strategy?: { matrix?: Record<string, unknown> };
          env?: Record<string, unknown>;
          steps?: { run?: string; if?: unknown }[];
        }
      >;
    } | null;
    for (const id of jobs) {
      const job = workflow?.jobs?.[id];
      const matrix = job?.strategy?.matrix;
      const engineExpression = ["$", "{{ matrix.engine }}"].join("");
      const shardExpression = ["$", "{{ matrix.shard }}"].join("");
      // This one supported shard contract schedules every shard of both engines together.
      // A partial/dynamic matrix or a divisor counting engines as shards proves no full array.
      const completeShards =
        id === "app-browser-webkit" &&
        job?.name ===
          `app (real browser, ${engineExpression}) (shard ${shardExpression} of ${WEBKIT_SHARDS})` &&
        // A draft skips the job and runs it once marked ready (scripts/runner-class.test.ts); a
        // skipped job never passed, so it proves nothing either way.
        [
          "needs.changes.outputs.app_browser_webkit == 'true'",
          "needs.changes.outputs.app_browser_webkit == 'true' && !github.event.pull_request.draft",
        ].includes(String(job.if)) &&
        JSON.stringify(Object.keys(matrix ?? {}).sort()) ===
          '["engine","shard"]' &&
        JSON.stringify(matrix?.engine) === '["Chromium","WebKit"]' &&
        JSON.stringify(matrix?.shard) ===
          JSON.stringify(
            Array.from({ length: WEBKIT_SHARDS }, (_, index) => index + 1),
          ) &&
        job.env?.TEST_SHARD === `${shardExpression}/${WEBKIT_SHARDS}`;
      for (const step of job?.steps ?? []) {
        const run = step.run;
        if (
          typeof run !== "string" ||
          step.if !== undefined ||
          run.includes("<<") ||
          /^(?:[ \t]*)(?:if|case|for|while|until)\b/m.test(run)
        )
          continue;
        const commands = run
          .split("\n")
          .filter((line) => /^[ \t]*bun[ \t]+test\b/.test(line));
        if (
          !commands.some((command) => {
            const words = command.trim().split(/\s+/);
            return (
              words[0] === "bun" &&
              words[1] === "test" &&
              words.at(-1) === `"\${files[@]}"` &&
              words.slice(2, -1).every(
                (flag) =>
                  /^--parallel(?:=(?:[1-9]\d*|"\$[A-Z_][A-Z0-9_]*"))?$/.test(
                    flag,
                  ) ||
                  /^--timeout=(?:[1-9]\d*|"\$[A-Z_][A-Z0-9_]*")$/.test(flag) ||
                  // A failed test run once more still runs every file (scripts/flaky-tests.ts).
                  /^--retry=[1-9]\d*$/.test(flag) ||
                  (completeShards && flag === '--shard="$TEST_SHARD"') ||
                  // Recorded durations move a file between shards, never out of them, as long
                  // as every shard of an engine reads the same record: a fixed path, or one named
                  // by the engine alone. The run writes its own durations over it after.
                  /^--timings=(?:[\w./-]+|"[\w./-]*\$BROWSER_ENGINE[\w./-]*")$/.test(
                    flag,
                  ) ||
                  flag === "--update-timings",
              )
            );
          })
        )
          continue;
        if ((run.match(/^[ \t]*files(?:\+|\[[^\]]+\])?=/gm) ?? []).length !== 1)
          continue;
        const body = run.match(
          /^[ \t]*files=\([ \t]*\r?\n([\s\S]*?)^[ \t]*\)[ \t]*\r?$/m,
        )?.[1];
        if (!body) continue;
        const paths = body
          .split("\n")
          .map((line) => line.trim())
          .filter((line) => line && !line.startsWith("#"));
        if (
          !paths.every(
            (path) =>
              /^(?:[\w.-]+\/)*[\w.-]+\.test\.tsx?$/.test(path) &&
              !path.split("/").includes(".."),
          )
        )
          continue;
        // The desktop setup window's job runs from desktop/ (docker's --workdir), so its paths are
        // desktop's; the decision names files from the repository root.
        const root = id === "app-browser-desktop" ? "desktop/" : "";
        for (const path of paths) files.add(`${root}${path}`);
      }
    }
    return files;
  } catch {
    // An unreadable or unrecognised manifest must leave every changed browser file owed.
    return new Set();
  }
}

const browserMarkerRoot = matcher(
  "app/tests/**",
  "desktop/src/**",
  "desktop/tests/**",
  "extension/tests/**",
  "tests/**",
);

/** Frontend/root tests may opt in by marker; explicit browser filenames opt in anywhere. */
export function isBrowserTest(file: string, deps: Pick<Deps, "read">): boolean {
  return (
    file.endsWith(".browser.test.ts") ||
    (browserMarkerRoot(file) &&
      (deps.read(file)?.includes("OPENBOT_APP_BROWSER") ?? false))
  );
}

/** The suite's test files to run on their own, sorted by the engines each runs in. */
export type TestsByEngine = Pick<
  Decision,
  "tests" | "browserTests" | "webkitTests" | "desktopBrowserTests"
>;

/**
 * Sorts test files by where each runs, as the jobs that run the whole suite run them: `bun test`;
 * a real browser, Chromium, for one that drives it, and WebKit as well for one that asks for it
 * (OPENBOT_APP_ENGINES), as `app (real browser)` and its WebKit job do; and the desktop setup
 * window's browser, from desktop/.
 */
export function byEngine(
  files: string[],
  read: (path: string) => string | undefined,
  alsoWebKit: ReadonlySet<string> = new Set(),
): TestsByEngine {
  const sorted: TestsByEngine = {
    tests: [],
    browserTests: [],
    webkitTests: [],
    desktopBrowserTests: [],
  };
  for (const file of [...new Set(files)].sort()) {
    if (!isBrowserTest(file, { read })) {
      sorted.tests.push(file);
    } else if (file.startsWith("desktop/")) {
      sorted.desktopBrowserTests.push(file);
    } else {
      sorted.browserTests.push(file);
      if (alsoWebKit.has(file) || read(file)?.includes("OPENBOT_APP_ENGINES")) {
        sorted.webkitTests.push(file);
      }
    }
  }
  return sorted;
}

function releaseDecision(
  workflow: Workflow,
  rules: Rule[],
  deps: Deps,
): Decision {
  const run: Record<string, boolean> = { partial: false };
  for (const rule of rules) run[rule.output] = false;
  const decision: Decision = {
    run,
    tests: [],
    browserTests: [],
    webkitTests: [],
    desktopBrowserTests: [],
    reasons: [
      "A release PR changing only the release files: only the checks publishing re-runs on it run, and the API spec's support window, which counts from the release.",
    ],
  };
  if (workflow === "ci") {
    run.static = true;
    // The 12-month support window (`API spec`, scripts/support-window.ts) depends on the version
    // the release PR sets: once it is newer than every release, a deprecation no release has served
    // yet is counted from today, the day this release is about to serve it. On any other PR such a
    // deprecation is held only to having a sunset, so this is the first run that counts its days.
    // v1.2.8's skipped it, and two sunsets 364 days after its release failed main once it was out.
    run.api = true;
    decision.tests = deps
      .mentions(RELEASE_FILES_READ_BY_TESTS)
      .filter(isBunTest)
      .sort();
    run.partial = decision.tests.length > 0;
    decision.reasons.push(
      `tests (changed files): ${decision.tests.join(", ")}.`,
    );
  }
  return decision;
}

/**
 * The jobs main's run keeps for the caches they write, and the files their cache is keyed on. A cache
 * written by main is read by main's later runs and by every pull request; one written by a merge group
 * is only ever read by that group's ref, which is gone once it merges. So when a merged commit changes
 * a cache's key, main's run still runs the job that writes it. The Bun cache on Linux is written by
 * `changes` itself, and the image builds' cache by `component dockerfile`, which main always runs.
 */
export const CACHE_WRITERS: {
  output: string;
  key: (path: string) => boolean;
  cache: string;
}[] = [
  {
    output: "mobile",
    key: matcher("mobile/package-lock.json"),
    cache: "the native app's npm cache",
  },
  {
    output: "python_harness",
    key: matcher("agent-*/requirements*.txt"),
    cache: "the harnesses' pip caches",
  },
  {
    // Bun's version is pinned in ci.yml; only `startup` keeps Bun's cache on macOS.
    output: "startup",
    key: matcher(".github/workflows/ci.yml"),
    cache: "Bun's cache on macOS",
  },
];

/** The merge queue's successful run of CI at exactly this commit, if the queue tested it. */
export function queueRunAt(
  runs: CiRun[],
  sha: string,
  repository: string,
): CiRun | undefined {
  return runs.find(
    (run) =>
      run.event === "merge_group" &&
      testedMainAt(run, sha, repository) &&
      run.status === "completed" &&
      run.conclusion === "success",
  );
}

/**
 * Decides main's run of CI for a push. A commit the merge queue merged is the very commit the queue's
 * run tested, so when that run passed only startup coverage omitted by the queue and the jobs that
 * write a cache whose key this push changed run. `pushed` is the files the push changed, or undefined
 * when they could not be read, which runs every cache writer. Any other push (an admin's merge past the queue, a direct push) runs
 * everything, as before.
 */
export function decideMainPush(
  runs: CiRun[],
  sha: string,
  repository: string,
  pushed: string[] | undefined,
  queueJobs?: (run: CiRun) => ApiJob[],
): Decision & { queueRun?: CiRun } {
  const queueRun = queueRunAt(runs, sha, repository);
  if (!queueRun) {
    return everything(
      rulesOf("ci"),
      `No passing merge-queue run of CI at ${sha}: everything runs.`,
    );
  }
  const run: Record<string, boolean> = { partial: false };
  for (const rule of rulesOf("ci")) run[rule.output] = false;
  const reasons = [
    `Tested in the merge queue: ${queueRun.html_url}. Its checks are not run again on the same commit.`,
  ];
  // A queue that runs startup omits macOS. Only an explicitly skipped Windows job (or the whole
  // matrix) proves it reused a baseline for both platforms. Missing/unreadable jobs owe startup too.
  try {
    const startup = queueJobs?.(queueRun)
      .filter(
        (job) =>
          job.name === "startup (windows-latest)" ||
          job.name === `startup (\${{ matrix.os }})`,
      )
      .sort((a, b) => (b.run_attempt ?? 0) - (a.run_attempt ?? 0))[0];
    run.startup = startup?.conclusion !== "skipped";
    if (run.startup) {
      reasons.push(
        startup?.conclusion === "success"
          ? "startup: runs, the merge queue tested Windows but omitted macOS."
          : "startup: runs, the merge queue's skipped startup could not be proved.",
      );
    }
  } catch (error) {
    run.startup = true;
    reasons.push(
      `startup: runs, the merge queue's jobs could not be read: ${String(error)}.`,
    );
  }
  for (const writer of CACHE_WRITERS) {
    const changed = pushed?.filter(writer.key);
    if (changed && changed.length === 0) continue;
    run[writer.output] = true;
    reasons.push(
      changed
        ? `${writer.output}: runs, to write ${writer.cache}: ${changed.join(", ")} changed.`
        : `${writer.output}: runs, to write ${writer.cache}: the push's files could not be read.`,
    );
  }
  return {
    run,
    tests: [],
    browserTests: [],
    webkitTests: [],
    desktopBrowserTests: [],
    reasons,
    queueRun,
  };
}

/**
 * Decides Desktop's run of a push to main. A release commit, the merge of a release PR that changes
 * only the release files and each version file only by its version (`violations` empty), builds
 * nothing here: its tree is its parent's but for the version, and the signing runs the release starts
 * build, test and sign the installers people get from it. On v1.2.7 this run built three unsigned
 * apps nobody used and held a macOS runner the signed Intel build then waited 14 minutes for. Any
 * other push builds everything; `violations` undefined (the diff could not be read) does too.
 */
export function decideDesktopMainPush(
  violations: string[] | undefined,
): Decision {
  if (violations === undefined) {
    return everything(
      DESKTOP_RULES,
      "A push to main whose files could not be read: everything runs.",
    );
  }
  if (violations.length > 0) {
    return everything(DESKTOP_RULES, "A push to main: everything runs.");
  }
  const run: Record<string, boolean> = { partial: false };
  for (const rule of DESKTOP_RULES) run[rule.output] = false;
  return {
    run,
    tests: [],
    browserTests: [],
    webkitTests: [],
    desktopBrowserTests: [],
    reasons: [
      "A release commit that changes only the release files' versions: nothing runs here. The release's signing runs build, test and sign its installers.",
    ],
  };
}

/** A merge group's commit, and the pull request it queues as its event's ref names it. */
export type MergeGroup = {
  /** The group's commit: main, or the groups queued ahead, with this pull request on top. */
  head: string;
  /** The event's base commit, before the queued changes. */
  base?: string;
  /** The queued pull request, or undefined when it could not be read. */
  pr?: {
    labels: string[];
    /** Its head commit when that commit's history was fetched, from this repository only. */
    head?: string;
    /** Why there is no head, said in the run's summary: a fork, or a fetch that failed or ran out. */
    noHead?: string;
  };
};

/** The pull request a merge group's ref queues: refs/heads/gh-readonly-queue/<base>/pr-<n>-<sha>. */
export function queuedPullRequest(ref: string): number | undefined {
  const match =
    /^(?:refs\/heads\/)?gh-readonly-queue\/.+\/pr-(\d+)-[0-9a-f]{40}$/.exec(
      ref,
    );
  return match ? Number(match[1]) : undefined;
}

/**
 * Decides a merge group's run. When all it changes on top of the commit it merges onto is what CI
 * never reacts to (a release PR's changelog, say), that commit's tree, already through main's checks,
 * is what this one builds and tests, and nothing runs.
 *
 * Otherwise each job is decided the way a pull request's push is, from two lines of history: main's,
 * which the group sits on, and the pull request's own. A job runs unless nothing it reads differs
 * between the group's tree and a commit where it passed on one of them. A job whose files changed on
 * both sides, the pull request and main since it branched, runs, so two changes that only break
 * together still meet a run. `group` undefined (its commit unknown), `changed` undefined (its files
 * unreadable) and a pull request labelled `full-ci` run everything.
 */
export function decideMergeGroup(
  workflow: Workflow,
  changed: string[] | undefined,
  deps: Pick<Deps, "mentions" | "read"> & Partial<Deps>,
  group?: MergeGroup,
): Decision & { ignoredOnly: boolean } {
  const rules = rulesOf(workflow);
  const currentChanges = () => {
    if (group?.base && deps.diff) return deps.diff(group.base, group.head);
    if (changed)
      return changed.map((path) => ({
        path,
        deleted: deps.read(path) === undefined,
      }));
    throw new Error(
      "Could not determine this merge group's changed browser files.",
    );
  };
  const full = (why: string) => ({
    ...fullDecision(workflow, why, deps, currentChanges),
    ignoredOnly: false,
  });
  if (!group?.pr) {
    return full(
      "A merge group whose pull request could not be read: everything runs.",
    );
  }
  // The explicit override applies even when every changed file is a document.
  if (group?.pr?.labels.includes("full-ci")) {
    return full(
      "A merge group of a pull request labelled full-ci: everything runs.",
    );
  }
  // A file no job's rule reads: CHANGELOG.md, and the docs. A test that names a doc still runs.
  const unread = (path: string) =>
    isIgnored(path) ||
    (!unusualPath(path) && rules.every((rule) => !rule.reads(path)));
  if (changed && changed.length > 0 && changed.every(unread)) {
    const run: Record<string, boolean> = { partial: false };
    for (const rule of rules) run[rule.output] = false;
    const decision: Decision & { ignoredOnly: boolean } = {
      run,
      tests: [],
      browserTests: [],
      webkitTests: [],
      desktopBrowserTests: [],
      reasons: [
        `A merge group that changes only ${changed.join(", ")}, which no job reads.`,
      ],
      ignoredOnly: true,
    };
    if (workflow === "ci") {
      const named = deps
        .mentions(changed.filter((path) => !isIgnored(path)))
        .filter(isBunTest)
        .sort();
      Object.assign(decision, byEngine(named, deps.read));
      run.partial = named.length > 0;
      decision.reasons.push(
        run.partial
          ? `tests (changed files): ${named.join(", ")}, which name them.`
          : "Nothing runs.",
      );
    }
    return decision;
  }
  if (!changed) {
    return full(
      "A merge group whose files could not be read: everything runs.",
    );
  }
  const { ancestors, passed, diff, releaseViolations } = deps;
  if (!group || !ancestors || !passed || !diff || !releaseViolations) {
    return full("A merge group: everything runs.");
  }
  if (group.pr.labels.includes("full-ci")) {
    return full(
      "A merge group of a pull request labelled full-ci: everything runs.",
    );
  }
  const histories = [ancestors(group.head)];
  if (group.pr?.head) histories.push(ancestors(group.pr.head));
  const decision = decideFrom(
    workflow,
    group.head,
    histories,
    {
      ancestors,
      passed,
      testedTrees: deps.testedTrees,
      diff,
      releaseViolations,
      mentions: deps.mentions,
      read: deps.read,
    },
    () => diff(group.base ?? histories[0]?.[1] ?? group.head, group.head),
  );
  decision.reasons.unshift(
    group.pr?.head
      ? "A merge group: each job runs unless nothing it reads changed since it passed on main or on the pull request."
      : `A merge group: each job runs unless nothing it reads changed since it passed on main. The pull request's own runs are not used${group.pr?.noHead ? `: ${group.pr.noHead}` : ""}.`,
  );
  return { ...decision, ignoredOnly: false };
}

function describe(changes: Change[]): string {
  const shown = changes.slice(0, 5).map((change) => change.path);
  return changes.length > 5
    ? `${shown.join(", ")} and ${changes.length - 5} more`
    : shown.join(", ");
}

// ---------------------------------------------------------------------------------------------
// Running it in Actions.

function exec(
  cmd: string[],
  allowedExitCode?: number,
  timeout?: number,
): string {
  const result = Bun.spawnSync(cmd, {
    stdout: "pipe",
    stderr: "pipe",
    timeout,
  });
  if (result.exitCode !== 0 && result.exitCode !== allowedExitCode) {
    throw new Error(`${cmd.join(" ")}: ${result.stderr.toString().trim()}`);
  }
  return result.stdout.toString();
}

type ApiRun = {
  id: number;
  path: string;
  event: string;
  head_branch: string | null;
  run_attempt: number;
  head_repository?: { full_name?: string } | null;
};
type ApiJob = {
  name: string;
  conclusion: string | null;
  run_attempt?: number;
  id?: number;
};

/** Every page and attempt: a partial rerun retains the jobs that did not rerun. */
function jobsOf(
  repository: string,
  run: Pick<CiRun, "id">,
  command: (cmd: string[]) => string = exec,
): ApiJob[] {
  const pages = JSON.parse(
    command([
      "gh",
      "api",
      "--paginate",
      "--slurp",
      `repos/${repository}/actions/runs/${run.id}/jobs?filter=all&per_page=100`,
    ]),
  ) as { jobs: ApiJob[] }[];
  return pages.flatMap((page) => page.jobs);
}

/** The run API's SHA proves CI's PR head only when checkout explicitly used it (Desktop). */
export function testedCheckout(
  workflow: Workflow,
  head: string,
  event: string,
  proof?: string,
): string | undefined {
  const sha = /^[0-9a-f]{40}$/;
  if (!sha.test(head)) return undefined;
  if (
    workflow === "desktop" ||
    ["push", "merge_group", "schedule", "workflow_dispatch"].includes(event)
  )
    return head;
  if (event === "pull_request" && sha.test(proof?.trim() ?? ""))
    return proof?.trim();
  return undefined;
}

/**
 * One monotonic deadline for optional remote proof commands, with a shorter test override. Each
 * command gets the remaining time or `perCommandMs`, whichever is less.
 */
function historyCommands(maximumMs: number, perCommandMs = 5_000) {
  const requested = process.env.CI_HISTORY_BUDGET_MS;
  const budgetMs =
    requested !== undefined && /^\d+$/.test(requested)
      ? Math.min(maximumMs, Number(requested))
      : maximumMs;
  const deadline = performance.now() + budgetMs;
  const remaining = () => Math.max(0, Math.floor(deadline - performance.now()));
  return {
    remaining,
    run: (cmd: string[]) => {
      const timeout = Math.min(perCommandMs, remaining());
      if (timeout <= 0) throw new Error("Historical CI proof budget exhausted");
      return exec(cmd, undefined, timeout);
    },
  };
}

function liveDeps(
  workflow: Workflow,
  repository: string,
  currentRun: number,
  trustedRepositories: string[],
): Deps {
  const trusted = trustedRepositories.map((name) => name.toLowerCase());
  const { remaining, run: historyCommand } = historyCommands(45_000);
  const browserChecks = new Set(
    CI_RULES.filter((rule) =>
      ["app_browser", "app_browser_webkit"].includes(rule.output),
    ).flatMap((rule) => rule.checks),
  );
  const records = new Map<string, Map<string, Set<string>>>();
  const recordsAt = (sha: string): Map<string, Set<string>> => {
    const cached = records.get(sha);
    if (cached) return cached;
    const trees = new Map<string, Set<string>>();
    records.set(sha, trees);
    if (remaining() <= 0) return trees;
    let runs: ApiRun[];
    try {
      runs = (
        JSON.parse(
          historyCommand([
            "gh",
            "api",
            `repos/${repository}/actions/runs?head_sha=${sha}&per_page=100`,
          ]),
        ).workflow_runs as ApiRun[]
      ).filter(
        (run) =>
          run.path === WORKFLOW_PATH[workflow] &&
          run.id !== currentRun &&
          trusted.includes(run.head_repository?.full_name?.toLowerCase() ?? ""),
      );
    } catch {
      return trees;
    }
    for (const run of runs) {
      if (remaining() <= 0) break;
      let tree = testedCheckout(workflow, sha, run.event);
      if (workflow === "ci" && run.event === "pull_request") {
        // Actions attributes this run to the PR head, but checkout tested its temporary merge.
        // Runs before this proof existed, expired artifacts and unreachable trees never stand in.
        const directory = mkdtempSync(join(tmpdir(), "openbot-ci-tree-"));
        try {
          historyCommand([
            "gh",
            "run",
            "download",
            String(run.id),
            "--repo",
            repository,
            "--name",
            `ci-tested-tree-${run.id}`,
            "--dir",
            directory,
          ]);
          tree = testedCheckout(
            workflow,
            sha,
            run.event,
            readFileSync(join(directory, "ci-tested-tree.txt"), "utf8"),
          );
          if (!tree) continue;
          const present = () => {
            try {
              // cat-file may lazily fetch an absent object in a partial clone, so it shares the
              // remote-history deadline too. Missing objects still get the explicit fetch below.
              historyCommand(["git", "cat-file", "-e", `${tree}^{commit}`]);
              return true;
            } catch {
              return false;
            }
          };
          if (!present()) {
            historyCommand([
              "git",
              "fetch",
              "--no-tags",
              "--filter=blob:none",
              "origin",
              tree,
            ]);
            if (!present()) continue;
          }
        } catch {
          continue;
        } finally {
          rmSync(directory, { recursive: true, force: true });
        }
      }
      if (!tree) continue;
      try {
        const names = trees.get(tree) ?? new Set<string>();
        const jobs = jobsOf(repository, run, historyCommand);
        // A fixed browser list cannot discharge a failed unlisted-file obligation. Failed-only
        // reruns retain older jobs, so only the latest partial result establishes that coverage.
        const partial = jobs
          .filter((job) => job.name === "tests (changed files)")
          .sort(
            (a, b) =>
              (b.run_attempt ?? 0) - (a.run_attempt ?? 0) ||
              (b.id ?? 0) - (a.id ?? 0),
          )[0];
        const browserCovered =
          workflow !== "ci" ||
          // Only supported producers discover PR changes or test the protected main branch.
          ((["pull_request", "merge_group"].includes(run.event) ||
            (run.event === "push" && run.head_branch === "main")) &&
            (partial?.conclusion === "success" ||
              partial?.conclusion === "skipped"));
        for (const job of jobs)
          if (
            job.conclusion === "success" &&
            (browserCovered || !browserChecks.has(job.name))
          )
            names.add(job.name);
        trees.set(tree, names);
      } catch {
        // An unreadable run is no proof; earlier completed/cached proofs remain usable.
      }
    }
    return trees;
  };
  return {
    testedTrees: (sha, checks) =>
      [...recordsAt(sha)]
        .filter(([, names]) => checks.every((check) => names.has(check)))
        .map(([tree]) => tree),
    ancestors: (head) =>
      exec([
        "git",
        "rev-list",
        "--first-parent",
        `--max-count=${MAX_ANCESTORS}`,
        head,
      ])
        .split("\n")
        .filter(Boolean),
    passed: (sha) =>
      new Set([...recordsAt(sha).values()].flatMap((names) => [...names])),
    diff: (from, to) => {
      const out = exec([
        "git",
        "diff",
        "--no-renames",
        "--name-status",
        "-z",
        from,
        to,
      ]).split("\0");
      const changes: Change[] = [];
      for (let index = 0; index + 1 < out.length; index += 2) {
        const status = out[index];
        const path = out[index + 1];
        if (status && path) changes.push({ path, deleted: status === "D" });
      }
      return changes;
    },
    mentions: (paths) => {
      if (paths.length === 0) return [];
      const patterns = paths.flatMap((path) => ["-e", path]);
      // Exit 1 is "no file names any of them".
      return exec(
        [
          "git",
          "grep",
          "-l",
          "-z",
          "-F",
          ...patterns,
          "--",
          "*.test.ts",
          "*.test.tsx",
        ],
        1,
      )
        .split("\0")
        .filter((file) => file && isBunTest(file));
    },
    read: (path) => {
      try {
        return readFileSync(path, "utf8");
      } catch {
        return undefined;
      }
    },
    releaseViolations: (base, head) => {
      const mergeBase = exec(["git", "merge-base", base, head]).trim();
      return releaseFileViolations(changedFiles(mergeBase, head));
    },
    graph: () => {
      const listed = (...patterns: string[]) =>
        exec(["git", "ls-files", "-z", "--", ...patterns])
          .split("\0")
          .filter(Boolean);
      const root = process.cwd();
      const read = (path: string) => {
        try {
          return readFileSync(join(root, path), "utf8");
        } catch {
          return undefined;
        }
      };
      return buildTestGraph(
        root,
        listed("*.test.ts", "*.test.tsx").filter(isBunTest),
        read,
        entryModules(
          root,
          listed("*.html").filter((page) => !manualOnly(page)),
          read,
        ),
      );
    },
  };
}

type PullRequestEvent = {
  pull_request?: {
    labels?: { name: string }[];
    head: { ref: string; sha: string; repo?: { full_name?: string } | null };
    base: { sha: string };
  };
  merge_group?: { base_sha: string; head_sha: string; head_ref: string };
  /** A push's previous head of the branch. */
  before?: string;
};

/**
 * CI's merge-queue runs at a commit. The queue merges once `verify` passes, a moment before its run
 * is marked completed, so a queue run still finishing is waited for, for up to two minutes.
 */
function queueRuns(repository: string, sha: string): CiRun[] {
  const deadline = Date.now() + 120_000;
  for (;;) {
    const runs = JSON.parse(
      exec([
        "gh",
        "api",
        `repos/${repository}/actions/workflows/ci.yml/runs?head_sha=${sha}&event=merge_group&per_page=100`,
      ]),
    ).workflow_runs as CiRun[];
    const finishing = runs.some(
      (run) => testedMainAt(run, sha, repository) && run.status !== "completed",
    );
    if (
      !finishing ||
      queueRunAt(runs, sha, repository) ||
      Date.now() > deadline
    )
      return runs;
    Bun.sleepSync(10_000);
  }
}

/**
 * The pull request a merge group queues: its labels, and its head commit once that commit's history
 * is in the checkout. A pull request from a fork, or one whose head cannot be fetched, gives no head,
 * so only main's history decides. One that cannot be read at all gives undefined.
 */
function queuedPull(
  repository: string,
  headRef: string,
): MergeGroup["pr"] | undefined {
  const number = queuedPullRequest(headRef);
  if (number === undefined) return undefined;
  const { run } = historyCommands(5_000);
  try {
    const pull = JSON.parse(
      run(["gh", "api", `repos/${repository}/pulls/${number}`]),
    ) as {
      labels?: { name: string }[];
      head: { sha: string; repo?: { full_name?: string } | null };
    };
    const labels = (pull.labels ?? []).map((label) => label.name);
    const ours =
      pull.head.repo?.full_name?.toLowerCase() === repository.toLowerCase();
    if (!ours || !/^[0-9a-f]{40}$/.test(pull.head.sha))
      return { labels, noHead: "it comes from another repository" };
    // Its commits and trees, on a deadline of their own: a fetch slower than the API call's five
    // seconds used to drop the pull request's history without a word, and every job it had passed
    // ran again in the queue. Failed lookups keep the labels already read.
    const { run: fetchCommand } = historyCommands(15_000, 15_000);
    try {
      fetchCommand([
        "git",
        "fetch",
        "--no-tags",
        "--filter=blob:none",
        "origin",
        `+refs/pull/${number}/head:refs/remotes/origin/queued-pr`,
      ]);
      fetchCommand(["git", "cat-file", "-e", `${pull.head.sha}^{commit}`]);
      return { labels, head: pull.head.sha };
    } catch (error) {
      return {
        labels,
        noHead: `its head could not be fetched: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  } catch {
    return undefined;
  }
}

/**
 * Why a push to main is more than a release commit (empty when it is only that), or undefined when
 * it cannot be told: a push of more than one commit, or a diff that could not be read.
 */
function releasePushViolations(
  before: string | undefined,
  sha: string,
): string[] | undefined {
  try {
    const parent = exec(["git", "rev-parse", `${sha}^`]).trim();
    if (!before || before !== parent) return undefined;
    return releaseFileViolations(changedFiles(parent, sha));
  } catch {
    return undefined;
  }
}

/** The files a push changed, or undefined when they cannot be read whole. */
function pushedFiles(
  repository: string,
  before: string | undefined,
  sha: string,
): string[] | undefined {
  if (!before || /^0+$/.test(before)) return undefined;
  try {
    const files = (JSON.parse(
      exec(["gh", "api", `repos/${repository}/compare/${before}...${sha}`]),
    ).files ?? []) as { filename: string; previous_filename?: string }[];
    // The compare API lists at most 300 files.
    if (files.length >= 300) return undefined;
    // A rename removes its old path too. A source file moved into docs must not look docs-only.
    return [
      ...new Set(
        files.flatMap((file) =>
          file.previous_filename
            ? [file.filename, file.previous_filename]
            : [file.filename],
        ),
      ),
    ];
  } catch {
    return undefined;
  }
}

function writeOutput(name: string, value: string) {
  const file = process.env.GITHUB_OUTPUT;
  if (!file) return;
  const delimiter = `EOF_${randomBytes(16).toString("hex")}`;
  appendFileSync(file, `${name}<<${delimiter}\n${value}\n${delimiter}\n`);
}

if (import.meta.main) {
  const workflow = process.argv[2] as Workflow;
  if (workflow !== "ci" && workflow !== "desktop") {
    console.error("Usage: bun scripts/ci-changes.ts ci|desktop");
    process.exit(2);
  }
  const repository = process.env.GITHUB_REPOSITORY ?? "";
  const eventName = process.env.GITHUB_EVENT_NAME ?? "";
  let decision: Decision & { queueRun?: CiRun; ignoredOnly?: boolean };
  let fallbackChanges: { base: string; head: string } | undefined;
  try {
    const event = (
      process.env.GITHUB_EVENT_PATH
        ? JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"))
        : {}
    ) as PullRequestEvent;
    const pull = eventName === "pull_request" ? event.pull_request : undefined;
    const pr: PullRequest | undefined = pull && {
      labels: (pull.labels ?? []).map((label) => label.name),
      headRef: pull.head.ref,
      headRepository: pull.head.repo?.full_name ?? "",
      repository,
      head: pull.head.sha,
      checkout: workflow === "ci" ? process.env.GITHUB_SHA : undefined,
      base: pull.base.sha,
    };
    if (workflow === "ci" && pr) {
      fallbackChanges = { base: pr.base, head: pr.checkout ?? pr.head };
    } else if (
      workflow === "ci" &&
      eventName === "merge_group" &&
      event.merge_group
    ) {
      fallbackChanges = {
        base: event.merge_group.base_sha,
        head: event.merge_group.head_sha,
      };
    }
    if (
      workflow === "ci" &&
      ["pull_request", "merge_group"].includes(eventName) &&
      (!fallbackChanges?.base || !fallbackChanges.head)
    ) {
      throw new Error(
        "The event does not identify the base and checkout needed to check changed browser files.",
      );
    }
    // main's own run of a push. Not the release's call of these checks, which sees the push that
    // published it as its event too: `github.workflow` there is the caller's, Publish release.
    const mainPush =
      workflow === "ci" &&
      eventName === "push" &&
      process.env.GITHUB_REF === "refs/heads/main" &&
      process.env.WORKFLOW_NAME === "CI";
    // Desktop's own run of a push to main, not a call of desktop.yml from another workflow.
    const desktopMainPush =
      workflow === "desktop" &&
      eventName === "push" &&
      process.env.GITHUB_REF === "refs/heads/main" &&
      process.env.WORKFLOW_NAME === "Desktop";
    if (desktopMainPush) {
      decision = decideDesktopMainPush(
        releasePushViolations(event.before, process.env.GITHUB_SHA ?? ""),
      );
    } else if (mainPush) {
      const sha = process.env.GITHUB_SHA ?? "";
      decision = decideMainPush(
        queueRuns(repository, sha),
        sha,
        repository,
        pushedFiles(repository, event.before, sha),
        (run) => jobsOf(repository, run),
      );
    } else if (eventName === "merge_group" && event.merge_group) {
      decision = decideMergeGroup(
        workflow,
        pushedFiles(
          repository,
          event.merge_group.base_sha,
          event.merge_group.head_sha,
        ),
        // This repository's runs only: a fork's run never stands in for a merge group's.
        liveDeps(workflow, repository, Number(process.env.GITHUB_RUN_ID ?? 0), [
          repository,
        ]),
        {
          head: event.merge_group.head_sha,
          base: event.merge_group.base_sha,
          pr: queuedPull(repository, event.merge_group.head_ref),
        },
      );
    } else {
      decision = decide(
        workflow,
        pr,
        liveDeps(
          workflow,
          repository,
          Number(process.env.GITHUB_RUN_ID ?? 0),
          // This repository's runs, and the pull request's own when it comes from a fork, so one
          // fork's run never stands in for another's.
          [repository, pr?.headRepository ?? repository],
        ),
      );
    }
  } catch (error) {
    const why = `Could not decide, so everything runs: ${error instanceof Error ? error.message : String(error)}`;
    if (
      workflow === "ci" &&
      ["pull_request", "merge_group"].includes(eventName)
    ) {
      // Historical API evidence may fail while the event's local Git diff remains readable.
      // If that diff fails too, fail changes rather than claim fixed lists cover unknown files.
      if (!fallbackChanges) throw error;
      const local = liveDeps(
        workflow,
        repository,
        Number(process.env.GITHUB_RUN_ID ?? 0),
        [repository],
      );
      const { base, head } = fallbackChanges;
      decision = fullDecision(workflow, why, local, () =>
        local.diff(base, head),
      );
    } else {
      decision = everything(rulesOf(workflow), why);
    }
  }
  for (const [output, value] of Object.entries(decision.run)) {
    writeOutput(output, String(value));
  }
  writeOutput("queue_run", decision.queueRun?.html_url ?? "");
  writeOutput("changed_base", decision.changedBase ?? "");
  writeOutput("ignored_only", String(decision.ignoredOnly ?? false));
  writeOutput("tests", JSON.stringify(decision.tests));
  writeOutput("browser_tests", JSON.stringify(decision.browserTests));
  writeOutput("webkit_tests", JSON.stringify(decision.webkitTests));
  writeOutput(
    "desktop_browser_tests",
    JSON.stringify(decision.desktopBrowserTests),
  );
  for (const line of decision.reasons) console.log(line);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `### What this push runs\n\n${decision.reasons.map((line) => `- ${line}`).join("\n")}\n`,
    );
  }
}
