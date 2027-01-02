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
 * - Docs only. Nothing runs but the tests that read a changed document. CHANGELOG.md runs nothing at
 *   all, not even the tests that name it.
 * And code: the suite and the real-browser jobs run only the tests the pull request's own diff
 * reaches by the import graph (narrowPullRequest), as Google's TAP and Meta select tests before a
 * change lands.
 *
 * In all three, a test that lists a folder and does not declare which (`ci-reads`,
 * scripts/ci-affected.ts) runs whatever changed: nothing else can tell that it reads the change.
 *
 * A pull request merges once its own checks pass, with no merge queue, so main's own run of each push
 * is the first run of the merged tree and runs everything, and a red one is reverted
 * (main-red-revert.yml). So does every other event (the release's own call of CI, a schedule), a pull
 * request labelled `full-ci` or `release` (the release PR and the pins), and one whose own diff
 * changes a file on .github/ci-run-everything.json. Desktop's run of a release PR, and of a release
 * commit on main (decideDesktopMainPush), builds nothing: the signing runs build it.
 *
 * CHANGELOG.md is never a reason to run anything (isIgnored): the release writes it, and a change
 * to it is left out of every decision above.
 *
 * THE FIX FOR A RED MAIN RUNS WHAT IS RED (13 December 2026). A pull request labelled
 * `fixes-main-red` may merge while main is red (scripts/main-is-green.ts), but its fast path ran only
 * what its own diff reaches: a fix for a red end-to-end journey ran none of the journeys, and merged
 * unproven. So such a pull request reads main's newest finished push run of this workflow, and when it
 * is red, runs every job that failed there whole, never narrowed (redOutputs). A failed job no rule
 * names, or runs it cannot read, run everything. As Chromium's commit queue
 * (https://chromium.googlesource.com/chromium/src/+/HEAD/docs/infra/cq.md) and Mozilla's try server
 * (https://firefox-source-docs.mozilla.org/tools/try/selectors/again.html), read 13 December 2026,
 * run the failing builders and tasks on the fix before it lands.
 *
 * Usage, from the root of a checkout with the history (fetch-depth 0):
 *
 *   bun scripts/ci-changes.ts ci|desktop
 *
 * Env: GITHUB_EVENT_PATH, GITHUB_EVENT_NAME, GITHUB_REF, GITHUB_SHA, GITHUB_REPOSITORY,
 * GITHUB_RUN_ID and GH_TOKEN, as Actions sets them, and WORKFLOW_NAME (`github.workflow`).
 * CI_HISTORY_BUDGET_MS can shorten the 45000 ms historical-proof deadline (0..45000); each remote
 * history call is limited to the remaining time or 5000 ms, whichever is less. Writes one output per
 * job (`true` to run it) and the changed tests as JSON arrays to $GITHUB_OUTPUT, and what it decided
 * and why to $GITHUB_STEP_SUMMARY.
 */

import { randomBytes } from "node:crypto";
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  BROWSER_JOBS as BROWSER_JOB_IDS,
  type BrowserJob,
  browserJobOf,
  discoveryLine,
} from "./browser-files";
import {
  buildTestGraph,
  entryModules,
  type TestGraph,
  testHarness,
} from "./ci-affected";
import {
  attemptOrder,
  checkedAttempt,
  completeList,
  eventScope,
  exactPull,
  type Job,
  possiblePull,
  type Pull,
  type Run,
  sameAttempt,
  successfulJob,
  workflowPath,
} from "./ci-evidence";
import {
  lifecycle,
  metadataAttempt,
  predatesLifecycle,
  readyProof,
  requireLifecycle,
  validationOrigin,
} from "./ci-ready";
import { mainBatch, mainRuns } from "./ci-settle";
import { DESKTOP_CHECKS, desktopProof } from "./desktop-ci-jobs";
import { GH } from "./gh";
import {
  FIX_LABEL,
  type Run as MainRun,
  RED,
  verdicts,
  WATCHED,
} from "./main-is-green";
import { changedFiles } from "./release-candidate-check";
import { releaseFileViolations } from "./release-ci-gate";

/** How far back along the first parents a commit where a job passed is looked for. */
export const MAX_ANCESTORS = 50;

/** The number of shards ci.yml's `test` job runs the suite in. */
export const SHARDS = 3;

/**
 * The number of shards ci.yml's `app-browser-webkit` job runs its list in, per engine. Sized so no
 * shard runs past the 8-minute job budget by its engine's recorded durations
 * (scripts/browser-timings.ts, `shardBudgets`): with three, Chromium's shards took 9 to 10 minutes.
 */
export const WEBKIT_SHARDS = 8;

const matcher = (...patterns: string[]) => {
  const globs = patterns.map((pattern) => new Bun.Glob(pattern));
  return (path: string) => globs.some((glob) => glob.match(path));
};

/**
 * What CI never reacts to. CHANGELOG.md is written by the release from the notes in pull requests'
 * descriptions (scripts/release-notes.ts), never by hand, and no check runs because it changed: not
 * a job, not a test that names it, not in a pull request or anywhere else CI decides.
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

/** The images the release publishes from this tree, all built by ci.yml's `component dockerfiles`. */
export const PUBLISHED_IMAGES = JSON.parse(
  readFileSync(
    join(import.meta.dir, "..", ".github", "published-images.json"),
    "utf8",
  ),
) as string[];

/** The harnesses ci.yml's `python harnesses` job tests, side by side (its HARNESSES). */
export const PYTHON_HARNESSES = [
  "agent-crewai",
  "agent-claude-sdk",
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
    // of those changes. main runs it every time.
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
    checks: ["python harnesses", "compose config"],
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
    // .dockerignore), and `component list` reads every Dockerfile one level down. A pull request
    // reads this decision: it builds them when it changes what the images read, or when labelled
    // `full-ci`. main and the release's call always build them, to keep the images' build cache warm
    // (ci.yml).
    output: "components",
    checks: ["component list", "component dockerfiles"],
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
          // The script that builds them.
          "scripts/component-dockerfiles.sh",
        )(path)) ||
      ciInputs(path),
  },
  {
    // release-policy.json, checked against the databases the releases it upgrades from left
    // (scripts/release-manifest.ts --validate-policy --before-publish). Before, only publishing
    // checked it, so 1.2.16's starting database, written on its own pull request, first failed at
    // the publish. Everything that check reads: the policy and its schema, the script, the backend
    // tag whose release files it reads, and how those are fetched and verified.
    output: "release_policy",
    // Steps of `API spec` (ci.yml), which runs whenever this does: no job of their own, with a pull
    // request's job count at its budget.
    checks: ["API spec"],
    reads: (path) => RELEASE_POLICY_INPUTS(path) || ciInputs(path),
  },
];

/** What the release policy check reads (the `release_policy` rule). */
export const RELEASE_POLICY_INPUTS = matcher(
  "release-policy.json",
  "shared/release-policy.schema.json",
  "shared/release-manifest.ts",
  "scripts/release-manifest.ts",
  "scripts/release-files.sh",
  "scripts/retry.sh",
  "backend-images.env",
  "docs/cosign.pub",
);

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
    checks: DESKTOP_CHECKS.core,
    reads: (path) =>
      (!isDocs(path) && matcher("desktop/src-tauri/**")(path)) ||
      desktopInputs(path),
  },
  {
    output: "app",
    // The builds, and the Docker regression tests desktop.yml runs beside them on the same gate.
    checks: DESKTOP_CHECKS.app,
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
  /**
   * The test harness (scripts/ci-affected.ts, testHarness): the preloads and the scripts that run
   * and select the tests, with every module they import. A pull request changing one runs
   * everything, as for a file on .github/ci-run-everything.json.
   */
  harness?: () => ReadonlySet<string>;
  /**
   * The jobs that failed in main's newest finished push run of this workflow, by name, when that run
   * is red; undefined when main is green there. Throws when GitHub cannot say. Read only for a pull
   * request labelled `fixes-main-red` (redOutputs).
   */
  mainRed?: () => string[] | undefined;
};

/**
 * What a pull request labelled `fixes-main-red` must run whole of the jobs that failed on main: the
 * rules whose checks name them, and the failed jobs no rule names (`verify`, which fails because
 * another did, left out). Any of the latter, and everything runs.
 */
export function redOutputs(
  workflow: Workflow,
  failed: string[],
): { outputs: string[]; unanswered: string[] } {
  const rules = rulesOf(workflow);
  const named = failed.filter((name) => name !== "verify");
  return {
    outputs: rules
      .filter((rule) => rule.checks.some((check) => named.includes(check)))
      .map((rule) => rule.output),
    unanswered: named.filter(
      (name) => !rules.some((rule) => rule.checks.includes(name)),
    ),
  };
}

/** The scripts that select, run and count the tests in CI (ci.yml's changes, test and changed-tests). */
export const CI_TEST_ENTRIES = [
  "scripts/ci-changes.ts",
  "scripts/ci-run-tests.ts",
  "scripts/test-ci.ts",
  "scripts/test-ci-aggregate.ts",
];

/** Every bunfig.toml the suite's runs read: the root's, and each one `bun test` is run beside. */
export const BUNFIGS = [
  "bunfig.toml",
  "app/bunfig.toml",
  "desktop/bunfig.toml",
  "extension/bunfig.toml",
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
   * The outputs that run because no passing commit could be compared with (none in reach, or the
   * history unreadable), rather than because something they read changed. The fast path never
   * narrows these: what cannot be read is run whole.
   */
  unproven?: Set<string>;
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

/**
 * The labels that run the cross-browser list in WebKit on a pull request too. Without one, a pull
 * request runs it in Chromium only, with the WebKit smoke (ci.yml), and each changed test that asks
 * for WebKit in WebKit as well (`tests (changed files)`); main, the release's checks and a run by
 * hand run both engines. Of 140 sampled runs, 10 went red in WebKit alone, and none of those was a
 * bug Chromium could not have shown: a test left behind by its change, a clock-dependent layout
 * that failed in Chromium too on main, a timing bound, and WebKit's renderer memory over a long
 * turn (#3756, which also added a Chromium check for the same cause). That last is what the smoke
 * keeps on every pull request.
 */
export const WEBKIT_LABELS = ["webkit", "full-ci", "release"];

/** The engines the cross-browser list runs in for this push: `pr` undefined is any other event. */
export function browserEngines(pr: PullRequest | undefined): string[] {
  return !pr || pr.labels.some((label) => WEBKIT_LABELS.includes(label))
    ? ["Chromium", "WebKit"]
    : ["Chromium"];
}

/**
 * The rules, with the cross-browser list's checks narrowed to the engines this push runs: a pull
 * request's Chromium-only pass counts for its next push, and main's pass of both engines still
 * counts for any pull request.
 */
function withEngines(rules: Rule[], engines: string[]): Rule[] {
  return rules.map((rule) =>
    rule.output === "app_browser_webkit"
      ? {
          ...rule,
          checks: rule.checks.filter((check) =>
            engines.some((engine) =>
              check.startsWith(`app (real browser, ${engine}) `),
            ),
          ),
        }
      : rule,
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

/**
 * Full fixed-list jobs still need the browser files changed outside those lists. No history read.
 * `engines` are the cross-browser list's (browserEngines): without WebKit, a changed test that asks
 * for it still runs there, in `tests (changed files)`.
 */
function fullDecision(
  workflow: Workflow,
  why: string,
  deps: Pick<Deps, "read" | "mentions">,
  currentChanges: () => Change[],
  engines: string[] = ["Chromium", "WebKit"],
): Decision {
  const decision = everything(rulesOf(workflow), why);
  if (workflow === "ci") {
    decideSuite(
      decision,
      undefined,
      () => undefined,
      deps,
      currentChanges,
      engines.includes("WebKit"),
    );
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

  // The fix for a red main: the jobs that failed there run whole, below; what cannot be matched or
  // read runs everything.
  let red: string[] = [];
  if (pr.labels.includes(FIX_LABEL) && deps.mainRed) {
    let failed: string[] | undefined;
    try {
      failed = deps.mainRed();
    } catch (error) {
      return fullDecision(
        workflow,
        `Labelled ${FIX_LABEL}, and main's runs could not be read (${error instanceof Error ? error.message : String(error)}): everything runs.`,
        deps,
        () => deps.diff(pr.base, pr.checkout ?? pr.head),
      );
    }
    if (failed) {
      const { outputs, unanswered } = redOutputs(workflow, failed);
      if (unanswered.length > 0 || outputs.length === 0)
        return fullDecision(
          workflow,
          `Labelled ${FIX_LABEL}, and main is red with ${unanswered.length ? `jobs no rule names (${unanswered.join(", ")})` : "no failed job named"}: everything runs.`,
          deps,
          () => deps.diff(pr.base, pr.checkout ?? pr.head),
        );
      red = outputs;
    }
  }

  const checkout = workflow === "ci" ? (pr.checkout ?? pr.head) : pr.head;
  if (workflow === "ci") {
    // The release PR and every other PR labelled `release` (a pin of the release policy or the
    // backend images) run the whole suite: what they pin is what the release ships.
    if (pr.labels.includes("release")) {
      return fullDecision(
        workflow,
        "A release or pin PR (labelled release): everything runs.",
        deps,
        () => deps.diff(pr.base, checkout),
      );
    }
    // A pull request whose own diff changes a file every test or job reads however it is imported
    // (.github/ci-run-everything.json) runs everything, as main does.
    const harness = deps.harness?.() ?? new Set<string>();
    const shared = deps
      .diff(pr.base, checkout)
      .find(
        (change) =>
          isCode(change.path) &&
          (runsEverything(change.path) || harness.has(change.path)),
      );
    if (shared) {
      return fullDecision(
        workflow,
        `${shared.path} is ${harness.has(shared.path) ? "part of the test harness (a preload, or what runs the tests, or a module one imports)" : "on .github/ci-run-everything.json"}: everything runs.`,
        deps,
        () => deps.diff(pr.base, checkout),
        browserEngines(pr),
      );
    }
  }

  if (releaseShaped(pr)) {
    let violations: string[];
    try {
      violations = deps.releaseViolations(pr.base, pr.head);
    } catch (error) {
      violations = [`its diff could not be read: ${String(error)}`];
    }
    if (violations.length === 0) {
      return releaseDecision(rules);
    }
    // A release PR that changes more than the release files is checked like any other PR.
  }

  const histories = [deps.ancestors(checkout)];
  if (workflow === "ci" && checkout !== pr.head)
    histories.push(deps.ancestors(pr.head));
  const decision = decideFrom(
    workflow,
    checkout,
    histories,
    deps,
    () => deps.diff(pr.base, checkout),
    workflow === "ci" ? browserEngines(pr) : undefined,
  );
  // Each job that failed on main runs, and runs whole: the fast path never narrows an unproven job.
  for (const output of red) {
    decision.run[output] = true;
    decision.unproven = new Set([...(decision.unproven ?? []), output]);
    decision.reasons.push(
      `${output}: failed in main's newest run, and this pull request is labelled ${FIX_LABEL}, so it runs whole.`,
    );
  }
  if (workflow === "ci") {
    narrowPullRequest(
      decision,
      pr.base,
      () => deps.diff(pr.base, checkout),
      deps,
      pr.labels.includes("webkit"),
    );
  }
  return decision;
}

/**
 * The one list of what a pull request cannot narrow (.github/ci-run-everything.json): what every
 * test or build reads however it is imported (installs, compiler, runner and lint configuration, the
 * stylesheets every page is drawn with, the test runner's preloads and support, the scripts that
 * select and run the tests), how CI itself runs (.github/**), and the release pins. A pull request
 * whose own diff changes one runs everything, as main's push does. scripts/ci-run-everything.test.ts
 * holds every configuration file in the tree to being on it or excluded with a reason.
 */
export const RUN_EVERYTHING = JSON.parse(
  readFileSync(
    join(import.meta.dir, "..", ".github", "ci-run-everything.json"),
    "utf8",
  ),
) as { runEverything: string[]; notRunEverything: Record<string, string> };

export const runsEverything = matcher(...RUN_EVERYTHING.runEverything);

/** A file a test imports, the module graph's kind; anything else a test can only name. */
const isModule = (path: string) => /\.(?:[cm]?[jt]sx?)$/.test(path);

/**
 * What a narrowed pull request may run in `tests (changed files)`, by the files' recorded durations
 * one after another (scripts/test-timings.json, scripts/browser-timings/). The suite's files there run
 * side by side on 16 cores (scripts/ci-run-tests.ts, suiteParallel), so up to one shard's share of
 * the whole suite (about 2,500 s over 5 shards) finishes no later than the sharded run; more, and
 * the shards are the faster way, so they run instead. The browser files there run side by side as a
 * shard runs them (scripts/ci-run-tests.ts, browserParallel), where a shard's recorded file-minutes
 * pass about six to a minute (scripts/browser-timings.ts, RECORDED_MINUTES_PER_MINUTE): 720 s of
 * them is about two minutes, under one shard's test step. One after another, as they ran before,
 * the budget was 300 s and took five.
 */
export const NARROW_BUDGET_MS = { suite: 480_000, browser: 720_000 };

/** A test's recorded duration when it has none: a new file. */
const UNKNOWN_MS = { suite: 2_000, browser: 30_000 };

/** The test `startup (...)` runs on macOS and Windows. */
const STARTUP_TEST = "app/tests/build-cache.test.ts";

/**
 * The fast path of a pull request: the suite, the real-browser jobs and `startup` run only the test
 * files the pull request's own changes can reach, in `tests (changed files)`, as `bun test --changed`
 * and Playwright's `--only-changed` select them, by the module graph (scripts/ci-affected.ts). This
 * is presubmit as Google's TAP and Meta run it: main's push runs everything after the merge, and a
 * red main is reverted (main-red-revert.yml). main and the release's call never narrow.
 *
 * Each of the three narrows on its own, and only when every file it reads that the pull request
 * changed is answered: a module some test reaches by an import or a fixture it bundles, or another
 * file a test names by its path or its name. A job runs whole when the pull request changes a file
 * on .github/ci-run-everything.json (runsEverything; decide runs everything first), removes a test,
 * or reaches more tests than `tests (changed files)` finishes sooner than the sharded job
 * (NARROW_BUDGET_MS). A module no test reaches but the app loads runs the real-browser jobs and
 * `startup` whole, the jobs that load the whole app.
 */
export function narrowPullRequest(
  decision: Decision,
  base: string,
  changes: () => Change[],
  deps: Pick<Deps, "graph" | "mentions" | "read" | "harness">,
  wholeCrossBrowser = false,
) {
  const { run, reasons } = decision;
  // Only a job that runs because something it reads changed: one with no passing commit to compare
  // with (or history that could not be read) runs whole, as it always has.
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
    // The pull request's own changes, and nothing main took on: main's own push runs everything on
    // each commit it takes, and a red one is reverted (main-red-revert.yml), as Google's TAP
    // splits presubmit (what the change reaches) from post-submit (everything, with the culprit
    // rolled back). Before, a CI-only change main took without the suite passing on it yet (any
    // workflow edit) made every pull request opened in that window run the whole suite.
    changed = changes().filter(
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
  const harness = deps.harness?.() ?? new Set<string>();
  const blocker = code.find(
    (change) =>
      unusualPath(change.path) ||
      runsEverything(change.path) ||
      harness.has(change.path),
  );
  if (blocker) {
    return whole(
      `${blocker.path} is shared infrastructure: each job runs whole.`,
    );
  }
  const selected = new Set<string>();
  /** A changed module only the whole app reaches: the real-browser jobs and `startup` run whole. */
  let appWhole: string | undefined;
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
    // A module no test reaches but a page loads is tested only by what loads the whole app: the
    // real-browser jobs and `startup`, which then run whole. No suite test imports or names it, so
    // the suite's selection is unchanged by it. One no page loads either (the phone app's screens,
    // which `native types` checks) no test here reads.
    if (reached.length === 0 && isModule(path) && graph.reachesEntry(path)) {
      appWhole ??= path;
    }
    for (const test of reached) selected.add(test);
    for (const test of graph.testsReachingByImports(path)) byImports.add(test);
  }
  // A changed test or doc, and a removed file, is read by tests too: a guard over the tests names
  // them or lists their folder. OpenBot #4732 (1 January 2027) changed a browser test, was green, and
  // turned main red on a guard that names that test, since only changed code was looked up here.
  for (const { path } of changed) {
    for (const test of graph.testsReaching(path))
      if (isBunTest(test)) selected.add(test);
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
      // The folder readers run beside what the changes reach, and count for nothing in the budget
      // above: it weighs the change against the sharded run, and they are the same for every change.
      const readers = folderReaders(graph, deps).filter(
        (file) => !selected.has(file),
      );
      lists.tests.push(...unit, ...readers);
      // `tests (changed files)` runs Bun's own `bun test --changed=<base>` for the import graph, then
      // the files only the additions reach (scripts/ci-run-tests.ts).
      decision.changedBase = base;
      const added = unit.filter((file) => !byImports.has(file)).sort();
      reasons.push(
        `Fast path: the suite runs only the ${unit.length} files the changes reach, in tests (changed files): ${unit.length - added.length} by Bun's import graph (bun test --changed), ${added.length} only by what it cannot see${added.length ? `: ${added.join(", ")}` : ""}.`,
        `Fast path: ${readers.length} more tests list a folder without saying which, so they run for any change.`,
      );
    }
  }

  if (browser) {
    const webkitList = fullBrowserFiles(deps, ["app-browser-webkit"]);
    // decideSuite left the changed browser tests (and those naming a changed test or doc) to the
    // full jobs it saw running; turned off here, those jobs no longer run them, so they run here.
    // Before, a pull request that only added a browser test while main's workflow change had not
    // passed yet ran it nowhere in a browser (#3661).
    const picked = [
      ...new Set([
        ...files.filter(isBrowser),
        ...testsNamedBy(changed, deps, true).filter(isBrowser),
      ]),
    ];
    const chromium = timings("scripts/browser-timings/chromium.json");
    const webkit = timings("scripts/browser-timings/webkit.json");
    const ms = picked.reduce(
      (sum, file) =>
        sum +
        (chromium[file] ?? UNKNOWN_MS.browser) +
        (webkitList.has(file) ? (webkit[file] ?? UNKNOWN_MS.browser) : 0),
      0,
    );
    if (appWhole) {
      reasons.push(
        `Fast path: the real-browser jobs run whole, ${appWhole} is a module no test reaches but the app loads.`,
      );
    } else if (!webkitList.known) {
      reasons.push(
        "Fast path: the real-browser jobs run whole, their WebKit list could not be read.",
      );
    } else if (ms > NARROW_BUDGET_MS.browser) {
      reasons.push(
        `Fast path: the real-browser jobs run whole, their ${picked.length} reached files take ${Math.round(ms / 1000)} s.`,
      );
    } else if (wholeCrossBrowser && run.app_browser_webkit === true) {
      // Labelled webkit: the cross-browser list runs whole, in both engines, and covers its own
      // files; only the Chromium list narrows.
      run.app_browser = false;
      const rest = picked.filter((file) => !webkitList.has(file));
      lists.browser.push(...rest);
      reasons.push(
        `Fast path: the cross-browser list runs whole (labelled webkit); the Chromium list runs only the ${rest.length} files the changes reach, in tests (changed files).`,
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

  if (startup && !appWhole && !selected.has(STARTUP_TEST)) {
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
  engines: string[] = ["Chromium", "WebKit"],
): Decision {
  const webkit = engines.includes("WebKit");
  const rules = withEngines(rulesOf(workflow), engines);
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
  const decision: Decision = {
    run,
    tests: [],
    browserTests: [],
    webkitTests: [],
    desktopBrowserTests: [],
    reasons,
    unproven,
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
    // runs too, so the changed test still runs in WebKit. On a pull request whose list runs in
    // Chromium only, the changed test runs in `tests (changed files)`, in WebKit as well.
    if (webkit && run.app_browser && run.app_browser_webkit === false) {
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
      // Each rule as this push decides it: the cross-browser list's checks in its engines.
      (rule) =>
        changesFor(rules.find((own) => own.output === rule.output) ?? rule),
      deps,
      currentChanges,
      webkit,
    );
  }
  return decision;
}

/**
 * The test files `changes` owe a run: each changed test, and each test that names a changed file
 * by its path or its name. With `testsAndDocsOnly`, only changed tests and docs are named, for a job
 * that runs whole and so answers a change to code itself.
 */
function testsNamedBy(
  changes: Change[],
  deps: Pick<Deps, "mentions">,
  testsAndDocsOnly: boolean,
): string[] {
  const named = changes
    .filter(
      (change) =>
        !manualOnly(change.path) &&
        (!testsAndDocsOnly || isTestFile(change.path) || isDocs(change.path)),
    )
    .map((change) => change.path);
  return [
    ...changes
      .filter((change) => !change.deleted && isBunTest(change.path))
      .map((change) => change.path),
    ...deps.mentions(named),
  ].filter(isBunTest);
}

/**
 * The suite's tests that list a folder and do not declare which (TestGraph.folderReaders). A
 * real-browser test is left to what its own imports and names reach: it lists the app's source for
 * the styles it draws with, and every one of them on every pull request is the whole browser run.
 */
const folderReaders = (graph: TestGraph, deps: Pick<Deps, "read">) =>
  graph.folderReaders.filter(
    (file) => isBunTest(file) && !isBrowserTest(file, deps),
  );

/** The suite, and the test files that run on their own when it does not. */
function decideSuite(
  decision: Decision,
  suiteChanges: Change[] | undefined,
  changesFor: (rule: Rule) => Change[] | undefined,
  deps: Pick<Deps, "read" | "mentions" | "graph">,
  currentChanges?: () => Change[],
  webkitRuns = true,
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
  /*
   * THE PULL REQUEST'S OWN CHANGES, AND NOTHING MAIN TOOK ON, CHOOSE THE TESTS IT RUNS ON ITS OWN.
   *
   * What changed since a job last passed reaches back to that passing commit. When the pull request
   * has merged main in since, that is everything main took on in between, not this pull request's
   * work: OpenBot #4096 merged a busy main in and got 230 browser tests in `tests (changed files)`,
   * past its 25-minute limit, and a rerun did the same. Main's own push runs every job on each
   * commit it takes (narrowPullRequest says why). So a test is owed here only for a file this pull
   * request itself changed: its diff against where it left main (the event's base to the merge CI
   * checks out, which is GitHub's own "Files changed", three dots from the merge base). Without that
   * diff (fullDecision's callers always have it), the changes stand as they are.
   */
  let current: Change[] | undefined;
  const ownChanges = () =>
    (current ??= currentChanges?.().filter(
      (change) => !isIgnored(change.path),
    ));
  let ownPaths: Set<string> | undefined;
  const ownOnly = (changes: Change[]) => {
    if (!currentChanges) return changes;
    ownPaths ??= new Set((ownChanges() ?? []).map((change) => change.path));
    const paths = ownPaths;
    return changes.filter((change) => paths.has(change.path));
  };
  const add = (
    changes: Change[] | undefined,
    browser: boolean,
    fullJob = false,
    forceWebKit = false,
    covered?: { has: (file: string) => boolean },
  ) => {
    if (!changes) return;
    for (const file of testsNamedBy(ownOnly(changes), deps, fullJob)) {
      if (isBrowserTest(file, deps) === browser && !covered?.has(file)) {
        candidates.add(file);
        if (forceWebKit && !file.startsWith("desktop/")) webkit.add(file);
      }
    }
  };
  if (!run.suite) {
    add(suiteChanges, false);
    // And each test that reads a changed test or doc from disk, as for changed code
    // (narrowPullRequest). Where the graph cannot be read, the suite runs whole.
    const own = ownOnly(suiteChanges ?? []).filter(
      (change) => !manualOnly(change.path),
    );
    try {
      const graph = own.length > 0 ? deps.graph?.() : undefined;
      if (graph) {
        for (const file of [
          ...folderReaders(graph, deps),
          ...own.flatMap((change) => graph.testsReaching(change.path)),
        ])
          if (isBunTest(file) && !isBrowserTest(file, deps))
            candidates.add(file);
      }
    } catch (error) {
      run.suite = true;
      reasons.push(
        `suite: runs, the module graph could not be read: ${String(error)}.`,
      );
    }
  }
  // A job that runs its full list covers the changed files in that list, whichever rule's changes
  // name them: running them again in `tests (changed files)` repeats work (the desktop setup
  // window's file alone is 12 minutes).
  const runningJobs = Object.entries(BROWSER_JOBS)
    .filter(([output]) => run[output])
    .flatMap(([, jobs]) => jobs);
  // A file that asks for WebKit is covered only where its list runs in WebKit too: not on a pull
  // request without a WebKit label (browserEngines), where it runs in `tests (changed files)`.
  const asksForWebKit = (file: string) =>
    deps.read(file)?.includes("OPENBOT_APP_ENGINES") ?? false;
  const inEveryEngine = (covered: { has: (file: string) => boolean }) => ({
    has: (file: string) =>
      covered.has(file) && (webkitRuns || !asksForWebKit(file)),
  });
  const coveredByRunning = inEveryEngine(
    runningJobs.length > 0
      ? fullBrowserFiles(deps, runningJobs)
      : new Set<string>(),
  );
  for (const output of ["app_browser", "app_browser_webkit"]) {
    // Without a historical pass, full jobs still cannot cover edited files outside their lists.
    // Only then fall back to this PR's diff; an old PR edit may already have passed later.
    let changes = changesFor(
      CI_RULES.find((rule) => rule.output === output) as Rule,
    );
    if (!changes) changes = ownChanges();
    add(
      changes,
      true,
      run[output],
      output === "app_browser_webkit",
      coveredByRunning,
    );
  }
  // Passing fixed lists prove nothing about files outside them, even when an older passing tree
  // is restored exactly. Keep those files owed by this PR's own diff until they join a list.
  add(ownChanges(), true, true, true, inEveryEngine(fullBrowserFiles(deps)));

  // A changed file in the cross-browser list runs there, in each engine it asks for, when that job
  // runs; running it again in `tests (changed files)` repeats work. When the list runs in Chromium
  // only (a pull request without a WebKit label), a changed file that asks for WebKit still runs
  // here, in WebKit too.
  const coveredByCrossBrowser = run.app_browser_webkit
    ? fullBrowserFiles(deps, ["app-browser-webkit", "app-browser-soak"])
    : new Set<string>();
  Object.assign(
    decision,
    byEngine(
      [...candidates].filter(
        (file) =>
          file.startsWith("desktop/") ||
          !coveredByCrossBrowser.has(file) ||
          !isBrowserTest(file, deps) ||
          (!webkitRuns && asksForWebKit(file)),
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
  app_browser_webkit: ["app-browser-webkit", "app-browser-soak"],
};

/** Whether a full browser job runs a file, by its path from the repository root. */
type BrowserCoverage = {
  has: (file: string) => boolean;
  /** False when no job's list could be read: then nothing is proven covered. */
  known: boolean;
};

/**
 * Only full lists in the current browser jobs prove file coverage: a literal array, or the one
 * discovery line (scripts/browser-files.ts, discoveryLine), whose files are worked out here with the
 * same function on this checkout, the tree the job runs. Unknown is no proof.
 */
function fullBrowserFiles(
  deps: Pick<Deps, "read">,
  jobs: readonly string[] = BROWSER_JOB_IDS,
): BrowserCoverage {
  const files = new Set<string>();
  const discovered = new Set<string>();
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
          steps?: {
            run?: string;
            if?: unknown;
            "working-directory"?: unknown;
          }[];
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
        // skipped job never passed, so it proves nothing either way. Main's push may wait for its
        // batch in `settle` first (scripts/ci-settle.ts), which changes when the job starts, never
        // what runs. It also waits for `format, lint, types` and is skipped when that fails, as the
        // whole run is then red: that too changes when it starts, never what a passing run ran.
        [
          "needs.changes.outputs.app_browser_webkit == 'true'",
          "needs.changes.outputs.app_browser_webkit == 'true' && needs.changes.outputs.draft != 'true'",
          "needs.changes.outputs.app_browser_webkit == 'true' && needs.changes.outputs.draft != 'true' && !cancelled() && needs.changes.result == 'success' && (needs.settle.result == 'success' || needs.settle.result == 'skipped')",
          "needs.changes.outputs.app_browser_webkit == 'true' && needs.changes.outputs.draft != 'true' && !cancelled() && needs.changes.result == 'success' && (needs.settle.result == 'success' || needs.settle.result == 'skipped') && (needs.static.result == 'success' || needs.static.result == 'skipped')",
        ].includes(String(job.if)) &&
        JSON.stringify(Object.keys(matrix ?? {}).sort()) ===
          '["engine","shard"]' &&
        // Both engines, or the engines `changes` gives this push (browserEngines): Chromium always.
        (JSON.stringify(matrix?.engine) === '["Chromium","WebKit"]' ||
          matrix?.engine ===
            ["$", "{{ fromJSON(needs.changes.outputs.browser_engines) }}"].join(
              "",
            )) &&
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
                  // A file's tests side by side change how long it takes, never which files run.
                  flag === "--concurrent" ||
                  /^--max-concurrency=(?:[1-9]\d*|"\$[A-Z_][A-Z0-9_]*")$/.test(
                    flag,
                  ) ||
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
        const assignments = (
          run.match(/^[ \t]*files(?:\+|\[[^\]]+\])?=/gm) ?? []
        ).length;
        const reads = run
          .split("\n")
          .map((line) => line.trim())
          .filter((line) => /\b(?:mapfile|readarray|unset)\b/.test(line));
        // Read from the tree, by exactly the job's own discovery line from the repository root.
        if (
          assignments === 0 &&
          reads.length === 1 &&
          (BROWSER_JOB_IDS as readonly string[]).includes(id) &&
          reads[0] === discoveryLine(id as BrowserJob) &&
          step["working-directory"] === undefined
        ) {
          discovered.add(id);
          continue;
        }
        if (assignments !== 1 || reads.length > 0) continue;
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
    return {
      has: (file) =>
        files.has(file) ||
        (discovered.size > 0 &&
          discovered.has(browserJobOf(file, deps.read) ?? "")),
      known: files.size > 0 || discovered.size > 0,
    };
  } catch {
    // An unreadable or unrecognised manifest must leave every changed browser file owed.
    return { has: () => false, known: false };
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

function releaseDecision(rules: Rule[]): Decision {
  const run: Record<string, boolean> = { partial: false };
  for (const rule of rules) run[rule.output] = false;
  const decision: Decision = {
    run,
    tests: [],
    browserTests: [],
    webkitTests: [],
    desktopBrowserTests: [],
    reasons: [
      "A release PR changing only the release files: Desktop builds nothing here; the release's signing runs build, test and sign its installers.",
    ],
  };
  return decision;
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

function describe(changes: Change[]): string {
  const shown = changes.slice(0, 5).map((change) => change.path);
  return changes.length > 5
    ? `${shown.join(", ")} and ${changes.length - 5} more`
    : shown.join(", ");
}

// ---------------------------------------------------------------------------------------------
// Running it in Actions.

/**
 * Where the pull request's own diff starts: main as it stood in the merge CI checks out, the merge's
 * first parent, so the diff to the merge is exactly what the pull request adds to it. That is
 * GitHub's own "Files changed", the three-dot diff from the merge base
 * (docs.github.com, "About comparing branches in pull requests"). The event's `base.sha` is not: it
 * can be a main commit older than the one GitHub merged with, and the diff from it to the merge then
 * holds everything main took on in between as if this pull request had changed it. Anything but a
 * merge of the pull request's head keeps the event's base.
 */
export function ownBase(
  eventBase: string,
  checkout: string | undefined,
  head: string,
  parentsOf: (sha: string) => string[],
): string {
  if (!checkout || checkout === head) return eventBase;
  const parents = parentsOf(checkout);
  return parents.length === 2 && parents[1] === head && parents[0]
    ? parents[0]
    : eventBase;
}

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

type ApiJob = Job;
export const TESTED_CHECKOUT_STEP = "Tested checkout";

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
    ["push", "schedule", "workflow_dispatch"].includes(event)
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
  // The clock starts at the first remote command, so the local work before it (the pull request's
  // own diff, the test harness) never spends the remote history's time.
  let deadline: number | undefined;
  const remaining = () => {
    const now = performance.now();
    if (deadline === undefined) deadline = now + budgetMs;
    return Math.max(0, Math.floor(deadline - now));
  };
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
  /**
   * GitHub's merge commit a pull request's CI run checked out: no run is ever listed under it (a
   * pull request's runs are listed under its head, a push's under the branch's tip), so its
   * listing, a REST request every pull request run made, is never made.
   */
  merge?: string,
  pull?: Pull,
): Deps {
  const { remaining, run: historyCommand } = historyCommands(45_000);
  const browserChecks = new Set(
    CI_RULES.filter((rule) =>
      ["app_browser", "app_browser_webkit"].includes(rule.output),
    ).flatMap((rule) => rule.checks),
  );
  let harness: Set<string> | undefined;
  let graph: TestGraph | undefined;
  const records = new Map<string, Map<string, Set<string>>>();
  let history: ReturnType<typeof lifecycle> | undefined;
  const get = <T>(endpoint: string): T =>
    JSON.parse(historyCommand([...GH, "api", endpoint])) as T;
  const recordsAt = (sha: string): Map<string, Set<string>> => {
    const cached = records.get(sha);
    if (cached) return cached;
    const trees = new Map<string, Set<string>>();
    records.set(sha, trees);
    if (sha === merge || remaining() <= 0) return trees;
    try {
      const endpoint = `repos/${repository}/actions/runs?head_sha=${sha}&per_page=100`;
      const candidates = () => {
        const page = get<{ workflow_runs: Run[]; total_count: number }>(
          endpoint,
        );
        return attemptOrder(
          completeList(
            page.workflow_runs,
            page.total_count,
            "historical run list",
          ).filter(
            (run) =>
              workflowPath(run) === WORKFLOW_PATH[workflow] &&
              run.id !== currentRun &&
              ((pull && !pull.draft && possiblePull(pull, run, sha)) ||
                (run.event === "push" &&
                  run.head_repository?.full_name === repository &&
                  run.head_branch ===
                    (pull?.base.ref ??
                      (process.env.GITHUB_REF ?? "").replace(
                        /^refs\/heads\//,
                        "",
                      )))),
          ),
        );
      };
      const checked = new Map<string, Job[]>();
      const latest = (runs: Run[]) => {
        for (const run of runs) {
          if (run.head_sha !== sha)
            throw new Error(
              "Historical run does not match the queried commit.",
            );
          if (
            !Number.isSafeInteger(run.workflow_id) ||
            (run.workflow_id ?? 0) < 1
          )
            throw new Error("Historical workflow identity is incomplete.");
          const key = `${run.id}/${run.run_attempt}`;
          const jobs =
            checked.get(key) ??
            checkedAttempt(
              run,
              get(
                `repos/${repository}/actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`,
              ),
            );
          if (run.status === "completed") checked.set(key, jobs);
          const event =
            pull && run.event === "pull_request"
              ? eventScope(run, jobs, pull)
              : undefined;
          if (metadataAttempt(jobs, false, run) || event?.kind === "draft")
            continue;
          if (pull && run.event === "pull_request") {
            history ??= lifecycle(
              `repos/${repository}/issues/${pull.number}/timeline`,
              get,
            );
            if (
              predatesLifecycle(history, run.created_at) ||
              (event &&
                predatesLifecycle(
                  history,
                  validationOrigin(run, event.updatedAt),
                ))
            )
              continue;
          }
          return { run, jobs };
        }
      };
      const evidence = latest(candidates());
      if (
        evidence?.run.status !== "completed" ||
        evidence.run.conclusion !== "success"
      )
        return trees;
      const { run, jobs } = evidence;
      let tree = testedCheckout(workflow, sha, run.event);
      if (run.event !== "pull_request" && !tree) return trees;
      let selected: string[] | undefined;
      if (run.event === "pull_request") {
        if (!pull || !exactPull(pull, run, sha)) return trees;
        const proof =
          workflow === "ci"
            ? readyProof(
                run,
                jobs,
                pull,
                pull.head.repo.full_name === repository,
              )
            : desktopProof(run, jobs, pull);
        history ??= lifecycle(
          `repos/${repository}/issues/${pull.number}/timeline`,
          get,
        );
        requireLifecycle(
          validationOrigin(run, proof.updatedAt),
          history,
          proof.action,
        );
        tree = proof.checkout;
        selected = proof.selected;
        if (workflow === "ci") {
          const present = () => {
            try {
              exec(["git", "cat-file", "-e", `${tree}^{commit}`]);
              return true;
            } catch {
              return false;
            }
          };
          if (!present()) {
            // not a download: this optional Git probe has a five-second limit within the history time budget.
            historyCommand(["git", "fetch", "--no-tags", "origin", tree]);
          }
          if (!present()) return trees;
          const [, , head, extra] = exec([
            "git",
            "rev-list",
            "--parents",
            "-n",
            "1",
            tree,
          ])
            .trim()
            .split(" ");
          if (head !== sha || extra) return trees;
        }
      }
      if (!tree) return trees;
      const fresh = get<Run>(`repos/${repository}/actions/runs/${run.id}`);
      const current = latest(candidates())?.run;
      if (!current || !sameAttempt(run, fresh) || !sameAttempt(run, current))
        return trees;
      const partial = jobs.find((job) => job.name === "tests (changed files)");
      const browserCovered =
        workflow !== "ci" ||
        ((run.event === "pull_request" || run.head_branch === "main") &&
          (partial?.conclusion === "success" ||
            partial?.conclusion === "skipped"));
      const names = new Set(
        (selected ?? jobs.map((job) => job.name)).filter(
          (name) =>
            successfulJob(jobs, name) &&
            (browserCovered || !browserChecks.has(name)),
        ),
      );
      trees.set(tree, names);
    } catch (error) {
      // History is an optimization. Incomplete, conflicting or unavailable proof runs the checks.
      console.log(
        `Historical validation unavailable for ${sha}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    return trees;
  };
  return {
    mainRed: () => {
      const file = WORKFLOW_PATH[workflow].split("/").at(-1) ?? "";
      const watched = WATCHED.filter((entry) => entry.file === file);
      const runs = (
        JSON.parse(
          exec([
            ...GH,
            "api",
            `repos/${repository}/actions/workflows/${file}/runs?branch=main&event=push&status=completed&per_page=20`,
          ]),
        ) as { workflow_runs: MainRun[] }
      ).workflow_runs.map((run) => ({ ...run, path: WORKFLOW_PATH[workflow] }));
      const run = verdicts(runs, watched).get(file);
      if (!run || !RED.has(run.conclusion ?? "")) return undefined;
      const pages = JSON.parse(
        exec([
          ...GH,
          "api",
          "--paginate",
          "--slurp",
          `repos/${repository}/actions/runs/${run.id}/jobs?filter=latest&per_page=100`,
        ]),
      ) as { jobs: ApiJob[] }[];
      return pages
        .flatMap((page) => page.jobs)
        .filter(
          (job) =>
            job.conclusion === "failure" || job.conclusion === "timed_out",
        )
        .map((job) => job.name);
    },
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
      if (graph) return graph;
      // ci-reads: none (the checkout this run decides for, never read by a test that imports a rule)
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
      graph = buildTestGraph(
        root,
        listed("*.test.ts", "*.test.tsx").filter(isBunTest),
        read,
        entryModules(
          root,
          listed("*.html").filter((page) => !manualOnly(page)),
          read,
        ),
      );
      return graph;
    },
    harness: () =>
      (harness ??= testHarness(process.cwd(), BUNFIGS, CI_TEST_ENTRIES)),
  };
}

type PullRequestEvent = {
  pull_request?: {
    number?: number;
    draft?: boolean;
    labels?: { name: string }[];
    head: { ref: string; sha: string; repo?: { full_name?: string } | null };
    base: { sha: string; ref?: string };
  };
  /** A push's previous head of the branch. */
  before?: string;
};

/**
 * Whether this run is a draft pull request's, as the pull request is NOW, not as the event that
 * started the run saw it: the jobs a draft leaves out read it (`needs.changes.outputs.draft`).
 * A pull request opened as a draft and marked ready seconds later gave its opening run a draft's
 * jobs; marking ready now waits for that run instead of cancelling it
 * (scripts/workflow-concurrency.test.ts), so read live, the opening run runs everything and the
 * ready run finds it all passed. One request, only when the event said draft; unreadable (no
 * `pull-requests: read`, an outage), the event's word stands, as before.
 */
export function liveDraft(
  eventName: string,
  event: PullRequestEvent,
  repository: string,
  command: (cmd: string[]) => string = exec,
): boolean {
  const pull = eventName === "pull_request" ? event.pull_request : undefined;
  if (pull?.draft !== true) return false;
  if (!pull.number || !repository) return true;
  try {
    const now = command([
      ...GH,
      "api",
      `repos/${repository}/pulls/${pull.number}`,
      "--jq",
      ".draft",
    ]).trim();
    return now !== "false";
  } catch (error) {
    console.log(
      `Could not read whether the pull request is still a draft, so the event's word stands: ${error instanceof Error ? error.message : String(error)}`,
    );
    return true;
  }
}

/** CI keeps draft events deferred and checks for a return to draft before allocating work. */
export function deferredCi(
  eventName: string,
  event: PullRequestEvent,
  repository: string,
  command: (cmd: string[]) => string = exec,
): boolean {
  if (eventName !== "pull_request") return false;
  if (event.pull_request?.draft !== false) return true;
  // liveDraft reads only events marked draft. Force that read for a ready event too;
  // an unavailable API is deferred, never permission to skip required validation.
  return liveDraft(
    eventName,
    {
      ...event,
      pull_request: { ...event.pull_request, draft: true },
    },
    repository,
    command,
  );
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

function writeOutput(name: string, value: string) {
  const file = process.env.GITHUB_OUTPUT;
  if (!file) return;
  const delimiter = `EOF_${randomBytes(16).toString("hex")}`;
  appendFileSync(file, `${name}<<${delimiter}\n${value}\n${delimiter}\n`);
}

// `draft` alone: the draft state now, for a workflow with no `changes` job of its own
// (desktop-upgrade.yml). Every job a draft holds back reads it, never the event's flag
// (scripts/workflow-live-draft.test.ts).
if (import.meta.main && process.argv[2] === "draft") {
  writeOutput(
    "draft",
    String(
      deferredCi(
        process.env.GITHUB_EVENT_NAME ?? "",
        (process.env.GITHUB_EVENT_PATH
          ? JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"))
          : {}) as PullRequestEvent,
        process.env.GITHUB_REPOSITORY ?? "",
      ),
    ),
  );
  process.exit(0);
}

if (import.meta.main) {
  const workflow = process.argv[2] as Workflow;
  if (workflow !== "ci" && workflow !== "desktop") {
    console.error("Usage: bun scripts/ci-changes.ts ci|desktop|draft");
    process.exit(2);
  }
  const repository = process.env.GITHUB_REPOSITORY ?? "";
  const eventName = process.env.GITHUB_EVENT_NAME ?? "";
  let decision: Decision;
  let fallbackChanges: { base: string; head: string } | undefined;
  // The cross-browser list's engines (browserEngines): both, unless this push's decision says less.
  let engines = ["Chromium", "WebKit"];
  const event = (
    process.env.GITHUB_EVENT_PATH
      ? JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"))
      : {}
  ) as PullRequestEvent;
  try {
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
    if (pr) {
      // A merge Git cannot read keeps the event's base, as before, and says so.
      pr.base = ownBase(pr.base, pr.checkout, pr.head, (sha) => {
        try {
          return exec(["git", "rev-list", "--parents", "--max-count=1", sha])
            .trim()
            .split(" ")
            .slice(1);
        } catch (error) {
          console.log(
            `::warning::Could not read the parents of ${sha}, so changes are taken from the event's base: ${error instanceof Error ? error.message : String(error)}`,
          );
          return [];
        }
      });
    }
    if (workflow === "ci" && pr) {
      fallbackChanges = { base: pr.base, head: pr.checkout ?? pr.head };
    }
    if (
      workflow === "ci" &&
      eventName === "pull_request" &&
      (!fallbackChanges?.base || !fallbackChanges.head)
    ) {
      throw new Error(
        "The event does not identify the base and checkout needed to check changed browser files.",
      );
    }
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
    } else {
      decision = decide(
        workflow,
        pr,
        liveDeps(
          workflow,
          repository,
          Number(process.env.GITHUB_RUN_ID ?? 0),
          pr?.checkout && pr.checkout !== pr.head ? pr.checkout : undefined,
          pull?.number && pull.base.ref && pull.head.repo?.full_name
            ? {
                number: pull.number,
                draft: pull.draft !== false,
                state: "open",
                head: {
                  sha: pull.head.sha,
                  ref: pull.head.ref,
                  repo: { full_name: pull.head.repo.full_name },
                },
                base: { ref: pull.base.ref, sha: pull.base.sha },
              }
            : undefined,
        ),
      );
      if (workflow === "ci") engines = browserEngines(pr);
    }
  } catch (error) {
    const why = `Could not decide, so everything runs: ${error instanceof Error ? error.message : String(error)}`;
    if (workflow === "ci" && eventName === "pull_request") {
      // Historical API evidence may fail while the event's local Git diff remains readable.
      // If that diff fails too, fail changes rather than claim fixed lists cover unknown files.
      if (!fallbackChanges) throw error;
      const local = liveDeps(
        workflow,
        repository,
        Number(process.env.GITHUB_RUN_ID ?? 0),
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
  writeOutput("draft", String(deferredCi(eventName, event, repository)));
  let settleUntil = "";
  if (
    // Main's own run of a push, not the release's call of these checks (scripts/ci-settle.ts,
    // mainBatch). One request, more only in a burst (mainRuns); unreadable, nothing waits.
    workflow === "ci" &&
    eventName === "push" &&
    process.env.GITHUB_REF === "refs/heads/main" &&
    process.env.WORKFLOW_NAME === "CI"
  ) {
    const self = Number(process.env.GITHUB_RUN_ID ?? 0);
    const listed = mainRuns(
      repository,
      "ci.yml",
      (cmd, timeoutMs) => exec(cmd, undefined, timeoutMs),
      self,
    );
    if (listed) {
      const wait = mainBatch(listed.runs, self, listed.page);
      decision.reasons.push(`settle: ${wait.why}`);
      if (wait.untilMs > 0)
        settleUntil = String(Math.ceil(wait.untilMs / 1000));
    }
  }
  writeOutput("settle_until", settleUntil);
  writeOutput("changed_base", decision.changedBase ?? "");
  writeOutput("tests", JSON.stringify(decision.tests));
  writeOutput("browser_tests", JSON.stringify(decision.browserTests));
  writeOutput("webkit_tests", JSON.stringify(decision.webkitTests));
  // The cross-browser list's engines. A decision that failed runs both.
  writeOutput("browser_engines", JSON.stringify(engines));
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
