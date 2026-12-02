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
 * - Test files only. The suite's shards are skipped and the changed test files run on their own,
 *   with any test that names one of them, in `tests (changed files)`; `format, lint, types` still
 *   runs, since it formats, lints and type checks the tests. A test file that drives a real browser
 *   runs in one there.
 * - Docs only. Nothing runs but the tests that name a changed document. CHANGELOG.md runs nothing at
 *   all, not even the tests that name it.
 * - A release PR: labelled `release`, from this repository's `release/publish/v*` branch, changing
 *   only the release files, each version file only by its version (scripts/release-ci-gate.ts says
 *   which). Only the checks the release gate itself re-runs on such a commit run: `format, lint,
 *   types`, and the tests that read CHANGELOG.md or release-policy.json.
 *
 * main's own run of a commit the merge queue merged runs none of CI's checks again: the queue's run
 * tested that very commit, so it skips them and names that run (decideMainPush), keeping only the
 * jobs that write a cache the push changed the key of. A push the queue did not test (an admin's
 * merge, a direct push) runs everything. So does a merge group (decideMergeGroup), unless all it
 * changes is files no check reads (CHANGELOG.md, docs no test names), every other event (the
 * release's own call of CI, a schedule), and a pull request labelled `full-ci`.
 *
 * CHANGELOG.md is never a reason to run anything (isIgnored): the release writes it, and a change
 * to it is left out of every decision above.
 *
 * Usage, from the root of a checkout with the history (fetch-depth 0):
 *
 *   bun scripts/ci-changes.ts ci|desktop
 *
 * Env: GITHUB_EVENT_PATH, GITHUB_EVENT_NAME, GITHUB_REF, GITHUB_SHA, GITHUB_REPOSITORY,
 * GITHUB_RUN_ID and GH_TOKEN, as Actions sets them, and WORKFLOW_NAME (`github.workflow`). Writes one
 * output per job (`true` to run it), the changed tests as JSON arrays, and `queue_run` (the merge
 * queue's run that stands in for this one, or empty) to $GITHUB_OUTPUT, and what it decided and why
 * to $GITHUB_STEP_SUMMARY.
 */

import { randomBytes } from "node:crypto";
import { appendFileSync, readFileSync } from "node:fs";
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
  "scripts/ci-run-tests.ts",
);
const desktopInputs = matcher(
  ".github/workflows/desktop.yml",
  ".github/workflows/desktop-build.yml",
  "desktop/scripts/install-linux-build-deps.sh",
  "scripts/ci-changes.ts",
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

/** The harnesses ci.yml's `python-harness` matrix tests, one job each. */
export const PYTHON_HARNESSES = [
  "agent-crewai",
  "agent-claude-sdk",
  "agent-openai-agents",
  "agent-langgraph-agui",
  "agent-llamaindex",
  "agent-agno",
  "agent-strands",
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
    checks: ["app (real browser, WebKit)"],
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
];

/** The suite: every shard must have passed on the commit it stands in from. */
export const SUITE_RULE: Rule = {
  output: "suite",
  checks: Array.from(
    { length: SHARDS },
    (_, index) => `tests (shard ${index + 1} of ${SHARDS})`,
  ),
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
  base: string;
};

export type Change = { path: string; deleted: boolean };

export type Deps = {
  /** The pushed commit and its first parents, newest first, the pushed commit included. */
  ancestors: (head: string) => string[];
  /** The job names that passed on a commit in this workflow's runs, the current run left out. */
  passed: (sha: string) => Set<string>;
  /** What changed between two commits. */
  diff: (from: string, to: string) => Change[];
  /** The suite's test files that name any of these paths. */
  mentions: (paths: string[]) => string[];
  /** A file's text in the checkout, or undefined. */
  read: (path: string) => string | undefined;
  /** Why the PR's diff is more than the release files; empty when it is only them. */
  releaseViolations: (base: string, head: string) => string[];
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
    return everything(rules, "Labelled full-ci: everything runs.");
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

  const ancestors = deps.ancestors(pr.head);
  const passedAt = new Map<string, Set<string>>();
  const passed = (sha: string) => {
    let names = passedAt.get(sha);
    if (!names) {
      names = deps.passed(sha);
      passedAt.set(sha, names);
    }
    return names;
  };
  /** The newest commit where every one of these checks passed. */
  const baselineOf = (checks: string[]) =>
    ancestors.find((sha) => {
      const names = passed(sha);
      return checks.every((check) => names.has(check));
    });
  const changesSince = new Map<string, Change[]>();
  const since = (sha: string) => {
    let changes = changesSince.get(sha);
    if (!changes) {
      changes = deps
        .diff(sha, pr.head)
        .filter((change) => !isIgnored(change.path));
      changesSince.set(sha, changes);
    }
    return changes;
  };

  const run: Record<string, boolean> = { partial: false };
  const reasons: string[] = [];
  const decision: Decision = {
    run,
    tests: [],
    browserTests: [],
    webkitTests: [],
    desktopBrowserTests: [],
    reasons,
  };
  /** What changed since the rule's job last passed, or undefined to run it regardless. */
  const changesFor = (rule: Rule): Change[] | undefined => {
    const baseline = baselineOf(rule.checks);
    if (!baseline) {
      reasons.push(
        `${rule.output}: runs, no commit within ${ancestors.length} where it passed.`,
      );
      return undefined;
    }
    const changes = since(baseline);
    if (changes.some((change) => unusualPath(change.path))) {
      reasons.push(
        `${rule.output}: runs, a changed path has control characters.`,
      );
      return undefined;
    }
    return changes;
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
          (deps.read(change.path)?.includes("OPENBOT_APP_ENGINES") ?? false),
      );
      if (webkitTest) {
        run.app_browser_webkit = true;
        reasons.push(
          `app_browser_webkit: runs, ${webkitTest.path} asks for WebKit and the browser jobs run.`,
        );
      }
    }
    decideSuite(decision, changesFor(SUITE_RULE), changesFor, deps);
  }
  return decision;
}

/** The suite, and the test files that run on their own when it does not. */
function decideSuite(
  decision: Decision,
  suiteChanges: Change[] | undefined,
  changesFor: (rule: Rule) => Change[] | undefined,
  deps: Deps,
) {
  const { run, reasons } = decision;
  const code = suiteChanges?.filter((change) => isCode(change.path));
  run.suite = !suiteChanges || (code?.length ?? 0) > 0;
  if (suiteChanges && code && code.length > 0) {
    reasons.push(`suite: runs, ${describe(code)} changed.`);
  } else if (suiteChanges) {
    reasons.push(
      "suite: skipped, only tests and docs changed since it passed.",
    );
  }

  // The test files to run on their own: the ones changed since the suite last passed, and every test
  // that names a changed file. Those the full suite or the browser job runs anyway are left out.
  const candidates = new Set<string>();
  const add = (changes: Change[] | undefined, browser: boolean) => {
    if (!changes) return;
    const named = changes
      .filter((change) => !manualOnly(change.path))
      .map((change) => change.path);
    const files = [
      ...changes
        .filter((change) => !change.deleted && isBunTest(change.path))
        .map((change) => change.path),
      ...deps.mentions(named),
    ];
    for (const file of files) {
      if (isBunTest(file) && isBrowserTest(file, deps) === browser)
        candidates.add(file);
    }
  };
  if (!run.suite) add(suiteChanges, false);
  if (!run.app_browser) {
    add(
      changesFor(
        CI_RULES.find((rule) => rule.output === "app_browser") as Rule,
      ),
      true,
    );
  }

  for (const file of [...candidates].sort()) {
    if (!isBrowserTest(file, deps)) {
      decision.tests.push(file);
    } else if (file.startsWith("desktop/")) {
      decision.desktopBrowserTests.push(file);
    } else {
      decision.browserTests.push(file);
      if (deps.read(file)?.includes("OPENBOT_APP_ENGINES")) {
        decision.webkitTests.push(file);
      }
    }
  }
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

/** A test that drives a real browser, which `bun test` alone skips. */
function isBrowserTest(file: string, deps: Deps): boolean {
  return (
    file.endsWith(".browser.test.ts") ||
    (deps.read(file)?.includes("OPENBOT_APP_BROWSER") ?? false)
  );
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
      "A release PR changing only the release files: only the checks publishing re-runs on it run.",
    ],
  };
  if (workflow === "ci") {
    run.static = true;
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
 * run tested, so when that run passed nothing is run again but the jobs that write a cache whose key
 * this push changed. `pushed` is the files the push changed, or undefined when they could not be read,
 * which runs every cache writer. Any other push (an admin's merge past the queue, a direct push) runs
 * everything, as before.
 */
export function decideMainPush(
  runs: CiRun[],
  sha: string,
  repository: string,
  pushed: string[] | undefined,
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
 * Decides a merge group's run. A group's tree is one no run has checked yet, so it runs everything,
 * unless all it changes on top of the commit it merges onto is what CI never reacts to (a release
 * PR's changelog, say): then that commit's tree, already through main's checks, is what this one
 * builds and tests, and nothing runs. `changed` is the group's files, or undefined when they could
 * not be read, which runs everything.
 */
export function decideMergeGroup(
  workflow: Workflow,
  changed: string[] | undefined,
  deps: Pick<Deps, "mentions" | "read">,
): Decision & { ignoredOnly: boolean } {
  const rules = rulesOf(workflow);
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
      for (const file of named) {
        if (!isBrowserTest(file, deps)) decision.tests.push(file);
        else if (file.startsWith("desktop/"))
          decision.desktopBrowserTests.push(file);
        else {
          decision.browserTests.push(file);
          if (deps.read(file)?.includes("OPENBOT_APP_ENGINES"))
            decision.webkitTests.push(file);
        }
      }
      run.partial = named.length > 0;
      decision.reasons.push(
        run.partial
          ? `tests (changed files): ${named.join(", ")}, which name them.`
          : "Nothing runs.",
      );
    }
    return decision;
  }
  return {
    ...everything(
      rulesOf(workflow),
      changed
        ? "A merge group: everything runs."
        : "A merge group whose files could not be read: everything runs.",
    ),
    ignoredOnly: false,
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

function exec(cmd: string[], allowFailure = false): string {
  const result = Bun.spawnSync(cmd, { stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0 && !allowFailure) {
    throw new Error(`${cmd.join(" ")}: ${result.stderr.toString().trim()}`);
  }
  return result.stdout.toString();
}

type ApiRun = {
  id: number;
  path: string;
  head_repository?: { full_name?: string } | null;
};
type ApiJob = { name: string; conclusion: string | null };

function liveDeps(
  workflow: Workflow,
  repository: string,
  currentRun: number,
  trustedRepositories: string[],
): Deps {
  const trusted = trustedRepositories.map((name) => name.toLowerCase());
  return {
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
    passed: (sha) => {
      const names = new Set<string>();
      const runs = (
        JSON.parse(
          exec([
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
      for (const run of runs) {
        const jobs = JSON.parse(
          exec([
            "gh",
            "api",
            `repos/${repository}/actions/runs/${run.id}/jobs?filter=all&per_page=100`,
          ]),
        ).jobs as ApiJob[];
        for (const job of jobs) {
          if (job.conclusion === "success") names.add(job.name);
        }
      }
      return names;
    },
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
        true,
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
  };
}

type PullRequestEvent = {
  pull_request?: {
    labels?: { name: string }[];
    head: { ref: string; sha: string; repo?: { full_name?: string } | null };
    base: { sha: string };
  };
  merge_group?: { base_sha: string; head_sha: string };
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

/** The files a push changed, or undefined when they cannot be read whole. */
function pushedFiles(
  repository: string,
  before: string | undefined,
  sha: string,
): string[] | undefined {
  if (!before || /^0+$/.test(before)) return undefined;
  try {
    const files = (
      JSON.parse(
        exec(["gh", "api", `repos/${repository}/compare/${before}...${sha}`]),
      ).files ?? []
    ).map((file: { filename: string }) => file.filename) as string[];
    // The compare API lists at most 300 files.
    return files.length < 300 ? files : undefined;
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
      base: pull.base.sha,
    };
    // main's own run of a push. Not the release's call of these checks, which sees the push that
    // published it as its event too: `github.workflow` there is the caller's, Publish release.
    const mainPush =
      workflow === "ci" &&
      eventName === "push" &&
      process.env.GITHUB_REF === "refs/heads/main" &&
      process.env.WORKFLOW_NAME === "CI";
    if (mainPush) {
      const sha = process.env.GITHUB_SHA ?? "";
      decision = decideMainPush(
        queueRuns(repository, sha),
        sha,
        repository,
        pushedFiles(repository, event.before, sha),
      );
    } else if (eventName === "merge_group" && event.merge_group) {
      decision = decideMergeGroup(
        workflow,
        pushedFiles(
          repository,
          event.merge_group.base_sha,
          event.merge_group.head_sha,
        ),
        liveDeps(workflow, repository, 0, [repository]),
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
    // Unable to decide is never a reason to skip: everything runs.
    decision = everything(
      rulesOf(workflow),
      `Could not decide, so everything runs: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  for (const [output, value] of Object.entries(decision.run)) {
    writeOutput(output, String(value));
  }
  writeOutput("queue_run", decision.queueRun?.html_url ?? "");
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
