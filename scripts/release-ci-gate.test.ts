/**
 * What publishing a release runs on the release commit: nothing again on a tree CI already passed,
 * the release-file checks when only the release files differ from one, only the changed tests when
 * tests differ too, and the full suite for anything else. The histories are real repositories
 * (release-ci-gate.fixture.ts), read the way the publish workflow reads them (localDeps); the CI
 * runs and jobs are the Actions API's shapes. release-ci-gate-script.test.ts runs the script itself.
 */
import { afterEach, expect, test, setDefaultTimeout } from "bun:test";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { allowedDiff, changedFiles } from "./release-candidate-check";
import {
  CI_WORKFLOW,
  type CiJob,
  type CiRun,
  ciAt,
  compareTrees,
  decide,
  type GateDeps,
  localDeps,
  MAIN_REF,
  MAX_WAIT_SECONDS,
  PUBLISH_WORKFLOW,
  releaseFileViolations,
  webkitList,
} from "./release-ci-gate";
import {
  CI_YML,
  cargo,
  ciRun,
  cleanUp,
  commit,
  GREEN_CI,
  GREEN_PUBLISH,
  images,
  lock,
  mainAt,
  pkg,
  policy,
  publishRun,
  oldQueueRun,
  REPOSITORY,
  release,
  git as run,
  write,
} from "./release-ci-gate.fixture";

// It starts real processes (scripts/test-timeouts.ts): 5x its slowest test (1,796 ms on a laptop), at least 15 s, not bun's default 5 s.
setDefaultTimeout(15_000);

afterEach(cleanUp);

type Answers = Record<string, CiRun[]> | ((sha: string) => CiRun[]);

/** The decision for the release commit at HEAD, with CI answering from `answers`. */
function gate(
  repo: string,
  answers: Answers,
  {
    jobs = {},
    waitSeconds = 600,
    currentRun,
    overrides = {},
  }: {
    jobs?: Record<number, CiJob[]>;
    waitSeconds?: number;
    currentRun?: number;
    overrides?: Partial<GateDeps>;
  } = {},
) {
  let clock = 0;
  const asked: string[] = [];
  const slept: number[] = [];
  const deps: GateDeps = {
    ...localDeps(repo),
    runs: (sha) => {
      asked.push(sha);
      return typeof answers === "function"
        ? answers(sha)
        : (answers[sha] ?? []);
    },
    jobs: (ciRun) =>
      jobs[ciRun.id] ??
      (ciRun.path === PUBLISH_WORKFLOW ? GREEN_PUBLISH : GREEN_CI),
    currentRun,
    sleep: (seconds) => {
      slept.push(seconds);
      clock += seconds * 1000;
    },
    now: () => clock,
    log: () => {},
    ...overrides,
  };
  const sha = run(repo, "rev-parse", "HEAD");
  return {
    sha,
    decision: decide(sha, REPOSITORY, deps, { waitSeconds, pollSeconds: 30 }),
    asked,
    slept,
  };
}

// Release-files-only: the small path.
test("a release PR of only the release files, onto a commit CI passed, runs only the release-file checks", () => {
  const { repo, parent } = mainAt();
  release(repo);
  const { decision } = gate(repo, { [parent]: [ciRun({ head_sha: parent })] });
  expect(decision.mode).toBe("release-files");
  expect(decision.fullChecks).toBe(false);
  expect(decision.baseline).toBe(parent);
  expect(decision.parent).toBe(parent);
  expect(decision.tests).toEqual([]);
  expect(decision.browserTests).toEqual([]);
  expect(decision.reason).toContain("only in the release files");
});

// Test-only: just those files, in each engine they run in.
test("a release PR that changes tests runs only those tests, in every engine CI runs them in, and the tests that name them", () => {
  const { repo, parent } = mainAt();
  release(repo, {
    "app/tests/sidebar-current-row.test.tsx":
      'const asked = process.env.OPENBOT_APP_BROWSER === "1";\ntest("the current row, once more after a crash", () => {});\n',
    "scripts/release-version.test.ts":
      'test("the version, again", () => {});\n',
    "desktop/tests/setup-window.test.ts":
      'const asked = process.env.OPENBOT_APP_BROWSER === "1";\n',
  });
  const { decision } = gate(repo, { [parent]: [ciRun({ head_sha: parent })] });
  expect(decision.mode).toBe("tests");
  expect(decision.fullChecks).toBe(false);
  expect(decision.baseline).toBe(parent);
  // The plain test, and the one that names the browser test.
  expect(decision.tests).toEqual([
    "app/tests/no-fixed-settle-waits.test.ts",
    "scripts/release-version.test.ts",
  ]);
  // In Chromium, and in WebKit because ci.yml's WebKit job lists it.
  expect(decision.browserTests).toEqual([
    "app/tests/sidebar-current-row.test.tsx",
  ]);
  expect(decision.webkitTests).toEqual([
    "app/tests/sidebar-current-row.test.tsx",
  ]);
  expect(decision.desktopBrowserTests).toEqual([
    "desktop/tests/setup-window.test.ts",
  ]);
  // Never a test nothing changed.
  expect(decision.tests).not.toContain("app/tests/composer.test.tsx");
});

test("a test that asks for WebKit itself runs there, list or not", () => {
  const { repo, parent } = mainAt();
  release(repo, {
    "app/tests/composer.test.tsx":
      'process.env.OPENBOT_APP_BROWSER;\nprocess.env.OPENBOT_APP_ENGINES;\ntest("the composer", () => {});\n',
  });
  const { decision } = gate(repo, { [parent]: [ciRun({ head_sha: parent })] });
  expect(decision.mode).toBe("tests");
  expect(decision.webkitTests).toEqual(["app/tests/composer.test.tsx"]);
});

// Product code: everything.
test("a change to product code runs the full suite", () => {
  const changes: [string, string][] = [
    ["core/src/index.ts", "export const answer = 43;\n"],
    ["app/src/home.tsx", "export const Home = () => 1;\n"],
    ["shared/harnesses.json", "[]\n"],
    ["desktop/src-tauri/src/main.rs", "fn main() {}\n"],
    [".github/workflows/ci.yml", `${CI_YML}# changed\n`],
    ["core/src/new.ts", "export {};\n"],
  ];
  for (const [path, text] of changes) {
    const { repo, parent } = mainAt();
    release(repo, { [path]: text });
    const { decision, sha } = gate(repo, {
      [parent]: [ciRun({ head_sha: parent })],
    });
    expect(decision.mode).toBe("full");
    expect(decision.fullChecks).toBe(true);
    expect(decision.reason).toContain(
      `${path} is not a release file or a test`,
    );
    // The release commit itself was asked about, and nothing that differs from it in code.
    expect(decision.reason).toContain(`CI never ran on ${sha}`);
  }
});

// Rule 3: a revert back to a tree that was green.
test("a revert back to a tree CI passed reruns nothing", () => {
  const { repo } = mainAt();
  const released = release(repo);
  // Something merged after the release that broke CI, then taken back out in a release PR.
  write(repo, { "core/src/index.ts": "export const answer = 0;\n" });
  const broke = commit(repo, "A change that broke CI");
  write(repo, { "core/src/index.ts": "export const answer = 42;\n" });
  commit(repo, "Take the change back out");
  const { decision } = gate(repo, {
    [released]: [ciRun({ head_sha: released })],
    [broke]: [ciRun({ head_sha: broke, conclusion: "failure" })],
  });
  expect(decision.mode).toBe("reuse");
  expect(decision.fullChecks).toBe(false);
  expect(decision.baseline).toBe(released);
  expect(decision.tests).toEqual([]);
  expect(decision.reason).toContain("Nothing runs again");
});

test("the release commit's own passing run means nothing runs again", () => {
  const { repo, parent } = mainAt();
  const sha = release(repo, { "core/src/index.ts": "export const x = 1;\n" });
  const { decision } = gate(repo, {
    [parent]: [ciRun({ head_sha: parent })],
    [sha]: [ciRun({ head_sha: sha })],
  });
  expect(decision.mode).toBe("reuse");
  expect(decision.baseline).toBe(sha);
});

// Unknown: everything.
test("a diff the gate does not know runs the full suite", () => {
  const changes: [string, string][] = [
    ["desktop/intelligence-cli.json", '{"cli":"latest"}\n'],
    ["scripts/ci-watch.fixtures/run.json", "{}\n"],
    ["agent-crewai/tests/test_tools.py", "def test_x(): pass\n"],
    ["agent-langgraph-ts/src/x.test.ts", "test('x', () => {});\n"],
    ["docs/releasing.md", "# Releasing\n"],
    ["app/workbench/x.tsx", "export {};\n"],
  ];
  for (const [path, text] of changes) {
    const { repo, parent } = mainAt();
    release(repo, { [path]: text });
    const { decision } = gate(repo, {
      [parent]: [ciRun({ head_sha: parent })],
    });
    expect(decision.mode).toBe("full");
    expect(decision.reason).toContain(path);
  }
});

test("a deleted test, a deleted source file or a test turned into a link runs the full suite", () => {
  const deleted: [string, string][] = [
    ["scripts/release-version.test.ts", "was deleted"],
    ["core/src/index.ts", "is not a release file or a test"],
  ];
  for (const [path, why] of deleted) {
    const { repo, parent } = mainAt();
    rmSync(join(repo, path));
    release(repo);
    const { decision } = gate(repo, {
      [parent]: [ciRun({ head_sha: parent })],
    });
    expect(decision.mode).toBe("full");
    expect(decision.reason).toContain(`${path} ${why}`);
  }
  const { repo, parent } = mainAt();
  rmSync(join(repo, "scripts/release-version.test.ts"));
  Bun.spawnSync([
    "ln",
    "-s",
    "../core/src/index.ts",
    join(repo, "scripts/release-version.test.ts"),
  ]);
  release(repo);
  const { decision } = gate(repo, { [parent]: [ciRun({ head_sha: parent })] });
  expect(decision.mode).toBe("full");
  expect(decision.reason).toContain("scripts/release-version.test.ts");
});

test("a diff that cannot be read, or a path with control characters, runs the full suite", () => {
  const { repo, parent } = mainAt();
  const sha = release(repo);
  const deps = localDeps(repo);
  expect(
    compareTrees(parent, sha, {
      ...deps,
      diff: () => {
        throw new Error("fatal: bad object");
      },
    }),
  ).toEqual({ reason: "the diff could not be read: fatal: bad object" });
  expect(
    compareTrees(parent, sha, {
      ...deps,
      diff: () => [{ path: "scripts/a\n.test.ts", status: "M" }],
    }),
  ).toEqual({ reason: "a changed path has control characters" });
  expect(compareTrees("0".repeat(40), sha, deps)).toHaveProperty("reason");
});

test("a test whose engines cannot be read runs the full suite, not a guess", () => {
  const { repo, parent } = mainAt();
  release(repo, {
    "scripts/release-version.test.ts": 'test("again", () => {});\n',
  });
  const local = localDeps(repo);
  for (const ci of [undefined, "name: CI\njobs: {}\n"]) {
    const { decision } = gate(
      repo,
      { [parent]: [ciRun({ head_sha: parent })] },
      {
        overrides: {
          read: (path) => (path === CI_WORKFLOW ? ci : local.read(path)),
        },
      },
    );
    expect(decision.mode).toBe("full");
    expect(decision.reason).toContain(
      "which engines they run in could not be read",
    );
  }
  expect(() => webkitList("name: CI\njobs: {}\n", local.read)).toThrow(
    "names no test",
  );
  expect(() => webkitList(undefined, local.read)).toThrow("missing");
});

// The point of the guard: a code change riding in the release PR is never published on the
// strength of a run that did not test it.
test("a source file renamed onto a release file's name runs the full suite", () => {
  const { repo } = mainAt();
  rmSync(join(repo, "release-policy.json"));
  const parent = commit(repo, "main without release-policy.json");
  run(repo, "mv", "core/src/index.ts", "release-policy.json");
  write(repo, {
    "package.json": pkg("0.3.2"),
    "desktop/src-tauri/Cargo.toml": cargo("0.3.2"),
    "desktop/src-tauri/Cargo.lock": lock("0.3.2"),
    "backend-images.env": images("v0.3.2"),
  });
  commit(repo, "Release v0.3.2");
  const { decision } = gate(repo, { [parent]: [ciRun({ head_sha: parent })] });
  expect(decision.mode).toBe("full");
  expect(decision.reason).toContain(
    "core/src/index.ts is not a release file or a test",
  );
});

// The same hole in the final-against-candidate check, which reads the diff the same way.
test("a final that renames a source file onto CHANGELOG.md is refused", () => {
  const { repo } = mainAt();
  rmSync(join(repo, "CHANGELOG.md"));
  const parent = commit(repo, "main without CHANGELOG.md");
  run(repo, "mv", "core/src/index.ts", "CHANGELOG.md");
  const sha = commit(repo, "final");
  const violations = allowedDiff(changedFiles(parent, sha, repo));
  expect(violations).toContain(
    "core/src/index.ts: may not change between a candidate and its final release",
  );
});

test("a version file that changes more than its version runs the full suite", () => {
  for (const [path, text] of [
    ["package.json", pkg("0.3.2", { dependencies: { left: "1.0.0" } })],
    ["desktop/src-tauri/Cargo.lock", lock("0.3.2", "1.0.1")],
    ["backend-images.env", images("v0.3.2", "# Another comment.")],
    ["desktop/src-tauri/Cargo.toml", `${cargo("0.3.2")}[features]\nx = []\n`],
    ["package.json", "{ not json"],
  ] as const) {
    const { repo, parent } = mainAt();
    release(repo, { [path]: text });
    const { decision } = gate(repo, {
      [parent]: [ciRun({ head_sha: parent })],
    });
    expect(decision.mode).toBe("full");
    expect(decision.reason).toContain(`${path} changed beyond its version`);
  }
});

test("the changelog and the release policy may change freely", () => {
  const files = new Map([
    ["CHANGELOG.md", { before: "a", after: "rewritten" }],
    [
      "release-policy.json",
      {
        before: policy("v0.3.1", ["v0.3.0"]),
        after: policy("v0.3.2", ["v0.3.1"]),
      },
    ],
  ]);
  expect(releaseFileViolations(files)).toEqual([]);
});

test("a version file added or removed is not a version change", () => {
  expect(
    releaseFileViolations(
      new Map([["backend-images.env", { before: "", after: "x" }]]),
    ),
  ).toEqual(["backend-images.env was added"]);
});

test("without a passing run on a commit that would stand in, the full suite runs", () => {
  const cases: [string, CiRun[]][] = [
    ["never ran", []],
    ["did not pass (failure)", [{ conclusion: "failure" } as CiRun]],
    ["did not pass (cancelled)", [{ conclusion: "cancelled" } as CiRun]],
  ];
  for (const [why, runs] of cases) {
    const { repo, parent } = mainAt();
    release(repo);
    const answer = runs.map((partial) =>
      ciRun({ ...partial, head_sha: parent }),
    );
    const { decision } = gate(repo, { [parent]: answer });
    expect(decision.fullChecks).toBe(true);
    expect(decision.reason).toContain(why);
  }
});

// Only a run that finished with every job succeeded or skipped stands in.
test("a run marked success with a job that did not pass does not stand in", () => {
  const { repo, parent } = mainAt();
  release(repo);
  const green = ciRun({ head_sha: parent });
  for (const conclusion of ["failure", "cancelled", "timed_out", null]) {
    const { decision } = gate(
      repo,
      { [parent]: [green] },
      {
        jobs: {
          [green.id]: [
            ...GREEN_CI,
            { name: "tests (shard 2 of 5)", conclusion },
          ],
        },
      },
    );
    expect(decision.mode).toBe("full");
    expect(decision.reason).toContain("a job did not pass");
  }
  const none = gate(repo, { [parent]: [green] }, { jobs: { [green.id]: [] } });
  expect(none.decision.mode).toBe("full");
});

// A pull request's run tests a merge of the PR, not the commit; another workflow tests something else.
// With no merge queue, main's push run is the only run of ci.yml that tested main's tree: a run left
// from the old queue may have skipped checks main's push then ran, so it is no proof either.
test("a run that is not main's own CI push run or a publish's checks at the commit does not count", () => {
  const parent = "p".repeat(40);
  const jobsOf = () => GREEN_CI;
  for (const other of [
    { event: "pull_request" },
    { head_branch: "david/branch" },
    { head_sha: "q".repeat(40) },
    { path: ".github/workflows/desktop.yml" },
    { head_repository: { full_name: "someone/OpenBot" } },
    {
      head_branch: "gh-readonly-queue/release/1.2/pr-7-abc",
      event: "merge_group",
    },
  ]) {
    expect(
      ciAt([ciRun({ head_sha: parent, ...other })], parent, REPOSITORY, jobsOf)
        .state,
    ).toBe("none");
  }
  expect(
    ciAt([oldQueueRun({ head_sha: parent })], parent, REPOSITORY, jobsOf).state,
  ).toBe("none");
  expect(
    ciAt([ciRun({ head_sha: parent })], parent, REPOSITORY, jobsOf).state,
  ).toBe("passed");
  // The run deciding never stands in for itself.
  const own = ciRun({ head_sha: parent });
  expect(ciAt([own], parent, REPOSITORY, jobsOf, own.id).state).toBe("none");
});

test("a run in progress on an older commit is waited for, and its result decides", () => {
  const { repo, parent } = mainAt();
  release(repo);
  const running = ciRun({
    head_sha: parent,
    status: "in_progress",
    conclusion: null,
  });
  let asked = 0;
  const passed = gate(repo, (sha) =>
    sha !== parent
      ? []
      : asked++ < 2
        ? [running]
        : [ciRun({ head_sha: parent })],
  );
  expect(passed.decision.mode).toBe("release-files");
  expect(passed.slept).toEqual([30, 30]);

  let again = 0;
  const failed = gate(repo, (sha) =>
    sha !== parent
      ? []
      : again++ < 1
        ? [running]
        : [ciRun({ head_sha: parent, conclusion: "failure" })],
  );
  expect(failed.decision.mode).toBe("full");
});

test("a run still in progress when the wait runs out means the full suite", () => {
  const { repo, parent } = mainAt();
  release(repo);
  const running = ciRun({
    head_sha: parent,
    status: "queued",
    conclusion: null,
  });
  const { decision, slept } = gate(
    repo,
    { [parent]: [running] },
    { waitSeconds: 90 },
  );
  expect(decision.mode).toBe("full");
  expect(decision.reason).toContain("still running after 90 seconds");
  expect(slept).toEqual([30, 30, 30]);
});

// main's push run of the release commit is the full suite, just started. Waiting for it would only
// start the same suite later.
test("the release commit's own push run in progress is not waited for", () => {
  const { repo } = mainAt();
  const sha = release(repo, { "core/src/index.ts": "export const x = 1;\n" });
  const { decision, slept } = gate(repo, {
    [sha]: [ciRun({ head_sha: sha, status: "in_progress", conclusion: null })],
  });
  expect(decision.mode).toBe("full");
  expect(slept).toEqual([]);
});

test("CI that cannot be read means the full suite, not a pass", () => {
  const { repo } = mainAt();
  release(repo);
  const { decision } = gate(repo, () => {
    throw new Error("gh: Server Error (HTTP 502)");
  });
  expect(decision.mode).toBe("full");
  expect(decision.reason).toContain("could not be read: gh: Server Error");
});

test("of the trees that would stand in, the one leaving least to run is used", () => {
  const { repo, parent: green } = mainAt();
  // A test changed after `green` passed, and its own CI passed too.
  write(repo, {
    "scripts/release-version.test.ts": 'test("changed", () => {});\n',
  });
  const testChanged = commit(repo, "a test changed");
  release(repo);
  const both = {
    [green]: [ciRun({ head_sha: green })],
    [testChanged]: [ciRun({ head_sha: testChanged })],
  };
  expect(gate(repo, both).decision).toMatchObject({
    mode: "release-files",
    baseline: testChanged,
  });
  // With that one red, the older green tree stands in, and the changed test runs.
  const older = gate(repo, {
    ...both,
    [testChanged]: [ciRun({ head_sha: testChanged, conclusion: "failure" })],
  });
  expect(older.decision).toMatchObject({
    mode: "tests",
    baseline: green,
    tests: ["scripts/release-version.test.ts"],
  });
});

// A final's parent is its candidate on release/X.Y, which main's CI never ran on; the candidate's
// own publish ran every check on it.
test("a final onto a candidate whose publish ran and passed every check runs only the release-file checks", () => {
  const { repo } = mainAt();
  run(repo, "checkout", "-q", "-b", "release/0.3");
  const candidate = release(repo);
  write(repo, { "package.json": pkg("0.3.2-final") });
  commit(repo, "Release v0.3.2");
  const passed = gate(repo, {
    [candidate]: [
      publishRun({ head_sha: candidate, head_branch: "release/0.3" }),
    ],
  });
  expect(passed.decision).toMatchObject({
    mode: "release-files",
    baseline: candidate,
  });
  // A publish that skipped its own checks, relying on another run, proves nothing new.
  const skipped = publishRun({
    head_sha: candidate,
    head_branch: "release/0.3",
  });
  const relied = gate(
    repo,
    { [candidate]: [skipped] },
    {
      jobs: {
        [skipped.id]: GREEN_PUBLISH.map((job) =>
          job.name.startsWith("checks /")
            ? { ...job, conclusion: "skipped" }
            : job,
        ),
      },
    },
  );
  expect(relied.decision.mode).toBe("full");
  expect(relied.decision.reason).toContain(
    "a publish whose checks did not run",
  );
  // A release PR's own branch is never a release.
  const branch = gate(repo, {
    [candidate]: [
      publishRun({
        head_sha: candidate,
        head_branch: "release/publish/v0.3.2",
      }),
    ],
  });
  expect(branch.decision.mode).toBe("full");
});

// A candidate on a release branch that carries main's tree at a commit is what main's CI tested.
test("a release branch carrying main's tree is compared with main's commits by tree", () => {
  const { repo, parent: onMain } = mainAt();
  run(repo, "update-ref", MAIN_REF, onMain);
  run(repo, "checkout", "-q", "--orphan", "release/0.3");
  commit(repo, "main's tree, carried onto release/0.3");
  release(repo);
  const { decision } = gate(repo, { [onMain]: [ciRun({ head_sha: onMain })] });
  expect(decision).toMatchObject({ mode: "release-files", baseline: onMain });
});

// A hotfix release used to sit up to 40 minutes polling for main's CI. Past ten minutes the full
// suite runs instead, whatever CI_WAIT_SECONDS asks for.
test("the wait is capped at ten minutes, by default and when asked for more", () => {
  expect(MAX_WAIT_SECONDS).toBe(600);
  const { repo, parent } = mainAt();
  release(repo);
  const running = ciRun({
    head_sha: parent,
    status: "in_progress",
    conclusion: null,
  });
  for (const waitSeconds of [undefined, 2400]) {
    const { decision, slept } = gate(
      repo,
      { [parent]: [running] },
      waitSeconds === undefined ? {} : { waitSeconds },
    );
    expect(decision.mode).toBe("full");
    expect(decision.reason).toContain("still running after 600 seconds");
    expect(slept.length).toBe(20);
  }
});

test("publish-release's gate job stops soon after the capped wait", () => {
  const workflow = Bun.YAML.parse(
    readFileSync(
      join(import.meta.dir, "../.github/workflows/publish-release.yml"),
      "utf8",
    ),
  ) as { jobs: { gate: { "timeout-minutes": number } } };
  const limit = workflow.jobs.gate["timeout-minutes"];
  expect(limit * 60).toBeGreaterThan(MAX_WAIT_SECONDS);
  expect(limit).toBeLessThanOrEqual(20);
});

test("the WebKit list is read from the real ci.yml", () => {
  const root = join(import.meta.dir, "..");
  const list = webkitList(
    readFileSync(join(root, CI_WORKFLOW), "utf8"),
    (path) => {
      try {
        return readFileSync(join(root, path), "utf8");
      } catch {
        return undefined;
      }
    },
  );
  // Found from the tree: an app test that chooses its engines.
  expect(list.has("app/tests/sidebar-current-row.test.tsx")).toBe(true);
  // Named by the one step that runs a test of it in WebKit (`-t`).
  expect(list.has("app/tests/connect-your-ai.test.tsx")).toBe(true);
  // Chromium only (scripts/browser-files.ts, CHROMIUM_ONLY).
  expect(list.has("app/tests/maths-rendering.test.tsx")).toBe(false);
});
