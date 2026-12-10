import { describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  CACHE_WRITERS,
  type Change,
  CI_RULES,
  DESKTOP_RULES,
  type Deps,
  decide,
  decideDesktopMainPush,
  decideMainPush,
  decideMergeGroup,
  isBrowserTest,
  isBunTest,
  isCode,
  isDocs,
  isIgnored,
  isTestFile,
  type MergeGroup,
  PUBLISHED_IMAGES,
  type PullRequest,
  PYTHON_HARNESSES,
  queuedPullRequest,
  SHARDS,
  SUITE_RULE,
  testedCheckout,
} from "./ci-changes";
import type { CiRun } from "./release-ci-gate";

const ROOT = join(import.meta.dir, "..");

/** Every check a full CI run passes, by the job names the Actions API reports. */
const ALL_CI = [...CI_RULES, SUITE_RULE].flatMap((rule) => rule.checks);
const API_BASELINE_JOBS = [
  ...ALL_CI.map((name) => ({ name, conclusion: "success" })),
  { name: "tests (changed files)", conclusion: "skipped" },
];

/** The tests that name CHANGELOG.md, as `git grep -l CHANGELOG.md -- '*.test.ts'` finds them. */
const NAME_CHANGELOG = [
  "scripts/release-candidate-check.test.ts",
  "scripts/release-ci-gate.test.ts",
  "scripts/release-prepare.test.ts",
  "shared/tests/api-deprecations.test.ts",
];

/**
 * Release v1.2.7's own pull request (#2648), and #2654, the change whose CHANGELOG.md line collided
 * with #2646: their files as GitHub lists them.
 */
const RELEASE_1_2_7_FILES = [
  "CHANGELOG.md",
  "backend-images.env",
  "desktop/src-tauri/Cargo.lock",
  "desktop/src-tauri/Cargo.toml",
  "package.json",
];
const PR_2654_FILES = [
  "CHANGELOG.md",
  "api/openapi-address-length.test.ts",
  "api/openapi-bot-grants.test.ts",
  "api/openapi.yaml",
  "api/openapi/bot-grants.yaml",
  "api/openapi/common.yaml",
  "api/openapi/learning.yaml",
  "app/src/lib/api/generated/bot-grants/bot-grants.ts",
  "app/src/lib/api/generated/learning/learning.ts",
  "app/src/lib/api/generated/model/index.ts",
  "mobile/src/api/generated/bot-grants/bot-grants.ts",
  "mobile/src/api/generated/model/index.ts",
];

/**
 * Files of this tree that no job, build, lint or test reads: prose, the agents' skills, the
 * diagrams, the licence and GitHub's own files. Checked by hand against every test, script,
 * workflow and config, and by `realMentions` below against every test that names a path.
 */
const UNREAD_DOCS = [
  "README.md",
  "AGENTS.md",
  "CONTRIBUTING.md",
  "docs/releasing.md",
  "docs/windows-signing.md",
  "docs/api-and-migrations.md",
  "docs/plugins/composio.md",
  "docs/assets/architecture-overview-dark.svg",
  "app/PRODUCT.md",
  "mobile/AGENTS.md",
  "desktop/TELEMETRY.md",
  ".claude/skills/openbot-copy/SKILL.md",
  ".claude/skills/openbot-screen-layout/SKILL.md",
  ".github/pull_request_template.md",
  ".github/CODEOWNERS",
  "LICENSE",
];

/** The suite's tests that name any of these paths, found the way ci-changes.ts finds them. */
function realMentions(paths: string[]): string[] {
  // As ci-changes.ts does: with no path, git would take the first pathspec for the pattern.
  if (paths.length === 0) return [];
  const out = Bun.spawnSync(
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
  ).stdout.toString();
  return out.split("\0").filter((file) => file && isBunTest(file));
}

const readTracked = (path: string) => {
  try {
    return readFileSync(join(ROOT, path), "utf8");
  } catch {
    return undefined;
  }
};

/** A test that drives a real browser, as ci-changes.ts tells one. */
const isBrowserFile = (file: string) =>
  isBrowserTest(file, { read: readTracked });

/** This checkout, as the merge group's `changes` job reads it. */
const REAL = { mentions: realMentions, read: readTracked };

/**
 * How long a run of the real CLI may take before the test kills it. A run that waited out a stall
 * is killed here, with no exit code, and fails on that rather than on how long it took.
 */
const CLI_OUTER_BOUND_MS = 60_000;
/** A remote call that never answers in the life of a test: far past `CLI_OUTER_BOUND_MS`. */
const STALL_MS = 10 * 60_000;
/**
 * The CLI's history budget where only a stalled call should run it out: seconds, so every call that
 * is not stalled finishes inside it on a loaded runner. At 600 ms, with 41 test files at once, the
 * calls before the stalled one sometimes did not, and the CLI dropped them too.
 */
const CLI_BUDGET_MS = 3_000;

/** Runs the real Actions entry point with a local repository and recorded GitHub responses. */
function actionsDecision(options: {
  event: "pull_request" | "merge_group" | "push";
  responses: (sha: string, commits: string[]) => Record<string, unknown>;
  proof?: boolean | string;
  proofs?: (commits: string[]) => Record<string, string>;
  commits?: Record<string, string | null>[];
  base?: string;
  baseIndex?: number;
  expectFailure?: boolean;
  grepExit?: number;
  historyBudgetMs?: number;
  probeDelayMs?: number;
  queue?: {
    delays?: Partial<Record<"api" | "fetch" | "presence", number>>;
    fetchFails?: boolean;
    calls: string[];
    reason: string;
  };
}) {
  const directory = mkdtempSync(join(tmpdir(), "openbot-ci-changes-test-"));
  try {
    const git = (...args: string[]) => {
      const result = Bun.spawnSync(
        ["git", "-c", "commit.gpgsign=false", ...args],
        { cwd: directory },
      );
      if (result.exitCode !== 0) throw new Error(result.stderr.toString());
      return result.stdout.toString().trim();
    };
    git("init", "--quiet");
    git(
      "-c",
      "user.name=CI",
      "-c",
      "user.email=ci@example.test",
      "commit",
      "--quiet",
      "--allow-empty",
      "-m",
      "test",
    );
    const commits = [git("rev-parse", "HEAD")];
    for (const files of options.commits ?? []) {
      for (const [file, content] of Object.entries(files)) {
        if (content === null) {
          rmSync(join(directory, file), { force: true });
          continue;
        }
        mkdirSync(dirname(join(directory, file)), { recursive: true });
        writeFileSync(join(directory, file), content);
      }
      git("add", "--all");
      git(
        "-c",
        "user.name=CI",
        "-c",
        "user.email=ci@example.test",
        "commit",
        "--quiet",
        "-m",
        "next",
      );
      commits.push(git("rev-parse", "HEAD"));
    }
    const sha = commits.at(-1) as string;
    const repository = "CopilotKit/OpenBot";
    const fixture = join(directory, "fixture.json");
    writeFileSync(
      fixture,
      JSON.stringify({
        responses: options.responses(sha, commits),
        proof: options.proof,
        proofs: options.proofs?.(commits),
        sha,
        queue: options.queue,
        queueCalls: join(directory, "queue-calls.jsonl"),
        historyCalls:
          options.historyBudgetMs === undefined
            ? undefined
            : join(directory, "history-called"),
      }),
    );
    const gh = join(directory, "gh");
    writeFileSync(
      gh,
      `#!${process.execPath}
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const fixture = JSON.parse(readFileSync(process.env.CI_FIXTURE, "utf8"));
const args = process.argv.slice(2);
if (args[0] === "run" && args[1] === "download") {
  const name = args[args.indexOf("--name") + 1];
  const proof = fixture.proofs?.[name] ?? (fixture.proof && name === "ci-tested-tree-1" ? (typeof fixture.proof === "string" ? fixture.proof : fixture.sha) : undefined);
  if (!proof) process.exit(1);
  writeFileSync(join(args[args.indexOf("--dir") + 1], "ci-tested-tree.txt"), proof);
} else {
  const endpoint = args.find((arg) => arg.startsWith("repos/"));
  if (fixture.queue && endpoint?.includes("/pulls/")) {
    appendFileSync(fixture.queueCalls, JSON.stringify("api") + "\\n");
    Bun.sleepSync(fixture.queue.delays?.api ?? 0);
  }
  if (fixture.historyCalls && endpoint?.includes("/actions/runs")) writeFileSync(fixture.historyCalls, "called");
  if (!(endpoint in fixture.responses)) process.exit(1);
  const response = fixture.responses[endpoint];
  console.log(JSON.stringify(args.includes("--slurp") ? (Array.isArray(response) ? response : [response]) : (Array.isArray(response) ? response[0] : response)));
}
`,
    );
    chmodSync(gh, 0o755);
    if (
      options.grepExit !== undefined ||
      options.probeDelayMs !== undefined ||
      options.queue
    ) {
      const realGit = Bun.which("git");
      if (!realGit) throw new Error("git is not installed");
      const wrappedGit = join(directory, "git");
      writeFileSync(
        wrappedGit,
        `#!${process.execPath}
const args = process.argv.slice(2);
const fixture = JSON.parse(require("node:fs").readFileSync(process.env.CI_FIXTURE, "utf8"));
if (fixture.queue && ["fetch", "cat-file"].includes(args[0])) {
  const command = args[0] === "fetch" ? "fetch" : "presence";
  require("node:fs").appendFileSync(fixture.queueCalls, JSON.stringify(command) + "\\n");
  Bun.sleepSync(fixture.queue.delays?.[command] ?? 0);
  if (command === "fetch") process.exit(fixture.queue.fetchFails ? 1 : 0);
}
if (args[0] === "cat-file" && ${options.probeDelayMs !== undefined}) {
  require("node:fs").writeFileSync(${JSON.stringify(join(directory, "probe-called"))}, "called");
  Bun.sleepSync(${options.probeDelayMs ?? 0});
}
if (args[0] === "grep" && ${options.grepExit !== undefined}) {
  if (${options.grepExit} !== 1) console.error("fatal: failed to read test file");
  process.exit(${options.grepExit});
}
const result = Bun.spawnSync([${JSON.stringify(realGit)}, ...args]);
process.stdout.write(result.stdout);
process.stderr.write(result.stderr);
process.exit(result.exitCode);
`,
      );
      chmodSync(wrappedGit, 0o755);
    }
    const event = join(directory, "event.json");
    writeFileSync(
      event,
      JSON.stringify({
        before: "b".repeat(40),
        pull_request: {
          labels: [],
          head: { ref: "fix", sha, repo: { full_name: repository } },
          base: { sha: options.base ?? commits[options.baseIndex ?? 0] },
        },
        merge_group: {
          base_sha: options.commits?.length
            ? commits[options.baseIndex ?? 0]
            : "b".repeat(40),
          head_sha: sha,
          head_ref: `refs/heads/gh-readonly-queue/main/pr-7-${sha}`,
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
          GITHUB_EVENT_NAME: options.event,
          GITHUB_EVENT_PATH: event,
          GITHUB_REPOSITORY: repository,
          GITHUB_SHA: sha,
          GITHUB_REF:
            options.event === "push" ? "refs/heads/main" : "refs/pull/7/merge",
          GITHUB_RUN_ID: "2",
          WORKFLOW_NAME: "CI",
          GITHUB_OUTPUT: output,
          GITHUB_STEP_SUMMARY: "",
          CI_HISTORY_BUDGET_MS: String(options.historyBudgetMs ?? 45_000),
        },
        timeout: CLI_OUTER_BOUND_MS,
      },
    );
    if (options.expectFailure) {
      expect(result.exitCode).not.toBe(0);
      expect(existsSync(output)).toBe(false);
      return {};
    }
    expect(result.exitCode).toBe(0);
    if (options.queue) {
      const calls = existsSync(join(directory, "queue-calls.jsonl"))
        ? readFileSync(join(directory, "queue-calls.jsonl"), "utf8")
            .trim()
            .split("\n")
            .map((line) => JSON.parse(line))
        : [];
      expect(calls).toEqual(options.queue.calls);
      expect(result.stdout.toString()).toContain(options.queue.reason);
    }
    if (options.historyBudgetMs === 0)
      expect(existsSync(join(directory, "history-called"))).toBe(false);
    if (options.probeDelayMs !== undefined)
      expect(existsSync(join(directory, "probe-called"))).toBe(true);
    return Object.fromEntries(
      [
        ...readFileSync(output, "utf8").matchAll(
          /^(\w+)<<([^\n]+)\n([^\n]*)\n\2$/gm,
        ),
      ].map((match) => [match[1], match[3]]),
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

const PR: PullRequest = {
  labels: [],
  headRef: "fix/a-thing",
  headRepository: "CopilotKit/OpenBot",
  repository: "CopilotKit/OpenBot",
  head: "c3",
  base: "main",
};

/**
 * A pull request's history: `c3` pushed, `c2` and `c1` its earlier pushes, `m0` the main commit it
 * branched from. `changes[sha]` is what changed from that commit to `c3`.
 */
function deps(options: {
  passed: Record<string, string[]>;
  changes: Record<string, string[]>;
  deleted?: string[];
  mentions?: Record<string, string[]>;
  files?: Record<string, string>;
  violations?: string[];
}): Deps {
  return {
    ancestors: () => ["c3", "c2", "c1", "m0"],
    passed: (sha) => new Set(options.passed[sha] ?? []),
    diff: (from): Change[] =>
      (options.changes[from] ?? []).map((path) => ({
        path,
        deleted: options.deleted?.includes(path) ?? false,
      })),
    mentions: (paths) => [
      ...new Set(paths.flatMap((path) => options.mentions?.[path] ?? [])),
    ],
    read: (path) => options.files?.[path] ?? "",
    releaseViolations: () => options.violations ?? [],
  };
}

const running = (decision: ReturnType<typeof decide>) =>
  Object.entries(decision.run)
    .filter(([, run]) => run)
    .map(([output]) => output)
    .sort();

describe("what a changed file is", () => {
  test("documents, tests and code, on paths from this tree", () => {
    for (const path of [
      "README.md",
      "CHANGELOG.md",
      "docs/ci.md",
      "docs/release/process.md",
      "desktop/TELEMETRY.md",
      ".claude/skills/openbot-copy/SKILL.md",
      "LICENSE",
    ]) {
      expect(isDocs(path)).toBe(true);
    }
    for (const path of [
      "app/tests/maths-rendering.test.tsx",
      "scripts/release-ci-gate.test.ts",
      "desktop/src/setupLayout.browser.test.ts",
      "agent-mastra/src/receiver.test.ts",
    ]) {
      expect(isBunTest(path)).toBe(true);
      expect(isCode(path)).toBe(false);
    }
    // Node's tests and the harnesses' pytest files are tests, but not the suite's.
    for (const path of [
      "agent-langgraph-ts/src/run.test.ts",
      "agent-crewai/tests/test_provider_boundary.py",
    ]) {
      expect(isBunTest(path)).toBe(false);
      expect(isTestFile(path)).toBe(true);
    }
    for (const path of [
      "app/src/lib/marks.ts",
      "release-policy.json",
      "package.json",
      "bun.lock",
      ".github/workflows/ci.yml",
      "app/tests/preload.ts",
      "app/tests/fixtures/composio-key-apps.json",
      "agent-crewai/src/agent.py",
    ]) {
      expect(isCode(path)).toBe(true);
    }
  });

  test("this tree's docs are docs; its key, queries, fixtures and editor config under docs-like names are code", () => {
    for (const path of [...UNREAD_DOCS, "docs/agent-frameworks.md"]) {
      expect({ path, docs: isDocs(path) }).toEqual({ path, docs: true });
    }
    for (const path of [
      "docs/cosign.pub",
      "docs/telemetry-queries.sql",
      "scripts/release-note-check.fixtures/pr-2654.md",
      "scripts/release-notes.fixture-1.2.6.json",
      "app/tests/fixtures/notes.md",
      ".editorconfig",
      ".gitattributes",
    ]) {
      expect({ path, docs: isDocs(path) }).toEqual({ path, docs: false });
    }
  });

  test("every tracked file the rule calls docs is one of the kinds it lists", () => {
    const tracked = Bun.spawnSync(["git", "ls-files", "-z"], { cwd: ROOT })
      .stdout.toString()
      .split("\0")
      .filter(Boolean);
    const unexpected = tracked
      .filter(isDocs)
      .filter(
        (path) =>
          !path.endsWith(".md") &&
          !path.startsWith(".claude/") &&
          !/^docs\/.*\.(svg|png|jpe?g|gif|webp)$/.test(path) &&
          !["LICENSE", ".github/CODEOWNERS"].includes(path),
      );
    expect(unexpected).toEqual([]);
    // And none of them is a fixture a test reads.
    expect(
      tracked.filter(isDocs).filter((path) => /fixture/.test(path)),
    ).toEqual([]);
  });
});

describe("a pull request push", () => {
  test("CI compares checkout/main and PR history without replaying upstream-only browser edits", () => {
    const own = "app/tests/composer-dictation-language.test.tsx";
    const upstream = "app/tests/upstream-only.browser.test.ts";
    const base = deps({
      passed: {},
      changes: {},
      files: {
        [own]:
          "process.env.OPENBOT_APP_BROWSER; process.env.OPENBOT_APP_ENGINES",
        ".github/workflows/ci.yml": readTracked(
          ".github/workflows/ci.yml",
        ) as string,
      },
    });
    const histories = {
      checkout: ["checkout", "main", "old"],
      head: ["head", "old"],
    };
    const result = decide(
      "ci",
      { ...PR, head: "head", checkout: "checkout", base: "main" },
      {
        ...base,
        ancestors: (head) => histories[head as keyof typeof histories],
        passed: (sha) =>
          new Set(["main", "head", "old"].includes(sha) ? ALL_CI : []),
        diff: (from, to) => {
          expect(to).toBe("checkout");
          return (
            from === "main"
              ? [own]
              : from === "head"
                ? [upstream]
                : [own, upstream]
          ).map((path) => ({ path, deleted: false }));
        },
      },
    );
    expect(result.browserTests).toEqual([own]);
    expect(result.webkitTests).toEqual([own]);
    expect(result.run.suite).toBe(false);
  });

  test("script fixture markers stay ordinary suite tests rather than browser obligations", () => {
    const scripts = [
      "scripts/ci-changes.test.ts",
      "scripts/ci-run-tests.test.ts",
    ];
    for (const source of [false, true]) {
      const paths = [...scripts, ...(source ? ["server/src/main.ts"] : [])];
      const base = deps({
        passed: { c2: ALL_CI },
        changes: { c2: paths },
        files: Object.fromEntries(
          scripts.map((file) => [
            file,
            "process.env.OPENBOT_APP_BROWSER; process.env.OPENBOT_APP_ENGINES",
          ]),
        ),
      });
      const result = decide("ci", PR, {
        ...base,
        diff: (from, to) =>
          from === PR.base
            ? paths.map((path) => ({ path, deleted: false }))
            : base.diff(from, to),
      });
      expect(result.tests).toEqual(source ? [] : scripts);
      expect(result.browserTests).toEqual([]);
      expect(result.webkitTests).toEqual([]);
      expect(result.run.partial).toBe(!source);
      expect(result.run.app_browser_webkit).toBe(false);
    }
  });

  test("frontend/root test markers and explicit browser filenames still select browsers", () => {
    const files = [
      "app/tests/view.test.tsx",
      "desktop/src/view.test.tsx",
      "extension/tests/view.test.ts",
      "tests/view.test.ts",
      "scripts/opt-in.browser.test.ts",
    ];
    const base = deps({
      passed: { c2: ALL_CI },
      changes: { c2: files },
      files: Object.fromEntries(
        files
          .filter((file) => !file.startsWith("scripts/"))
          .map((file) => [file, "process.env.OPENBOT_APP_BROWSER"]),
      ),
    });
    const result = decide("ci", PR, base);
    expect(result.browserTests).toEqual(
      files.filter((file) => !file.startsWith("desktop/")).sort(),
    );
    expect(result.desktopBrowserTests).toEqual(["desktop/src/view.test.tsx"]);
    expect(result.tests).toEqual([]);
  });
  test("scheduled cross-browser jobs cover listed files without duplicate partial work", () => {
    const listed = "app/tests/composer-dictation-language.test.tsx";
    const unlisted = "app/tests/artifact-print-browser.test.ts";
    const desktop = "desktop/src/setupLayout.browser.test.ts";
    for (const extra of [false, true]) {
      const files = [listed, ...(extra ? [unlisted, desktop] : [])];
      const base = deps({
        passed: { c2: ALL_CI },
        changes: { c2: ["app/src/main.tsx", ...files] },
        files: {
          [listed]:
            "process.env.OPENBOT_APP_BROWSER; process.env.OPENBOT_APP_ENGINES",
          [unlisted]:
            "process.env.OPENBOT_APP_BROWSER; process.env.OPENBOT_APP_ENGINES",
          ".github/workflows/ci.yml": readTracked(
            ".github/workflows/ci.yml",
          ) as string,
        },
      });
      const result = decide("ci", PR, {
        ...base,
        diff: (from, to) =>
          from === PR.base
            ? files.map((path) => ({ path, deleted: false }))
            : base.diff(from, to),
      });
      expect(result.run.app_browser_webkit).toBe(true);
      expect(result.browserTests).toEqual(extra ? [unlisted] : []);
      expect(result.webkitTests).toEqual(extra ? [unlisted] : []);
      // The app changed, so the desktop setup window's job runs its whole file: no second run.
      expect(result.run.app_browser).toBe(true);
      expect(result.desktopBrowserTests).toEqual([]);
      expect(result.run.partial).toBe(extra);
    }
  });
  test("sharded full-array coverage requires the complete supported engine and shard matrix", () => {
    const file = "app/tests/selected.browser.test.ts";
    const run = `files=(\n  ${file}\n)\nbun test --parallel --shard="$TEST_SHARD" "\${files[@]}"`;
    const job = {
      name: `app (real browser, ${expression("matrix.engine")}) (shard ${expression("matrix.shard")} of 3)`,
      if: "needs.changes.outputs.app_browser_webkit == 'true'",
      strategy: {
        matrix: { engine: ["Chromium", "WebKit"], shard: [1, 2, 3] },
      },
      env: { TEST_SHARD: `${expression("matrix.shard")}/3` },
      steps: [{ run }],
    };
    const cases = [
      [job, true],
      // Shards cut by the engine's recorded durations still add up to the whole list.
      [
        {
          ...job,
          steps: [
            {
              run: run.replace(
                '--shard="$TEST_SHARD"',
                '--shard="$TEST_SHARD" --timings="scripts/browser-timings/$BROWSER_ENGINE.json" --update-timings',
              ),
            },
          ],
        },
        true,
      ],
      [
        {
          ...job,
          strategy: { matrix: { ...job.strategy.matrix, shard: [1, 2] } },
        },
        false,
      ],
      [
        {
          ...job,
          strategy: {
            matrix: {
              ...job.strategy.matrix,
              exclude: [{ engine: "WebKit", shard: 2 }],
            },
          },
        },
        false,
      ],
      [
        {
          ...job,
          strategy: {
            matrix: { ...job.strategy.matrix, engine: ["Chromium"] },
          },
        },
        false,
      ],
      [
        {
          ...job,
          env: {
            TEST_SHARD: `${expression("matrix.shard")}/${expression("strategy.job-total")}`,
          },
        },
        false,
      ],
      [
        {
          ...job,
          steps: [{ run: run.replace('--shard="$TEST_SHARD"', "--shard=1/3") }],
        },
        false,
      ],
      [
        {
          ...job,
          steps: [
            { run: run.replace("--parallel", '--parallel -t "one case"') },
          ],
        },
        false,
      ],
      [{ ...job, steps: [{ run, if: "matrix.shard == 1" }] }, false],
    ] as const;
    for (const [manifest, covered] of cases) {
      for (const scheduled of [false, true]) {
        const base = deps({
          passed: { c2: ALL_CI },
          changes: { c2: scheduled ? ["app/src/main.tsx"] : [] },
        });
        const result = decide("ci", PR, {
          ...base,
          diff: (from, to) =>
            from === PR.base
              ? [{ path: file, deleted: false }]
              : base.diff(from, to),
          read: (path) =>
            path === ".github/workflows/ci.yml"
              ? JSON.stringify({ jobs: { "app-browser-webkit": manifest } })
              : "process.env.OPENBOT_APP_BROWSER",
        });
        expect({ covered, scheduled, files: result.browserTests }).toEqual({
          covered,
          scheduled,
          files: covered ? [] : [file],
        });
      }
    }
  });

  test("the cross-browser baseline requires every engine's three successful shards", () => {
    const checks = ["Chromium", "WebKit"].flatMap((engine) =>
      [1, 2, 3].map(
        (shard) => `app (real browser, ${engine}) (shard ${shard} of 3)`,
      ),
    );
    for (const missing of [...checks, undefined]) {
      const result = decide(
        "ci",
        PR,
        deps({
          passed: {
            c2: ALL_CI.filter((check) => check !== missing),
            c1: ALL_CI,
          },
          changes: { c1: ["app/src/main.tsx"] },
        }),
      );
      expect({ missing, run: result.run.app_browser_webkit }).toEqual({
        missing,
        run: missing !== undefined,
      });
    }
  });

  test("only literal unfiltered full-job arrays prove current browser-file coverage", () => {
    const file = "app/tests/selected.browser.test.ts";
    const array = `files=(\n  ${file}\n)\nbun test --parallel "\${files[@]}"`;
    for (const [run, covered] of [
      [array, true],
      [
        array
          .split("\n")
          .map((line) => `# ${line}`)
          .join("\n"),
        false,
      ],
      [array.replace("bun test", 'bun test -t "one case"'), false],
      [array.replace("bun test", "bun test --test-name-pattern=one"), false],
      [array.replace("--parallel", "--parallel --shard=1/2"), false],
      [array.replace("--parallel", "--parallel --unknown"), false],
      // Recorded durations every shard of an engine reads alike only move files between shards.
      [
        array.replace(
          "--parallel",
          '--parallel --timings="scripts/browser-timings/$BROWSER_ENGINE.json" --update-timings',
        ),
        true,
      ],
      [
        array.replace(
          "--parallel",
          "--parallel --timings=scripts/browser-timings/chromium.json",
        ),
        true,
      ],
      // A record that differs from shard to shard can deal a file to none of them.
      [
        array.replace(
          "--parallel",
          '--parallel --timings="$RUNNER_TEMP/$TEST_SHARD.json"',
        ),
        false,
      ],
      [array.replace(file, "$FILE"), false],
      [`# ${file}\nbun test app/tests/another.browser.test.ts`, false],
    ] as const) {
      const base = deps({ passed: { c2: ALL_CI }, changes: {} });
      const result = decide("ci", PR, {
        ...base,
        diff: (from, to) =>
          from === PR.base
            ? [{ path: file, deleted: false }]
            : base.diff(from, to),
        read: (path) =>
          path === ".github/workflows/ci.yml"
            ? JSON.stringify({
                jobs: { "app-browser-webkit": { steps: [{ run }] } },
              })
            : "process.env.OPENBOT_APP_BROWSER",
      });
      expect(result.browserTests).toEqual(covered ? [] : [file]);
    }
    for (const manifest of [undefined, "jobs: ["]) {
      const base = deps({ passed: { c2: ALL_CI }, changes: {} });
      const result = decide("ci", PR, {
        ...base,
        diff: (from, to) =>
          from === PR.base
            ? [{ path: file, deleted: false }]
            : base.diff(from, to),
        read: (path) =>
          path === ".github/workflows/ci.yml"
            ? manifest
            : "process.env.OPENBOT_APP_BROWSER",
      });
      expect(result.browserTests).toEqual([file]);
    }
  });

  test("an outstanding WebKit test survives a docs-only push after Chromium passed", () => {
    const file = "app/tests/composer-dictation-language.test.tsx";
    for (const recovered of [false, true]) {
      const base = deps({
        passed: {
          c2: recovered
            ? ALL_CI
            : ALL_CI.filter(
                (name) => name !== "app (real browser, WebKit) (shard 2 of 3)",
              ),
          c1: ALL_CI,
        },
        changes: {
          c2: ["README.md"],
          c1: ["server/src/main.ts", file, "README.md"],
        },
        files: {
          [file]:
            "process.env.OPENBOT_APP_BROWSER; process.env.OPENBOT_APP_ENGINES",
          ".github/workflows/ci.yml": readTracked(
            ".github/workflows/ci.yml",
          ) as string,
        },
      });
      const result = decide("ci", PR, {
        ...base,
        // The whole PR still includes the older edit; current passing baselines must supersede it.
        diff: (from, to) =>
          from === PR.base
            ? [{ path: file, deleted: false }]
            : base.diff(from, to),
      });
      expect(result.run.app_browser).toBe(false);
      expect(result.run.app_browser_webkit).toBe(false);
      expect(result.browserTests).toEqual(recovered ? [] : [file]);
      expect(result.webkitTests).toEqual(recovered ? [] : [file]);
    }
  });

  test("an edited unlisted browser file runs even when no reusable baseline exists", () => {
    const file = "app/tests/artifact-print-browser.test.ts";
    const base = deps({ passed: {}, changes: {} });
    const result = decide(
      "ci",
      { ...PR, checkout: "merge" },
      {
        ...base,
        diff: (from, to) => {
          expect(from).toBe(PR.base);
          expect(to).toBe("merge");
          return [{ path: file, deleted: false }];
        },
        read: () => "process.env.OPENBOT_APP_BROWSER",
      },
    );
    expect(result.run.app_browser).toBe(true);
    expect(result.browserTests).toEqual([file]);
    expect(result.webkitTests).toEqual([file]);
  });

  test("cross-browser candidates importing their engines still run in WebKit", () => {
    const file = "app/tests/with-shared-engines.test.tsx";
    const result = decide(
      "ci",
      PR,
      deps({
        passed: {
          c2: ALL_CI.filter(
            (name) => name !== "app (real browser, WebKit) (shard 2 of 3)",
          ),
          c1: ALL_CI,
        },
        changes: { c2: ["README.md"], c1: [file, "README.md"] },
        files: {
          [file]:
            'import { engines } from "./browser-support"; process.env.OPENBOT_APP_BROWSER;',
        },
      }),
    );
    expect(result.browserTests).toEqual([file]);
    expect(result.webkitTests).toEqual([file]);
  });

  test("mixed code and test edits run browser files outside the full jobs' fixed lists", () => {
    for (const source of [false, true]) {
      const app = "app/tests/artifact-print-browser.test.ts";
      const desktop = "desktop/src/another.browser.test.ts";
      const result = decide(
        "ci",
        PR,
        deps({
          passed: { c2: ALL_CI },
          changes: {
            c2: [...(source ? ["server/src/main.ts"] : []), app, desktop],
          },
          files: { [app]: "process.env.OPENBOT_APP_BROWSER" },
        }),
      );
      expect(result.run.app_browser).toBe(source);
      expect(result.run.suite).toBe(source);
      expect(result.browserTests).toEqual([app]);
      expect(result.desktopBrowserTests).toEqual([desktop]);
    }
  });

  test("code-only full browser runs do not repeat the same browser files in the partial job", () => {
    const source = "app/src/main.tsx";
    const file = "app/tests/existing-layout.test.tsx";
    const result = decide(
      "ci",
      PR,
      deps({
        passed: { c2: ALL_CI },
        changes: { c2: [source] },
        mentions: { [source]: [file] },
        files: {
          [file]:
            "process.env.OPENBOT_APP_BROWSER; process.env.OPENBOT_APP_ENGINES",
        },
      }),
    );
    expect(result.run.app_browser).toBe(true);
    expect(result.run.app_browser_webkit).toBe(true);
    expect(result.run.partial).toBe(false);
  });

  test("removing a Bun test reruns the suite to validate its aggregate floor", () => {
    // Change records expose paths/deletions, not how many cases remain inside a retained test file.
    const file = "tests/removed.test.ts";
    const result = decide(
      "ci",
      PR,
      deps({
        passed: { c2: ALL_CI },
        changes: { c2: [file] },
        deleted: [file],
      }),
    );
    expect(result.run.suite).toBe(true);
    expect(result.tests).toEqual([]);
  });
  test("compares the current PR's tested synthetic merge rather than its head", () => {
    const base = deps({ passed: { c2: ALL_CI }, changes: {} });
    const decision = decide(
      "ci",
      { ...PR, checkout: "merge" },
      {
        ...base,
        diff: (from, to) => {
          expect(["c2", PR.base]).toContain(from);
          return to === "merge"
            ? [{ path: "app/src/main.tsx", deleted: false }]
            : [];
        },
      },
    );
    expect(decision.run.suite).toBe(true);
  });

  test("a suite whose shards passed but aggregate failed must run again", () => {
    const decision = decide(
      "ci",
      PR,
      deps({
        passed: { c2: ALL_CI.filter((check) => check !== "tests") },
        changes: { c2: ["README.md"] },
      }),
    );
    expect(decision.run.suite).toBe(true);
  });

  test("API examples read by the WebKit clipboard scenario require its browser jobs", () => {
    const decision = decide(
      "ci",
      PR,
      deps({
        passed: { c2: ALL_CI },
        changes: { c2: ["api/openapi.yaml"] },
      }),
    );
    expect(decision.run.app_browser_webkit).toBe(true);
  });

  test("one test file changed since a green push runs that test and the lint, nothing else", () => {
    const decision = decide(
      "ci",
      PR,
      deps({
        passed: { c2: ALL_CI, m0: ALL_CI },
        changes: { c2: ["app/tests/task-line.test.ts"] },
      }),
    );
    expect(running(decision)).toEqual(["partial", "static"]);
    expect(decision.tests).toEqual(["app/tests/task-line.test.ts"]);
  });

  test("a test fixed after a red push runs only that test when the rest passed there", () => {
    // c2 ran only its changed test and that failed; the suite last passed on c1.
    const others = ALL_CI.filter((name) => !SUITE_RULE.checks.includes(name));
    const decision = decide(
      "ci",
      PR,
      deps({
        passed: { c2: others, c1: ALL_CI },
        changes: {
          c2: ["app/tests/task-line.test.ts"],
          c1: ["app/tests/task-line.test.ts"],
        },
      }),
    );
    expect(running(decision)).toEqual(["partial", "static"]);
    expect(decision.tests).toEqual(["app/tests/task-line.test.ts"]);
  });

  test("a source change since the suite last passed runs the whole suite", () => {
    const decision = decide(
      "ci",
      PR,
      deps({
        passed: {
          c2: ALL_CI.filter((name) => !name.startsWith("tests (")),
          m0: ALL_CI,
        },
        changes: {
          c2: ["app/tests/task-line.test.ts"],
          m0: ["app/src/lib/task-line.ts", "app/tests/task-line.test.ts"],
        },
      }),
    );
    expect(decision.run.suite).toBe(true);
    expect(decision.run.partial).toBe(false);
  });

  test("an app change runs the app's jobs, not OpenBot Mobile, the TypeScript engine or the harnesses", () => {
    const decision = decide(
      "ci",
      PR,
      deps({
        passed: { c2: ALL_CI },
        changes: { c2: ["app/src/lib/marks.ts"] },
      }),
    );
    expect(running(decision)).toEqual([
      "api",
      "app_browser",
      "app_browser_webkit",
      "build",
      "startup",
      "static",
      "suite",
    ]);
  });

  test("a Recorder change runs the code jobs, not OpenBot Mobile, the TypeScript engine or the harnesses", () => {
    const decision = decide(
      "ci",
      PR,
      deps({
        passed: { c2: ALL_CI },
        changes: { c2: ["extension/src/background/offscreen-document.ts"] },
      }),
    );
    expect(running(decision)).toEqual([
      "api",
      "app_browser",
      "build",
      "startup",
      "static",
      "suite",
    ]);
  });

  // The WebKit list is the longest job on the 16-core runners and loads only the app.
  test("a server change runs the browser jobs but not the app's list in WebKit", () => {
    const decision = decide(
      "ci",
      PR,
      deps({
        passed: { c2: ALL_CI },
        changes: { c2: ["server/src/routes/bots.ts"] },
      }),
    );
    expect(decision.run.app_browser).toBe(true);
    expect(decision.run.app_browser_webkit).toBe(false);
  });

  test("a changed WebKit test still runs in WebKit when a server change runs the browser jobs", () => {
    const decision = decide(
      "ci",
      PR,
      deps({
        passed: { c2: ALL_CI },
        changes: {
          c2: [
            "server/src/routes/bots.ts",
            "app/tests/composer-dictation-language.test.tsx",
          ],
        },
        files: {
          "app/tests/composer-dictation-language.test.tsx":
            "process.env.OPENBOT_APP_BROWSER; process.env.OPENBOT_APP_ENGINES",
        },
      }),
    );
    expect(decision.run.app_browser).toBe(true);
    expect(decision.run.app_browser_webkit).toBe(true);
    expect(decision.browserTests).toContain(
      "app/tests/composer-dictation-language.test.tsx",
    );
    expect(decision.webkitTests).toContain(
      "app/tests/composer-dictation-language.test.tsx",
    );
  });

  test("a change to a package the app imports runs the app's list in WebKit", () => {
    const decision = decide(
      "ci",
      PR,
      deps({
        passed: { c2: ALL_CI },
        changes: { c2: ["shared/marks/index.ts"] },
      }),
    );
    expect(decision.run.app_browser_webkit).toBe(true);
  });

  test("docs only run nothing but the tests that name them", () => {
    const decision = decide(
      "ci",
      PR,
      deps({
        passed: { c2: ALL_CI },
        changes: { c2: ["docs/ci.md", "desktop/TELEMETRY.md"] },
        mentions: { "desktop/TELEMETRY.md": ["tests/api-docs.test.ts"] },
      }),
    );
    expect(running(decision)).toEqual(["partial"]);
    expect(decision.tests).toEqual(["tests/api-docs.test.ts"]);
  });

  test("CHANGELOG.md alone runs nothing, not even the tests that name it", () => {
    const decision = decide(
      "ci",
      PR,
      deps({
        passed: { c2: ALL_CI },
        changes: { c2: ["CHANGELOG.md"] },
        mentions: { "CHANGELOG.md": NAME_CHANGELOG },
      }),
    );
    expect(running(decision)).toEqual([]);
    expect(decision.tests).toEqual([]);
  });

  test("CHANGELOG.md beside code adds nothing to what the code runs", () => {
    const code = ["app/src/lib/marks.ts"];
    const withChangelog = decide(
      "ci",
      PR,
      deps({
        passed: { c2: ALL_CI },
        changes: { c2: [...code, "CHANGELOG.md"] },
        mentions: { "CHANGELOG.md": NAME_CHANGELOG },
      }),
    );
    const without = decide(
      "ci",
      PR,
      deps({ passed: { c2: ALL_CI }, changes: { c2: code } }),
    );
    expect(withChangelog.run).toEqual(without.run);
    expect(withChangelog.tests).toEqual(without.tests);
    expect(running(withChangelog)).toEqual([
      "api",
      "app_browser",
      "app_browser_webkit",
      "build",
      "startup",
      "static",
      "suite",
    ]);
  });

  test("a document nothing names runs nothing at all", () => {
    const decision = decide(
      "ci",
      PR,
      deps({ passed: { c2: ALL_CI }, changes: { c2: ["docs/ci.md"] } }),
    );
    expect(running(decision)).toEqual([]);
  });

  test("a job with no commit where it passed runs", () => {
    const decision = decide("ci", PR, deps({ passed: {}, changes: {} }));
    expect(running(decision)).toEqual(
      [...CI_RULES.map((rule) => rule.output), "suite"].sort(),
    );
  });

  test("a skipped job is not a pass: the walk goes on to where it last ran", () => {
    const decision = decide(
      "ci",
      PR,
      deps({
        // c2 skipped the harnesses; they last passed on m0, and the harness changed since.
        passed: {
          c2: ALL_CI.filter((name) => !name.startsWith("python harness (")),
          m0: ALL_CI,
        },
        changes: { c2: [], m0: ["agent-crewai/src/agent.py"] },
      }),
    );
    expect(decision.run.python_harness).toBe(true);
  });

  test("a harness test runs the harnesses, not the suite", () => {
    const decision = decide(
      "ci",
      PR,
      deps({
        passed: { c2: ALL_CI },
        changes: { c2: ["agent-crewai/tests/test_provider_boundary.py"] },
      }),
    );
    expect(running(decision)).toEqual(["python_harness", "static"]);
  });

  test("a TypeScript engine test runs that engine's job, not the suite", () => {
    const decision = decide(
      "ci",
      PR,
      deps({
        passed: { c2: ALL_CI },
        changes: { c2: ["agent-langgraph-ts/src/run.test.ts"] },
      }),
    );
    expect(running(decision)).toEqual(["langgraph_ts", "static"]);
    expect(decision.tests).toEqual([]);
  });

  test("changed browser files retain browser coverage from both browser baselines", () => {
    const decision = decide(
      "ci",
      PR,
      deps({
        passed: { c2: ALL_CI },
        changes: {
          c2: [
            "app/tests/maths-rendering.test.tsx",
            "app/tests/composer-dictation-language.test.tsx",
            "desktop/src/setupLayout.browser.test.ts",
          ],
        },
        files: {
          "app/tests/maths-rendering.test.tsx":
            'const asked = process.env.OPENBOT_APP_BROWSER === "1";',
          "app/tests/composer-dictation-language.test.tsx":
            "process.env.OPENBOT_APP_BROWSER; process.env.OPENBOT_APP_ENGINES",
        },
      }),
    );
    expect(running(decision)).toEqual(["partial", "static"]);
    expect(decision.tests).toEqual([]);
    expect(decision.browserTests).toEqual([
      "app/tests/composer-dictation-language.test.tsx",
      "app/tests/maths-rendering.test.tsx",
    ]);
    expect(decision.webkitTests).toEqual([
      "app/tests/composer-dictation-language.test.tsx",
      "app/tests/maths-rendering.test.tsx",
    ]);
    expect(decision.desktopBrowserTests).toEqual([
      "desktop/src/setupLayout.browser.test.ts",
    ]);
  });

  test("a deleted test is not selected; the full suite runs tests that name it", () => {
    const decision = decide(
      "ci",
      PR,
      deps({
        passed: { c2: ALL_CI },
        changes: { c2: ["tests/old.test.ts"] },
        deleted: ["tests/old.test.ts"],
        mentions: { "tests/old.test.ts": ["scripts/test-floor.test.ts"] },
      }),
    );
    expect(decision.run.suite).toBe(true);
    expect(decision.tests).toEqual([]);
  });

  test("a change to CI itself runs every job", () => {
    const decision = decide(
      "ci",
      PR,
      deps({
        passed: { c2: ALL_CI },
        changes: { c2: [".github/workflows/ci.yml"] },
      }),
    );
    expect(running(decision)).toEqual(
      [...CI_RULES.map((rule) => rule.output), "suite"].sort(),
    );
  });

  test("a path with a control character runs the job rather than being reasoned about", () => {
    const decision = decide(
      "ci",
      PR,
      deps({ passed: { c2: ALL_CI }, changes: { c2: ["docs/a\nb.md"] } }),
    );
    expect(decision.run.static).toBe(true);
    expect(decision.run.suite).toBe(true);
  });
});

describe("manual Workbench changes", () => {
  const passed = {
    c2: [...ALL_CI, ...DESKTOP_RULES.flatMap((rule) => rule.checks)],
  };
  test("Workbench-only changes and fixture unit tests schedule no production jobs or partial tests", () => {
    for (const path of [
      "app/workbench/frameBoot.ts",
      "desktop/workbench/Workbench.tsx",
      "app/workbench/session.test.ts",
      "desktop/workbench/motion.browser.test.ts",
      "app/vite.workbench.config.ts",
      "desktop/vite.workbench.config.ts",
      "desktop/src/fakeNative/control.test.ts",
    ]) {
      for (const workflow of ["ci", "desktop"] as const) {
        const decision = decide(
          workflow,
          PR,
          deps({
            passed,
            changes: { c2: [path] },
            mentions: { [path]: ["tests/production.test.ts"] },
          }),
        );
        expect({ path, workflow, running: running(decision) }).toEqual({
          path,
          workflow,
          running: [],
        });
        expect([
          ...decision.tests,
          ...decision.browserTests,
          ...decision.desktopBrowserTests,
        ]).toEqual([]);
      }
    }
  });
  test("mentioned manual tests stay out of changed-file jobs while production tests remain", () => {
    const decision = decide(
      "ci",
      PR,
      deps({
        passed,
        changes: { c2: ["docs/a-guide.md"] },
        mentions: {
          "docs/a-guide.md": [
            "app/workbench/session.test.ts",
            "desktop/workbench/motion.browser.test.ts",
            "desktop/src/fakeNative/control.test.ts",
            "tests/production.test.ts",
          ],
        },
      }),
    );
    expect(decision.tests).toEqual(["tests/production.test.ts"]);
    expect(decision.browserTests).toEqual([]);
    expect(decision.desktopBrowserTests).toEqual([]);
  });
  test("real app, native, shared, dependency and production-fixture changes still require checks", () => {
    for (const path of [
      "app/src/main.tsx",
      "desktop/src/App.tsx",
      "desktop/src-tauri/src/main.rs",
      "shared/app-storage-keys.ts",
      "app/package.json",
      "bun.lock",
      "desktop/src/fakeNative/states.ts",
    ]) {
      const decision = decide(
        "ci",
        PR,
        deps({ passed, changes: { c2: [path] } }),
      );
      expect({
        path,
        suite: decision.run.suite,
        browser: decision.run.app_browser,
        build: decision.run.build,
      }).toEqual({ path, suite: true, browser: true, build: true });
    }
    for (const path of [
      "desktop/src/App.tsx",
      "desktop/src-tauri/src/main.rs",
      "package.json",
    ]) {
      const decision = decide(
        "desktop",
        PR,
        deps({ passed, changes: { c2: [path] } }),
      );
      expect({ path, build: decision.run.app }).toEqual({ path, build: true });
    }
  });
});

describe("everything runs", () => {
  test("full-ci retains changed app and Desktop browser files without history lookups", () => {
    const app = "app/tests/artifact-print-browser.test.ts";
    const desktop = "desktop/src/unlisted.browser.test.ts";
    for (const event of ["pull_request", "merge_group"]) {
      const base = deps({
        passed: {},
        changes: {},
        files: { [app]: "process.env.OPENBOT_APP_BROWSER" },
      });
      const noHistory = {
        ...base,
        ancestors: () => {
          throw new Error("full-ci must not read history");
        },
        passed: () => {
          throw new Error("full-ci must not read history");
        },
        diff: (from: string, to: string) => {
          expect(from).toBe("base");
          expect(to).toBe("checkout");
          return [app, desktop].map((path) => ({ path, deleted: false }));
        },
      };
      const result =
        event === "pull_request"
          ? decide(
              "ci",
              {
                ...PR,
                base: "base",
                checkout: "checkout",
                labels: ["full-ci"],
              },
              noHistory,
            )
          : decideMergeGroup("ci", [app, desktop], noHistory, {
              head: "checkout",
              base: "base",
              pr: { labels: ["full-ci"] },
            });
      expect(result.browserTests).toEqual([app]);
      expect(result.webkitTests).toEqual([app]);
      expect(result.desktopBrowserTests).toEqual([desktop]);
      expect(result.run.partial).toBe(true);
      for (const rule of [...CI_RULES, SUITE_RULE])
        expect(result.run[rule.output]).toBe(true);
    }
  });
  test("on any event but a pull request: main, the release's call, a schedule", () => {
    const decision = decide("ci", undefined, deps({ passed: {}, changes: {} }));
    expect(running(decision)).toEqual(
      [...CI_RULES.map((rule) => rule.output), "suite"].sort(),
    );
  });

  test("on a pull request labelled full-ci, even with nothing changed", () => {
    const decision = decide(
      "ci",
      { ...PR, labels: ["full-ci"] },
      deps({ passed: { c3: ALL_CI }, changes: { c3: [] } }),
    );
    expect(decision.run.suite).toBe(true);
    expect(decision.run.static).toBe(true);
  });
});

describe("CHANGELOG.md", () => {
  test("is the one path CI never reacts to", () => {
    expect(isIgnored("CHANGELOG.md")).toBe(true);
    for (const path of [
      "docs/CHANGELOG.md",
      "changelog.md",
      "README.md",
      "release-policy.json",
      ...PR_2654_FILES.filter((path) => path !== "CHANGELOG.md"),
    ]) {
      expect({ path, ignored: isIgnored(path) }).toEqual({
        path,
        ignored: false,
      });
    }
  });

  test("a pull request whose real files are code and CHANGELOG.md runs what the code runs", () => {
    const decision = decide(
      "ci",
      PR,
      deps({
        passed: { c2: ALL_CI },
        changes: { c2: PR_2654_FILES },
        mentions: { "CHANGELOG.md": NAME_CHANGELOG },
      }),
    );
    expect(running(decision)).toEqual([
      "api",
      "app_browser",
      "app_browser_webkit",
      "build",
      "mobile",
      "startup",
      "static",
      "suite",
    ]);
  });
});

describe("a merge group", () => {
  const everyJob = [...CI_RULES.map((rule) => rule.output), "suite"].sort();

  test("dependency discovery accepts grep's no-match status but fails on unreadable tests", () => {
    for (const grepExit of [undefined, 1, 128]) {
      const result = actionsDecision({
        event: "merge_group",
        commits: [
          {
            "README.md": "changed docs",
            "app/tests/unlisted.test.ts":
              grepExit === 1
                ? "OPENBOT_APP_BROWSER"
                : "README.md OPENBOT_APP_BROWSER",
          },
        ],
        grepExit,
        expectFailure: grepExit === 128,
        responses: (sha, commits) => ({
          [`repos/CopilotKit/OpenBot/compare/${commits[0]}...${sha}`]: {
            files: [{ filename: "README.md" }],
          },
          "repos/CopilotKit/OpenBot/pulls/7": {
            labels: [],
            head: { sha, repo: { full_name: "someone/OpenBot" } },
          },
        }),
      });
      if (grepExit !== 128) {
        expect(result.suite).toBe("false");
        expect(result.partial).toBe(String(grepExit === undefined));
        expect(JSON.parse(result.browser_tests)).toEqual(
          grepExit === undefined ? ["app/tests/unlisted.test.ts"] : [],
        );
      }
    }
  });

  test("a source file renamed to a document cannot use the docs-only shortcut", () => {
    const result = actionsDecision({
      event: "merge_group",
      commits: [{ "README.md": "renamed source body" }],
      responses: (sha, commits) => ({
        [`repos/CopilotKit/OpenBot/compare/${commits[0]}...${sha}`]: {
          files: [
            {
              filename: "README.md",
              previous_filename: "server/src/main.ts",
              status: "renamed",
            },
          ],
        },
        "repos/CopilotKit/OpenBot/pulls/7": {
          labels: [],
          head: { sha, repo: { full_name: "someone/OpenBot" } },
        },
        [`repos/CopilotKit/OpenBot/actions/runs?head_sha=${sha}&per_page=100`]:
          { workflow_runs: [] },
      }),
    });
    expect(result.ignored_only).toBe("false");
    expect(result.suite).toBe("true");
    expect(result.build).toBe("true");
  });

  test("rename expansion does not mistake 150 complete API entries for the 300-file cap", () => {
    const result = actionsDecision({
      event: "merge_group",
      responses: (sha) => ({
        [`repos/CopilotKit/OpenBot/compare/${"b".repeat(40)}...${sha}`]: {
          files: Array.from({ length: 150 }, (_, index) => ({
            filename: `docs/new-${index}.md`,
            previous_filename: `docs/old-${index}.md`,
            status: "renamed",
          })),
        },
        "repos/CopilotKit/OpenBot/pulls/7": {
          labels: [],
          head: { sha, repo: { full_name: "someone/OpenBot" } },
        },
      }),
    });
    expect(result.ignored_only).toBe("true");
    expect(result.suite).toBe("false");
  });

  test("docs require readable queued-PR metadata before they can skip full checks", () => {
    const minimal = { mentions: () => [], read: () => "" };
    for (const group of [
      undefined,
      { head: "merge" },
      { head: "merge", pr: { labels: ["full-ci"] } },
    ]) {
      const result = decideMergeGroup("ci", ["README.md"], minimal, group);
      expect(result.ignoredOnly).toBe(false);
      expect(running(result)).toEqual(everyJob);
    }
    const readable = decideMergeGroup("ci", ["README.md"], minimal, {
      head: "merge",
      pr: { labels: [] },
    });
    expect(readable.ignoredOnly).toBe(true);
    expect(running(readable)).toEqual([]);
  });

  test("the real docs-only merge-group CLI runs full checks when its full-ci label cannot be read", () => {
    for (const budget of [0, 600]) {
      const result = actionsDecision({
        event: "merge_group",
        historyBudgetMs: budget,
        commits: [{ "README.md": "docs" }],
        queue: {
          delays: { api: 1_800 },
          calls: budget === 0 ? [] : ["api"],
          reason: "pull request could not be read",
        },
        responses: (sha, commits) => ({
          [`repos/CopilotKit/OpenBot/compare/${commits[0]}...${sha}`]: {
            files: [{ filename: "README.md" }],
          },
          "repos/CopilotKit/OpenBot/pulls/7": {
            labels: [{ name: "full-ci" }],
            head: { sha, repo: { full_name: "CopilotKit/OpenBot" } },
          },
        }),
      });
      expect(result.ignored_only).toBe("false");
      expect(result.suite).toBe("true");
      expect(result.build).toBe("true");
    }
  });

  test("that changes only CHANGELOG.md runs nothing, not even the tests that name it", () => {
    const decision = decideMergeGroup("ci", ["CHANGELOG.md"], REAL, GROUP);
    expect(running(decision)).toEqual([]);
    expect(decision.ignoredOnly).toBe(true);
    expect(decision.reasons[0]).toContain("CHANGELOG.md");
  });

  test("of this tree's docs runs no job, only the tests that name one", () => {
    const decision = decideMergeGroup(
      "ci",
      [...UNREAD_DOCS, "CHANGELOG.md"],
      REAL,
      GROUP,
    );
    expect(running(decision)).toEqual(
      decision.tests.length > 0 ? ["partial"] : [],
    );
    expect(decision.tests).toEqual(
      realMentions(UNREAD_DOCS)
        .filter((file) => !isBrowserFile(file))
        .sort(),
    );
    expect(decision.ignoredOnly).toBe(true);
  });

  test("a doc a test reads runs that test, and no job", () => {
    const decision = decideMergeGroup(
      "ci",
      ["docs/agent-frameworks.md"],
      REAL,
      GROUP,
    );
    expect(running(decision)).toEqual(["partial"]);
    expect(decision.tests).toContain(
      "tests/agent-frameworks-receivers.test.ts",
    );
  });

  test("runs everything for a key under docs/, the API's Markdown and a fixture", () => {
    for (const path of [
      // scripts/release-files.sh verifies releases with it; tests/release-charts.test.ts reads it.
      "docs/cosign.pub",
      // The API job reads api/'s Markdown: the accepted breaking changes.
      "api/accepted-breaking-changes.md",
      // scripts/release-note-check.test.ts reads it as #2654's description.
      "scripts/release-note-check.fixtures/pr-2654.md",
    ]) {
      const decision = decideMergeGroup("ci", [path], REAL);
      expect({
        path,
        run: running(decision).filter((job) => job !== "partial"),
      }).toEqual({
        path,
        run: everyJob,
      });
    }
  });

  test("with code in it runs everything, CHANGELOG.md or not", () => {
    for (const files of [
      PR_2654_FILES,
      RELEASE_1_2_7_FILES,
      ["app/src/lib/marks.ts"],
      ["README.md", "app/src/lib/marks.ts"],
    ]) {
      const decision = decideMergeGroup("ci", files, REAL);
      expect(running(decision).filter((job) => job !== "partial")).toEqual(
        everyJob,
      );
      expect(decision.ignoredOnly).toBe(false);
    }
  });

  test("an empty group runs everything; unreadable changed paths cannot claim browser coverage", () => {
    expect(running(decideMergeGroup("ci", [], REAL))).toEqual(everyJob);
    expect(() => decideMergeGroup("ci", undefined, REAL)).toThrow(
      "changed browser files",
    );
  });

  test("ci.yml: the image builds follow the group's `components` decision, and always run on main", () => {
    const parsed = Bun.YAML.parse(
      readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8"),
    ) as {
      jobs: Record<
        string,
        {
          if?: string;
          needs?: string | string[];
          outputs?: Record<string, string>;
        }
      >;
    };
    const list = parsed.jobs["component-list"];
    expect(list.needs).toEqual("changes");
    expect(list.if).toContain(
      "(github.event_name == 'merge_group' && needs.changes.outputs.components == 'true')",
    );
    expect(list.if).toContain(
      "(github.event_name != 'pull_request' && github.event_name != 'merge_group')",
    );
    expect(parsed.jobs.changes?.outputs?.components).toContain(
      "steps.decide.outputs.components",
    );
  });

  /**
   * A merge group `g` on main's `b`, which sits on `b1`; the queued pull request's head `h` branched
   * from `b1` too. `passed[sha]` are the checks that passed there, `changes[sha]` what changed from
   * that commit to `g`.
   */
  function groupDeps(options: {
    passed: Record<string, string[]>;
    changes: Record<string, string[]>;
  }): Deps {
    const histories: Record<string, string[]> = {
      g: ["g", "b", "b1"],
      h: ["h", "b1"],
    };
    return {
      ancestors: (head) => histories[head] ?? [head],
      passed: (sha) => new Set(options.passed[sha] ?? []),
      diff: (from, to): Change[] => {
        expect(to).toBe("g");
        return (options.changes[from] ?? []).map((path) => ({
          path,
          deleted: false,
        }));
      },
      mentions: () => [],
      read: () => "",
      releaseViolations: () => [],
    };
  }
  const COMPONENTS = CI_RULES.find((rule) => rule.output === "components")
    ?.checks as string[];
  const GROUP: MergeGroup = { head: "g", pr: { labels: [], head: "h" } };

  test("an exact PR proof is found before obsolete main-history lookups", () => {
    const base = groupDeps({ passed: {}, changes: {} });
    const visited: string[] = [];
    const result = decideMergeGroup(
      "ci",
      ["app/src/main.tsx"],
      {
        ...base,
        passed: (sha) => {
          visited.push(sha);
          if (sha === "b" || sha === "b1")
            throw new Error("obsolete main history must not be queried");
          return new Set(sha === "h" ? ALL_CI : []);
        },
        diff: (from) =>
          from === "h" ? [] : [{ path: "app/src/main.tsx", deleted: false }],
      },
      GROUP,
    );
    expect(visited).toEqual(["g", "h"]);
    expect(result.run.suite).toBe(false);
    expect(result.run.app_browser_webkit).toBe(false);
  });

  test("an empty tree diff wins over an earlier equal-input test-only diff", () => {
    const file = "app/tests/composer-dictation-language.test.tsx";
    const base = groupDeps({
      passed: { g: ALL_CI, h: ALL_CI },
      changes: { g: [file], h: [] },
    });
    const result = decideMergeGroup(
      "ci",
      [file],
      {
        ...base,
        read: () =>
          "process.env.OPENBOT_APP_BROWSER; process.env.OPENBOT_APP_ENGINES",
      },
      GROUP,
    );
    expect(result.browserTests).toEqual([]);
    expect(result.run.partial).toBe(false);
  });

  test("a merge group without passing baselines retains changed browser files from its event base", () => {
    const file = "app/tests/artifact-print-browser.test.ts";
    const base = groupDeps({ passed: {}, changes: { "event-base": [file] } });
    const result = decideMergeGroup(
      "ci",
      [file],
      {
        ...base,
        read: () => "process.env.OPENBOT_APP_BROWSER",
      },
      { ...GROUP, base: "event-base" },
    );
    expect(result.run.app_browser).toBe(true);
    expect(result.browserTests).toEqual([file]);
    expect(result.webkitTests).toEqual([file]);
  });

  test("compares a PR's passing jobs with its tested merge tree, never its untested head", () => {
    // h needs a fix on main. CI passed on merge m with that fix. Main later reverted it:
    // g equals h, but differs from the actual passing merge m, so its checks are owed.
    const base = groupDeps({
      passed: { b: ALL_CI, h: ALL_CI },
      changes: { b: ["app/src/feature.ts"], h: [], m: ["shared/fix.ts"] },
    });
    const proof = {
      ...base,
      testedTrees: (sha: string) =>
        sha === "h" ? ["m"] : sha === "b" ? ["b"] : [],
    };
    const result = decideMergeGroup("ci", ["app/src/feature.ts"], proof, GROUP);
    expect(result.run.suite).toBe(true);
    expect(result.run.app_browser).toBe(true);
    expect(result.run.build).toBe(true);
  });

  test("full-ci forces checks even for docs alone", () => {
    const result = decideMergeGroup("ci", ["README.md"], REAL, {
      head: "g",
      pr: { labels: ["full-ci"] },
    });
    expect(running(result).filter((job) => job !== "partial")).toEqual(
      everyJob,
    );
  });
  /** The pull request changed the app; main changed a harness since the pull request branched. */
  const APP_PR_HARNESS_MAIN = {
    passed: {
      b: [...ALL_CI],
      h: ALL_CI.filter((c) => !COMPONENTS.includes(c)),
    },
    changes: {
      b: ["app/src/lib/marks.ts"],
      h: ["agent-crewai/src/main.py"],
    },
  };

  test("skips a job when nothing it reads changed since it passed on main, or since it passed on the pull request", () => {
    const decision = decideMergeGroup(
      "ci",
      ["app/src/lib/marks.ts"],
      groupDeps(APP_PR_HARNESS_MAIN),
      GROUP,
    );
    // The harnesses, the images, the native app and the TypeScript engine read none of the app: main's
    // run of `b` stands in. The WebKit list reads none of the harness: the pull request's run of `h`
    // stands in. The rest read both changes, so they run.
    expect(running(decision)).toEqual([
      "api",
      "app_browser",
      "build",
      "startup",
      "static",
      "suite",
    ]);
    expect(decision.ignoredOnly).toBe(false);
  });

  test("runs a job whose files changed on both sides, so two changes that only break together meet a run", () => {
    const decision = decideMergeGroup(
      "ci",
      ["shared/model_providers.py"],
      groupDeps({
        passed: { b: ALL_CI, h: ALL_CI },
        changes: {
          b: ["shared/model_providers.py"],
          h: ["shared/model-providers.json"],
        },
      }),
      GROUP,
    );
    expect(decision.run.python_harness).toBe(true);
    expect(decision.run.components).toBe(true);
    expect(decision.run.mobile).toBe(false);
  });

  test("decides from main alone when the pull request's head is not ours to trust or could not be fetched", () => {
    const decision = decideMergeGroup(
      "ci",
      ["app/src/lib/marks.ts"],
      groupDeps(APP_PR_HARNESS_MAIN),
      { head: "g", pr: { labels: [] } },
    );
    // Without the pull request's run, the WebKit list reads the app change since main's run.
    expect(decision.run.app_browser_webkit).toBe(true);
    expect(decision.run.python_harness).toBe(false);
    // The summary says why, so a slow fetch is never a silent rerun of what the pull request passed.
    const slow = decideMergeGroup(
      "ci",
      ["app/src/lib/marks.ts"],
      groupDeps(APP_PR_HARNESS_MAIN),
      {
        head: "g",
        pr: { labels: [], noHead: "its head could not be fetched: timed out" },
      },
    );
    expect(slow.reasons[0]).toContain(
      "The pull request's own runs are not used: its head could not be fetched: timed out.",
    );
  });

  test("runs everything for a pull request labelled full-ci, or one that could not be read", () => {
    for (const group of [
      { head: "g", pr: { labels: ["full-ci"], head: "h" } },
      { head: "g" },
    ] as MergeGroup[]) {
      const decision = decideMergeGroup(
        "ci",
        ["app/src/lib/marks.ts"],
        groupDeps(APP_PR_HARNESS_MAIN),
        group,
      );
      expect(running(decision)).toEqual(everyJob);
    }
  });

  test("runs a job with no passing commit on either side", () => {
    const decision = decideMergeGroup(
      "ci",
      ["README.md", "app/src/lib/marks.ts"],
      groupDeps({ passed: {}, changes: {} }),
      GROUP,
    );
    expect(running(decision)).toEqual(everyJob);
  });

  for (const stall of ["api", "fetch", "presence"] as const) {
    // The stall outlasts the test: a CLI that waited for it is killed at its outer bound and fails
    // on its exit code. One that dropped it decides, with the calls it made and the reason it gave.
    test(
      `the real merge-group CLI drops stalled queued-PR ${stall} within its shared budget`,
      () => {
        const result = actionsDecision({
          event: "merge_group",
          historyBudgetMs: CLI_BUDGET_MS,
          commits: [{ "server/src/main.ts": "changed" }],
          queue: {
            delays: { [stall]: STALL_MS },
            calls:
              stall === "api"
                ? ["api"]
                : stall === "fetch"
                  ? ["api", "fetch"]
                  : ["api", "fetch", "presence"],
            reason:
              stall === "api"
                ? "pull request could not be read"
                : stall === "fetch"
                  ? "passed on main."
                  : "labelled full-ci",
          },
          responses: (sha, commits) => ({
            [`repos/CopilotKit/OpenBot/compare/${commits[0]}...${sha}`]: {
              files: [{ filename: "server/src/main.ts" }],
            },
            "repos/CopilotKit/OpenBot/pulls/7": {
              labels: stall === "presence" ? [{ name: "full-ci" }] : [],
              head: { sha, repo: { full_name: "CopilotKit/OpenBot" } },
            },
          }),
        });
        expect(result.suite).toBe("true");
      },
      CLI_OUTER_BOUND_MS * 2,
    );
  }

  // The API call leaves 2 s of a 4 s budget and the fetch takes 2.5 s, so only a deadline of the
  // fetch's own lets it finish. Load can only make the API call leave less, so a fetch on what it
  // left fails either way, and each call keeps seconds in hand, not a few hundred milliseconds.
  test(
    "the queued head's fetch has its own deadline, not what the API call left",
    () => {
      const result = actionsDecision({
        event: "merge_group",
        historyBudgetMs: 4_000,
        commits: [{ "server/src/main.ts": "changed" }],
        queue: {
          delays: { api: 2_000, fetch: 2_500 },
          calls: ["api", "fetch", "presence"],
          reason: "passed on main or on the pull request",
        },
        responses: (sha, commits) => ({
          [`repos/CopilotKit/OpenBot/compare/${commits[0]}...${sha}`]: {
            files: [{ filename: "server/src/main.ts" }],
          },
          "repos/CopilotKit/OpenBot/pulls/7": {
            labels: [],
            head: { sha, repo: { full_name: "CopilotKit/OpenBot" } },
          },
        }),
      });
      expect(result.suite).toBe("true");
    },
    CLI_OUTER_BOUND_MS * 2,
  );

  test("a fetch that runs out of its own deadline falls back to main and says so", () => {
    const result = actionsDecision({
      event: "merge_group",
      historyBudgetMs: CLI_BUDGET_MS,
      commits: [{ "server/src/main.ts": "changed" }],
      queue: {
        delays: { fetch: STALL_MS },
        calls: ["api", "fetch"],
        reason:
          "The pull request's own runs are not used: its head could not be fetched",
      },
      responses: (sha, commits) => ({
        [`repos/CopilotKit/OpenBot/compare/${commits[0]}...${sha}`]: {
          files: [{ filename: "server/src/main.ts" }],
        },
        "repos/CopilotKit/OpenBot/pulls/7": {
          labels: [],
          head: { sha, repo: { full_name: "CopilotKit/OpenBot" } },
        },
      }),
    });
    expect(result.suite).toBe("true");
  });

  test("a readable same-repository queued head still supplies PR history", () => {
    const result = actionsDecision({
      event: "merge_group",
      commits: [{ "server/src/main.ts": "changed" }],
      queue: {
        calls: ["api", "fetch", "presence"],
        reason: "passed on main or on the pull request",
      },
      responses: (sha, commits) => ({
        [`repos/CopilotKit/OpenBot/compare/${commits[0]}...${sha}`]: {
          files: [{ filename: "server/src/main.ts" }],
        },
        "repos/CopilotKit/OpenBot/pulls/7": {
          labels: [],
          head: { sha, repo: { full_name: "CopilotKit/OpenBot" } },
        },
      }),
    });
    expect(result.suite).toBe("true");
  });

  test("zero queued-PR budget avoids even its API call and falls back safely", () => {
    const result = actionsDecision({
      event: "merge_group",
      historyBudgetMs: 0,
      commits: [{ "server/src/main.ts": "changed" }],
      queue: { calls: [], reason: "pull request could not be read" },
      responses: (sha, commits) => ({
        [`repos/CopilotKit/OpenBot/compare/${commits[0]}...${sha}`]: {
          files: [{ filename: "server/src/main.ts" }],
        },
        "repos/CopilotKit/OpenBot/pulls/7": {
          labels: [],
          head: { sha, repo: { full_name: "CopilotKit/OpenBot" } },
        },
      }),
    });
    expect(result.suite).toBe("true");
  });

  test("queued-PR lookup retains labels after fetch failure and never fetches a fork", () => {
    for (const fork of [false, true]) {
      const result = actionsDecision({
        event: "merge_group",
        commits: [{ "README.md": "docs" }],
        queue: {
          fetchFails: true,
          calls: fork ? ["api"] : ["api", "fetch"],
          reason: "labelled full-ci",
        },
        responses: (sha, commits) => ({
          [`repos/CopilotKit/OpenBot/compare/${commits[0]}...${sha}`]: {
            files: [{ filename: "README.md" }],
          },
          "repos/CopilotKit/OpenBot/pulls/7": {
            labels: [{ name: "full-ci" }],
            head: {
              sha,
              repo: { full_name: fork ? "Other/Fork" : "CopilotKit/OpenBot" },
            },
          },
        }),
      });
      expect(result.suite).toBe("true");
    }
  });

  test("reads the queued pull request from the group's ref", () => {
    const sha = "bff854d1ab9cc25580bd3efa3308a7f954069c5c";
    expect(
      queuedPullRequest(`refs/heads/gh-readonly-queue/main/pr-2581-${sha}`),
    ).toBe(2581);
    expect(queuedPullRequest(`gh-readonly-queue/release/1.2/pr-7-${sha}`)).toBe(
      7,
    );
    for (const ref of [
      "refs/heads/main",
      `gh-readonly-queue/main/pr-x-${sha}`,
      "gh-readonly-queue/main/pr-7-abc",
    ]) {
      expect({ ref, pr: queuedPullRequest(ref) }).toEqual({
        ref,
        pr: undefined,
      });
    }
  });
});

describe("the checkout a passing run proves", () => {
  // The probe outlasts the test: a CLI that waited for it is killed at its outer bound and fails on
  // its exit code. One that kept to its deadline decides, having started the probe.
  test(
    "a potentially lazy-fetching Git presence probe stays inside the history deadline",
    () => {
      const file = "app/tests/artifact-print-browser.test.ts";
      const result = actionsDecision({
        event: "pull_request",
        historyBudgetMs: CLI_BUDGET_MS,
        probeDelayMs: STALL_MS,
        proof: true,
        commits: [{ [file]: "process.env.OPENBOT_APP_BROWSER" }],
        responses: (sha) => ({
          [`repos/CopilotKit/OpenBot/actions/runs?head_sha=${sha}&per_page=100`]:
            {
              workflow_runs: [
                {
                  id: 1,
                  event: "pull_request",
                  path: ".github/workflows/ci.yml",
                  head_repository: { full_name: "CopilotKit/OpenBot" },
                },
              ],
            },
          "repos/CopilotKit/OpenBot/actions/runs/1/jobs?filter=all&per_page=100":
            { jobs: API_BASELINE_JOBS },
        }),
      });
      expect(result.suite).toBe("true");
      expect(JSON.parse(result.browser_tests)).toEqual([file]);
    },
    CLI_OUTER_BOUND_MS * 2,
  );

  test("CLI CI script edits run unit fixtures in the full suite without browser partial work", () => {
    const result = actionsDecision({
      event: "pull_request",
      historyBudgetMs: 0,
      commits: [
        {
          "scripts/ci-changes.ts": "// changed CI source",
          "scripts/ci-changes.test.ts":
            "process.env.OPENBOT_APP_BROWSER; process.env.OPENBOT_APP_ENGINES",
          "scripts/ci-run-tests.test.ts":
            "process.env.OPENBOT_APP_BROWSER; process.env.OPENBOT_APP_ENGINES",
        },
      ],
      responses: () => ({}),
    });
    expect(result.suite).toBe("true");
    expect(result.partial).toBe("false");
    expect(JSON.parse(result.browser_tests)).toEqual([]);
    expect(JSON.parse(result.tests)).toEqual([]);
  });

  test("zero history budget runs unresolved checks and keeps current unlisted browser files", () => {
    const file = "app/tests/artifact-print-browser.test.ts";
    const result = actionsDecision({
      event: "pull_request",
      historyBudgetMs: 0,
      commits: [{ [file]: "process.env.OPENBOT_APP_BROWSER" }],
      responses: (sha) => ({
        [`repos/CopilotKit/OpenBot/actions/runs?head_sha=${sha}&per_page=100`]:
          {
            workflow_runs: [
              {
                id: 1,
                event: "push",
                head_branch: "main",
                path: ".github/workflows/ci.yml",
                run_attempt: 1,
                head_repository: { full_name: "CopilotKit/OpenBot" },
              },
            ],
          },
        "repos/CopilotKit/OpenBot/actions/runs/1/jobs?filter=all&per_page=100":
          { jobs: API_BASELINE_JOBS },
      }),
    });
    expect(result.static).toBe("true");
    expect(result.suite).toBe("true");
    expect(JSON.parse(result.browser_tests)).toEqual([file]);
  });

  test("a cached static proof survives unreadable older history for unresolved checks", () => {
    const result = actionsDecision({
      event: "pull_request",
      commits: [{ "README.md": "docs" }],
      responses: (sha) => ({
        [`repos/CopilotKit/OpenBot/actions/runs?head_sha=${sha}&per_page=100`]:
          {
            workflow_runs: [
              {
                id: 1,
                event: "push",
                head_branch: "main",
                path: ".github/workflows/ci.yml",
                run_attempt: 1,
                head_repository: { full_name: "CopilotKit/OpenBot" },
              },
            ],
          },
        "repos/CopilotKit/OpenBot/actions/runs/1/jobs?filter=all&per_page=100":
          { jobs: [{ name: "format, lint, types", conclusion: "success" }] },
      }),
    });
    expect(result.static).toBe("false");
    expect(result.suite).toBe("true");
  });
  test("restoring an unlisted browser file remains owed even when its old main tree passed", () => {
    const file = "app/tests/artifact-print-browser.test.ts";
    const content = "process.env.OPENBOT_APP_BROWSER";
    for (const event of ["pull_request", "merge_group"] as const) {
      const result = actionsDecision({
        event,
        commits: [
          {
            [file]: content,
            ".github/workflows/ci.yml": readTracked(
              ".github/workflows/ci.yml",
            ) as string,
          },
          { [file]: null },
          { [file]: content },
        ],
        baseIndex: 2,
        responses: (sha, commits) => ({
          [`repos/CopilotKit/OpenBot/actions/runs?head_sha=${sha}&per_page=100`]:
            { workflow_runs: [] },
          [`repos/CopilotKit/OpenBot/actions/runs?head_sha=${commits[2]}&per_page=100`]:
            { workflow_runs: [] },
          [`repos/CopilotKit/OpenBot/actions/runs?head_sha=${commits[1]}&per_page=100`]:
            {
              workflow_runs: [
                {
                  id: 1,
                  event: "push",
                  head_branch: "main",
                  path: ".github/workflows/ci.yml",
                  run_attempt: 1,
                  head_repository: { full_name: "CopilotKit/OpenBot" },
                },
              ],
            },
          "repos/CopilotKit/OpenBot/actions/runs/1/jobs?filter=all&per_page=100":
            { jobs: API_BASELINE_JOBS },
          [`repos/CopilotKit/OpenBot/compare/${commits[2]}...${sha}`]: {
            files: [{ filename: file }],
          },
          "repos/CopilotKit/OpenBot/pulls/7": {
            labels: [],
            head: { sha, repo: { full_name: "someone/OpenBot" } },
          },
        }),
      });
      expect(JSON.parse(result.browser_tests)).toEqual([file]);
      expect(result.partial).toBe("true");
      expect(result.suite).toBe("false");
      expect(result.static).toBe("false");
      expect(result.app_browser).toBe("false");
    }
  });

  test("only supported producer events provide reusable fixed-list browser checks", () => {
    const file = "app/tests/composer-dictation-language.test.tsx";
    for (const [event, head_branch, covered] of [
      ["workflow_dispatch", "feature", false],
      ["schedule", "main", false],
      ["push", "feature", false],
      ["push", "main", true],
    ] as const) {
      const result = actionsDecision({
        event: "pull_request",
        commits: [
          {
            [file]: "process.env.OPENBOT_APP_BROWSER",
            ".github/workflows/ci.yml": readTracked(
              ".github/workflows/ci.yml",
            ) as string,
          },
        ],
        responses: (sha, commits) => ({
          [`repos/CopilotKit/OpenBot/actions/runs?head_sha=${sha}&per_page=100`]:
            {
              workflow_runs: [
                {
                  id: 1,
                  event,
                  head_branch,
                  path: ".github/workflows/ci.yml",
                  run_attempt: 1,
                  head_repository: { full_name: "CopilotKit/OpenBot" },
                },
              ],
            },
          [`repos/CopilotKit/OpenBot/actions/runs?head_sha=${commits[0]}&per_page=100`]:
            { workflow_runs: [] },
          "repos/CopilotKit/OpenBot/actions/runs/1/jobs?filter=all&per_page=100":
            { jobs: API_BASELINE_JOBS },
        }),
      });
      expect(JSON.parse(result.browser_tests)).toEqual([]);
      expect(result.app_browser_webkit).toBe(String(!covered));
      expect(result.partial).toBe("false");
      expect(result.suite).toBe("false");
      expect(result.static).toBe("false");
      expect(result.build).toBe("false");
    }
  });

  test("current unlisted work remains owed while partial results govern fixed-job reuse", () => {
    const app = "app/tests/artifact-print-browser.test.ts";
    const desktop = "desktop/src/unlisted.browser.test.ts";
    for (const state of [
      "failure",
      "cancelled",
      "missing",
      "unreadable",
      "success",
      "skipped",
      "retry",
    ]) {
      const recovered = ["success", "skipped", "retry"].includes(state);
      const result = actionsDecision({
        event: "pull_request",
        commits: [
          {
            "app/src/main.tsx": "changed source",
            [app]: "process.env.OPENBOT_APP_BROWSER",
            [desktop]: "",
          },
          { "README.md": "docs-only followup" },
        ],
        proofs: (commits) => ({ "ci-tested-tree-3": commits[1] }),
        responses: (sha, commits) => {
          const run = (id: number, event: string) => ({
            id,
            event,
            head_branch: event === "push" ? "main" : "feature",
            path: ".github/workflows/ci.yml",
            run_attempt: state === "retry" ? 2 : 1,
            head_repository: { full_name: "CopilotKit/OpenBot" },
          });
          const partial =
            state === "missing"
              ? []
              : [
                  ...(state === "retry"
                    ? [
                        {
                          name: "tests (changed files)",
                          conclusion: "failure",
                          run_attempt: 1,
                        },
                      ]
                    : []),
                  {
                    name: "tests (changed files)",
                    conclusion:
                      state === "unreadable"
                        ? null
                        : state === "retry"
                          ? "success"
                          : state,
                    run_attempt: state === "retry" ? 2 : 1,
                  },
                ];
          const full = ALL_CI.map((name) => ({ name, conclusion: "success" }));
          return {
            [`repos/CopilotKit/OpenBot/actions/runs?head_sha=${sha}&per_page=100`]:
              { workflow_runs: [] },
            [`repos/CopilotKit/OpenBot/actions/runs?head_sha=${commits[1]}&per_page=100`]:
              { workflow_runs: [run(3, "pull_request")] },
            [`repos/CopilotKit/OpenBot/actions/runs?head_sha=${commits[0]}&per_page=100`]:
              { workflow_runs: [run(1, "push")] },
            "repos/CopilotKit/OpenBot/actions/runs/3/jobs?filter=all&per_page=100":
              { jobs: [...full, ...partial] },
            "repos/CopilotKit/OpenBot/actions/runs/1/jobs?filter=all&per_page=100":
              {
                jobs: [
                  ...full,
                  { name: "tests (changed files)", conclusion: "skipped" },
                ],
              },
          };
        },
      });
      expect(JSON.parse(result.browser_tests)).toEqual([app]);
      expect(JSON.parse(result.desktop_browser_tests)).toEqual([desktop]);
      expect(result.partial).toBe("true");
      expect(result.app_browser).toBe(String(!recovered));
      expect(result.suite).toBe("false");
      expect(result.static).toBe("false");
      expect(result.build).toBe("false");
    }
  }, 15_000);

  test("historical API failure still runs changed browser files from the local PR diff", () => {
    const file = "app/tests/artifact-print-browser.test.ts";
    for (const event of ["pull_request", "merge_group"] as const) {
      const result = actionsDecision({
        event,
        commits: [{ [file]: "process.env.OPENBOT_APP_BROWSER" }],
        responses: () => ({}),
      });
      expect(result.suite).toBe("true");
      expect(JSON.parse(result.browser_tests)).toEqual([file]);
      expect(result.partial).toBe("true");
    }
  });

  test("unreadable historical evidence and local changes fail the changes job", () => {
    actionsDecision({
      event: "pull_request",
      commits: [
        {
          "app/tests/artifact-print-browser.test.ts":
            "process.env.OPENBOT_APP_BROWSER",
        },
      ],
      base: "b".repeat(40),
      expectFailure: true,
      responses: () => ({}),
    });
  });
  test("passing checks on later job pages remain reusable after partial reruns", () => {
    const result = actionsDecision({
      event: "pull_request",
      proof: true,
      responses: (sha) => ({
        [`repos/CopilotKit/OpenBot/actions/runs?head_sha=${sha}&per_page=100`]:
          {
            workflow_runs: [
              {
                id: 1,
                path: ".github/workflows/ci.yml",
                event: "pull_request",
                run_attempt: 3,
                head_repository: { full_name: "CopilotKit/OpenBot" },
              },
            ],
          },
        "repos/CopilotKit/OpenBot/actions/runs/1/jobs?filter=all&per_page=100":
          [
            {
              jobs: Array.from({ length: 100 }, () => ({
                name: "app (real browser)",
                conclusion: "failure",
              })),
            },
            { jobs: API_BASELINE_JOBS },
          ],
      }),
    });
    expect(result.suite).toBe("false");
    expect(result.app_browser).toBe("false");
    expect(result.app_browser_webkit).toBe("false");
  });
  test("first attempts and successful partial reruns reuse the run-scoped checkout proof", () => {
    for (const attempt of [1, 2]) {
      const result = actionsDecision({
        event: "pull_request",
        proof: true,
        responses: (sha) => ({
          [`repos/CopilotKit/OpenBot/actions/runs?head_sha=${sha}&per_page=100`]:
            {
              workflow_runs: [
                {
                  id: 1,
                  path: ".github/workflows/ci.yml",
                  event: "pull_request",
                  run_attempt: attempt,
                  head_repository: { full_name: "CopilotKit/OpenBot" },
                },
              ],
            },
          "repos/CopilotKit/OpenBot/actions/runs/1/jobs?filter=all&per_page=100":
            { jobs: API_BASELINE_JOBS },
        }),
      });
      expect(result.suite).toBe("false");
      expect(result.static).toBe("false");
    }
  });

  test("missing or malformed artifacts cannot stand in for a tested checkout", () => {
    for (const proof of [false, "not a commit"]) {
      const result = actionsDecision({
        event: "pull_request",
        proof,
        responses: (sha) => ({
          [`repos/CopilotKit/OpenBot/actions/runs?head_sha=${sha}&per_page=100`]:
            {
              workflow_runs: [
                {
                  id: 1,
                  path: ".github/workflows/ci.yml",
                  event: "pull_request",
                  run_attempt: 2,
                  head_repository: { full_name: "CopilotKit/OpenBot" },
                },
              ],
            },
          "repos/CopilotKit/OpenBot/actions/runs/1/jobs?filter=all&per_page=100":
            { jobs: API_BASELINE_JOBS },
        }),
      });
      expect(result.suite).toBe("true");
      expect(result.static).toBe("true");
    }
  });

  test("the proof uploader uses the same run-scoped name across attempts", () => {
    const workflow = Bun.YAML.parse(
      readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8"),
    ) as {
      jobs: {
        changes: { steps: { uses?: string; with?: { name?: string } }[] };
      };
    };
    const artifact = workflow.jobs.changes.steps.find((step) =>
      step.uses?.startsWith("actions/upload-artifact@"),
    );
    expect(artifact?.with?.name).toBe(
      `ci-tested-tree-${expression("github.run_id")}`,
    );
  });

  const head = "a".repeat(40);
  const merge = "b".repeat(40);
  test("CI's PR run requires its recorded merge commit, with no fallback to its head", () => {
    expect(testedCheckout("ci", head, "pull_request")).toBeUndefined();
    expect(testedCheckout("ci", head, "pull_request", `${merge}\n`)).toBe(
      merge,
    );
    for (const invalid of ["", "main", "b".repeat(39), `${merge}\n${head}`]) {
      expect(
        testedCheckout("ci", head, "pull_request", invalid),
      ).toBeUndefined();
    }
  });
  test("main and merge groups prove their SHA, and Desktop explicitly tests the PR head", () => {
    expect(testedCheckout("ci", head, "push")).toBe(head);
    expect(testedCheckout("ci", head, "merge_group")).toBe(head);
    expect(testedCheckout("desktop", head, "pull_request")).toBe(head);
    expect(
      testedCheckout("ci", head, "pull_request_target", merge),
    ).toBeUndefined();
  });
});

describe("main's run of a push", () => {
  const SHA = "cad6dc08eb158054ed3fc37c0aa7b9d0cb3dc4eb";
  const REPOSITORY = "CopilotKit/OpenBot";
  /** CI's runs at a commit, as the Actions API lists them; the merge queue's by default. */
  const ciRun = (overrides: Partial<CiRun> = {}): CiRun => ({
    id: 46561913641,
    html_url: "https://github.com/CopilotKit/OpenBot/actions/runs/46561913641",
    path: ".github/workflows/ci.yml",
    event: "merge_group",
    head_branch:
      "gh-readonly-queue/main/pr-2581-bff854d1ab9cc25580bd3efa3308a7f954069c5c",
    head_sha: SHA,
    status: "completed",
    conclusion: "success",
    head_repository: { full_name: REPOSITORY },
    ...overrides,
  });
  const everyJob = [...CI_RULES.map((rule) => rule.output), "suite"].sort();

  test("main runs the macOS startup omitted by a queue that ran Windows startup", () => {
    const decision = decideMainPush(
      [ciRun()],
      SHA,
      REPOSITORY,
      ["app/src/main.tsx"],
      () => [{ name: "startup (windows-latest)", conclusion: "success" }],
    );
    expect(running(decision)).toEqual(["startup"]);
  });

  test("main reuses a queue's safely skipped startup", () => {
    const decision = decideMainPush(
      [ciRun()],
      SHA,
      REPOSITORY,
      ["app/src/main.tsx"],
      () => [{ name: "startup (windows-latest)", conclusion: "skipped" }],
    );
    expect(running(decision)).toEqual([]);
  });

  test("main reuses an explicitly skipped whole startup matrix", () => {
    const decision = decideMainPush([ciRun()], SHA, REPOSITORY, [], () => [
      { name: `startup (${expression("matrix.os")})`, conclusion: "skipped" },
    ]);
    expect(running(decision)).toEqual([]);
  });

  test("main runs startup when queue jobs are missing or unreadable", () => {
    for (const read of [
      () => [],
      () => {
        throw new Error("unreadable jobs");
      },
    ]) {
      expect(
        decideMainPush([ciRun()], SHA, REPOSITORY, [], read).run.startup,
      ).toBe(true);
    }
  });

  test("main reads every page of actual queue jobs and handles unreadable results", () => {
    for (const conclusion of ["success", "skipped", undefined]) {
      const result = actionsDecision({
        event: "push",
        responses: (sha) => ({
          [`repos/CopilotKit/OpenBot/actions/workflows/ci.yml/runs?head_sha=${sha}&event=merge_group&per_page=100`]:
            { workflow_runs: [ciRun({ id: 1, head_sha: sha })] },
          [`repos/CopilotKit/OpenBot/compare/${"b".repeat(40)}...${sha}`]: {
            files: [{ filename: "app/src/main.tsx" }],
          },
          ...(conclusion
            ? {
                "repos/CopilotKit/OpenBot/actions/runs/1/jobs?filter=all&per_page=100":
                  [
                    { jobs: [{ name: "build", conclusion: "success" }] },
                    {
                      jobs: [{ name: "startup (windows-latest)", conclusion }],
                    },
                  ],
              }
            : {}),
        }),
      });
      expect(result.startup).toBe(conclusion === "skipped" ? "false" : "true");
      expect(result.suite).toBe("false");
    }
  });

  test("the latest attempt's explicit startup skip supersedes older queue attempts", () => {
    const result = decideMainPush([ciRun()], SHA, REPOSITORY, [], () => [
      {
        name: "startup (windows-latest)",
        conclusion: "success",
        run_attempt: 1,
      },
      {
        name: "startup (windows-latest)",
        conclusion: "skipped",
        run_attempt: 2,
      },
    ]);
    expect(result.run.startup).toBe(false);
  });

  test("a commit the merge queue passed runs none of the checks again, and names the queue's run", () => {
    const decision = decideMainPush(
      [ciRun()],
      SHA,
      REPOSITORY,
      ["app/src/lib/marks.ts"],
      () => [{ name: "startup (windows-latest)", conclusion: "skipped" }],
    );
    expect(running(decision)).toEqual([]);
    expect(decision.queueRun?.html_url).toBe(
      "https://github.com/CopilotKit/OpenBot/actions/runs/46561913641",
    );
    expect(decision.reasons[0]).toContain(
      "Tested in the merge queue: https://github.com/CopilotKit/OpenBot/actions/runs/46561913641",
    );
  });

  test("a commit whose queue run failed, was cancelled or is still going runs everything", () => {
    for (const run of [
      ciRun({ conclusion: "failure" }),
      ciRun({ conclusion: "cancelled" }),
      ciRun({ status: "in_progress", conclusion: null }),
    ]) {
      const decision = decideMainPush([run], SHA, REPOSITORY, []);
      expect(running(decision)).toEqual(everyJob);
      expect(decision.queueRun).toBeUndefined();
    }
  });

  test("a commit the queue never tested (an admin's merge, a direct push) runs everything", () => {
    for (const runs of [
      [],
      // main's own run, a queue run of another commit or of another branch's queue: none stands in.
      [ciRun({ event: "push", head_branch: "main" })],
      [ciRun({ head_sha: "b".repeat(40) })],
      [ciRun({ head_branch: "gh-readonly-queue/release/1.2/pr-7-abc" })],
      [ciRun({ head_repository: { full_name: "someone/OpenBot" } })],
      [ciRun({ path: ".github/workflows/desktop.yml" })],
    ]) {
      const decision = decideMainPush(runs, SHA, REPOSITORY, []);
      expect(running(decision)).toEqual(everyJob);
      expect(decision.queueRun).toBeUndefined();
    }
  });

  test("a queue-tested push still runs the jobs whose cache key it changed", () => {
    expect(
      running(
        decideMainPush(
          [ciRun()],
          SHA,
          REPOSITORY,
          ["mobile/package-lock.json"],
          () => [{ name: "startup (windows-latest)", conclusion: "skipped" }],
        ),
      ),
    ).toEqual(["mobile"]);
    expect(
      running(
        decideMainPush(
          [ciRun()],
          SHA,
          REPOSITORY,
          ["agent-crewai/requirements.txt"],
          () => [{ name: "startup (windows-latest)", conclusion: "skipped" }],
        ),
      ),
    ).toEqual(["python_harness"]);
    // Files it could not read run every job that writes a cache, never a check it can skip less.
    expect(
      running(decideMainPush([ciRun()], SHA, REPOSITORY, undefined)),
    ).toEqual(["mobile", "python_harness", "startup"]);
  });

  test("ci.yml: every job that writes an Actions cache is one main keeps when it skips", () => {
    // A cache written by a merge group is read only by its own ref, gone once it merges, so main
    // writes them. `changes` writes Bun's on Linux itself, and `component dockerfile` the images'.
    const parsed = Bun.YAML.parse(
      readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8"),
    ) as {
      jobs: Record<
        string,
        {
          if?: string;
          "runs-on"?: string;
          strategy?: { matrix?: { os?: string[] } };
          steps?: { uses?: string; with?: Record<string, unknown> }[];
        }
      >;
    };
    const keptBy = new Map(
      CACHE_WRITERS.map((writer) => [writer.output, writer]),
    );
    for (const [id, job] of Object.entries(parsed.jobs)) {
      if (id === "changes" || !job.if?.includes("needs.changes.outputs."))
        continue;
      const output = /needs\.changes\.outputs\.(\w+)/.exec(job.if)?.[1] ?? "";
      for (const step of job.steps ?? []) {
        const caches =
          (step.uses?.startsWith("actions/setup-") &&
            typeof step.with?.cache === "string") ||
          (step.uses?.startsWith("oven-sh/setup-bun") &&
            step.with?.["no-cache"] !== true &&
            (job.strategy?.matrix?.os ?? []).some((os) =>
              os.startsWith("macos"),
            ));
        if (caches) {
          expect({ id, kept: keptBy.has(output) }).toEqual({ id, kept: true });
        }
      }
    }
  });
});

describe("a release PR", () => {
  // Release v1.1.2 (#1905): what Create release PR wrote.
  const RELEASE: PullRequest = {
    ...PR,
    labels: ["release"],
    headRef: "release/publish/v1.1.2",
  };
  const RELEASE_FILES = [
    "CHANGELOG.md",
    "backend-images.env",
    "desktop/src-tauri/Cargo.lock",
    "desktop/src-tauri/Cargo.toml",
    "package.json",
  ];
  const RELEASE_TESTS = [
    "scripts/release-ci-gate.test.ts",
    "tests/release-policy.test.ts",
  ];

  test("of only the release files runs the lint, the tests that read them, and the API spec's support window", () => {
    const decision = decide(
      "ci",
      RELEASE,
      deps({
        passed: {},
        changes: { m0: RELEASE_FILES },
        mentions: {
          "CHANGELOG.md": RELEASE_TESTS,
          "release-policy.json": ["tests/release-policy.test.ts"],
        },
      }),
    );
    // `API spec` too: its support window counts a new deprecation from the release, so a sunset too
    // close to it fails here rather than on main once it is published (v1.2.8 skipped it, and two
    // sunsets 364 days after v1.2.8 failed main's checks after the release).
    expect(running(decision)).toEqual(["api", "partial", "static"]);
    expect(decision.tests).toEqual(RELEASE_TESTS);
  });

  test("builds no Desktop app", () => {
    const decision = decide(
      "desktop",
      RELEASE,
      deps({ passed: {}, changes: {} }),
    );
    expect(running(decision)).toEqual([]);
  });

  test("that changes more than the release files is checked like any pull request", () => {
    const decision = decide(
      "ci",
      RELEASE,
      deps({
        passed: {},
        changes: {},
        violations: ["app/src/lib/marks.ts is not a release file"],
      }),
    );
    expect(decision.run.suite).toBe(true);
    expect(decision.run.build).toBe(true);
  });

  test("from a fork, or unlabelled, is not one", () => {
    for (const pr of [
      { ...RELEASE, headRepository: "someone/OpenBot" },
      { ...RELEASE, labels: [] },
      { ...RELEASE, headRef: "release/publish/latest" },
    ]) {
      const decision = decide("ci", pr, deps({ passed: {}, changes: {} }));
      expect(decision.run.suite).toBe(true);
    }
  });
});

describe("the Desktop workflow", () => {
  const ALL_DESKTOP = DESKTOP_RULES.flatMap((rule) => rule.checks);

  test("Desktop keeps only raw PR-head history and compares the raw head", () => {
    const base = deps({ passed: {}, changes: {} });
    const result = decide(
      "desktop",
      { ...PR, head: "desktop-head", checkout: "ci-merge" },
      {
        ...base,
        ancestors: (head) => {
          expect(head).toBe("desktop-head");
          return [head];
        },
        passed: () => new Set(ALL_DESKTOP),
        diff: (from, to) => {
          expect(from).toBe("desktop-head");
          expect(to).toBe("desktop-head");
          return [];
        },
      },
    );
    expect(running(result)).toEqual([]);
  });

  test("a Desktop test-only edit gets a frozen install and Desktop types in static CI", () => {
    for (const source of [false, true]) {
      const decision = decide(
        "ci",
        PR,
        deps({
          passed: { c2: ALL_CI },
          changes: {
            c2: [
              "desktop/src/App.test.tsx",
              ...(source ? ["server/src/main.ts"] : []),
            ],
          },
        }),
      );
      expect(decision.run.static).toBe(true);
    }
    const workflow = Bun.YAML.parse(
      readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8"),
    ) as {
      jobs: {
        static: { steps: { run?: string; "working-directory"?: string }[] };
      };
    };
    const steps = workflow.jobs.static.steps;
    const check = steps.findIndex(
      (step) =>
        step["working-directory"] === "desktop" &&
        step.run === "bun run typecheck",
    );
    expect(check).toBeGreaterThanOrEqual(0);
    expect(steps.slice(0, check)).toContainEqual({
      run: "bun install --frozen-lockfile",
      "working-directory": "desktop",
    });
  });

  test("a release commit on main builds nothing; any other push, or one it cannot read, builds everything", () => {
    // v1.2.7's release commit (843b8029f): CHANGELOG.md, and package.json, backend-images.env and
    // Cargo's two files each by their version alone, which releaseFileViolations reads as no violation.
    expect(running(decideDesktopMainPush([]))).toEqual([]);
    expect(decideDesktopMainPush([]).reasons[0]).toContain("signing runs");
    for (const violations of [
      ["desktop/src/App.tsx is not a release file"],
      ["package.json changed beyond its version"],
      undefined,
    ]) {
      expect(running(decideDesktopMainPush(violations))).toEqual([
        "app",
        "core",
      ]);
    }
  });

  test("desktop.yml: the push's parent is fetched and the workflow's name passed, to tell a release commit", () => {
    const parsed = Bun.YAML.parse(
      readFileSync(join(ROOT, ".github/workflows/desktop.yml"), "utf8"),
    ) as {
      jobs: {
        changes: {
          steps: {
            id?: string;
            with?: Record<string, string>;
            env?: Record<string, string>;
          }[];
        };
      };
    };
    const steps = parsed.jobs.changes.steps;
    const checkout = steps.find((step) => step.with?.["fetch-depth"]);
    expect(checkout?.with?.["fetch-depth"]).toContain(
      "github.event_name == 'push' && '2'",
    );
    expect(
      steps.find((step) => step.id === "decide")?.env?.WORKFLOW_NAME,
    ).toContain("github.workflow");
  });

  test("a setup window test alone builds no app; a Rust change builds and lints", () => {
    const testOnly = decide(
      "desktop",
      PR,
      deps({
        passed: { c2: ALL_DESKTOP },
        changes: { c2: ["desktop/src/App.test.tsx"] },
      }),
    );
    expect(running(testOnly)).toEqual([]);
    const rust = decide(
      "desktop",
      PR,
      deps({
        passed: { c2: ALL_DESKTOP },
        changes: { c2: ["desktop/src-tauri/src/harness.rs"] },
      }),
    );
    expect(running(rust)).toEqual(["app", "core"]);
  });
});

/** A GitHub Actions expression, written so the linter does not read it as a template literal. */
const expression = (value: string) => ["$", "{{ ", value, " }}"].join("");

/** The job names a workflow's runs report, with the two matrix forms ci.yml uses expanded. */
function jobNames(workflow: string): string[] {
  const parsed = Bun.YAML.parse(
    readFileSync(join(ROOT, ".github/workflows", workflow), "utf8"),
  ) as {
    jobs: Record<
      string,
      {
        name?: string;
        uses?: string;
        strategy?: { matrix?: Record<string, unknown[]> };
      }
    >;
  };
  const names: string[] = [];
  for (const [id, job] of Object.entries(parsed.jobs)) {
    const name = job.name ?? id;
    const matrix = job.strategy?.matrix ?? {};
    const dimensions = Object.entries(matrix);
    if (dimensions.length === 0 || !name.includes("${{")) {
      names.push(name);
      continue;
    }
    let expanded = [name];
    let total = 1;
    for (const [key, listed] of dimensions) {
      // The image matrix is dynamic; its source is the published-image list.
      const values: unknown = listed;
      const choices =
        typeof values === "string" &&
        values.includes("needs.component-list.outputs.components")
          ? PUBLISHED_IMAGES
          : (values as unknown[]);
      total *= choices.length;
      expanded = expanded.flatMap((value) =>
        choices.map((choice) =>
          value.replace(expression(`matrix.${key}`), String(choice)),
        ),
      );
    }
    names.push(
      ...expanded.map((value) =>
        value.replace(expression("strategy.job-total"), String(total)),
      ),
    );
  }
  return names;
}

describe("the rules name the jobs the workflows run", () => {
  test("adding a label triggers replacement CI with the normal changes and verify jobs", () => {
    const workflow = Bun.YAML.parse(
      readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8"),
    ) as {
      on: { pull_request: { types?: string[] } | null };
      jobs: Record<string, { if?: string }>;
    };
    expect(workflow.on.pull_request?.types).toEqual([
      "opened",
      "synchronize",
      "reopened",
      "labeled",
    ]);
    expect(workflow.jobs.changes.if).toBeUndefined();
    expect(workflow.jobs.verify.if).toBe("always()");
  });
  test("the cross-browser list runs each engine in a separate job, retaining both required results", () => {
    const ci = Bun.YAML.parse(
      readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8"),
    ) as {
      jobs: Record<
        string,
        {
          strategy?: {
            matrix?: { engine?: string[]; shard?: number[] };
            "fail-fast"?: boolean;
          };
          name?: string;
          env?: Record<string, string>;
          steps: { run?: string; if?: string }[];
        }
      >;
    };
    const job = ci.jobs["app-browser-webkit"];
    expect(job.strategy?.matrix?.engine).toEqual(["Chromium", "WebKit"]);
    expect(job.strategy?.matrix?.shard).toEqual([1, 2, 3]);
    expect(job.strategy?.["fail-fast"]).toBe(false);
    expect(job.name).toBe(
      `app (real browser, ${expression("matrix.engine")}) (shard ${expression("matrix.shard")} of 3)`,
    );
    expect(job.env?.TEST_SHARD).toBe(`${expression("matrix.shard")}/3`);
    const rule = CI_RULES.find((rule) => rule.output === "app_browser_webkit");
    expect(rule?.checks).toEqual([
      "app (real browser, Chromium) (shard 1 of 3)",
      "app (real browser, Chromium) (shard 2 of 3)",
      "app (real browser, Chromium) (shard 3 of 3)",
      "app (real browser, WebKit) (shard 1 of 3)",
      "app (real browser, WebKit) (shard 2 of 3)",
      "app (real browser, WebKit) (shard 3 of 3)",
    ]);
    const clipboard = job.steps.find((step) =>
      step.run?.includes("copies with one press"),
    );
    expect(clipboard?.if).toBe(
      "matrix.engine == 'WebKit' && matrix.shard == 1",
    );
    const full = job.steps.find((step) => step.run?.includes(`"\${files[@]}"`));
    expect(full?.run).toContain(
      `--shard="$TEST_SHARD" --timings="scripts/browser-timings/$BROWSER_ENGINE.json" --update-timings "\${files[@]}"`,
    );
    expect(full?.run).toContain('OPENBOT_APP_ENGINES="$BROWSER_ENGINE"');
  });
  test("ci.yml: every check a rule waits on is a job, and the shards are the matrix's", () => {
    const names = jobNames("ci.yml");
    for (const check of ALL_CI) expect(names).toContain(check);
    expect(
      names.filter((name) => name.startsWith("tests (shard")),
    ).toHaveLength(SHARDS);
  });

  test("ci.yml: the harness matrix is every harness with tests, and the rule waits on each", () => {
    const names = jobNames("ci.yml");
    const withTests = readdirSync(ROOT)
      .filter(
        (dir) =>
          dir.startsWith("agent-") &&
          existsSync(join(ROOT, dir, "requirements-test.txt")),
      )
      .sort();
    expect([...PYTHON_HARNESSES].sort()).toEqual(withTests);
    expect(names.filter((name) => name.startsWith("python harness ("))).toEqual(
      PYTHON_HARNESSES.map((harness) => `python harness (${harness})`),
    );
  });

  test("ci.yml: each real-browser job's Playwright image is the playwright-core the root pins", () => {
    // The image's browsers are the builds of its own Playwright version, and playwright-core
    // launches only its own builds, so a bump of one without the other fails the job.
    const parsed = Bun.YAML.parse(
      readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8"),
    ) as { jobs: Record<string, { env?: Record<string, string> }> };
    const root = JSON.parse(
      readFileSync(join(ROOT, "package.json"), "utf8"),
    ) as { dependencies?: Record<string, string> };
    const version = root.dependencies?.["playwright-core"];
    expect(version).toMatch(/^\d+\.\d+\.\d+$/);
    for (const job of [
      "app-browser",
      "app-browser-webkit",
      "app-browser-desktop",
    ]) {
      expect(parsed.jobs[job]?.env?.PLAYWRIGHT_IMAGE ?? "").toMatch(
        new RegExp(
          `^mcr\\.microsoft\\.com/playwright:v${version?.replaceAll(".", "\\.")}-noble@sha256:[0-9a-f]{64}$`,
        ),
      );
    }
  });

  test("ci.yml: runs for main's merge queue, where `verify` is the check it waits on", () => {
    // main merges through a merge queue, which waits for `verify` on each merge group. Without the
    // merge_group trigger no run reports it there, and every queued pull request waits until the
    // queue's timeout removes it.
    const parsed = Bun.YAML.parse(
      readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8"),
    ) as {
      on: Record<string, unknown>;
      jobs: Record<string, { name?: string; if?: string }>;
    };
    expect(Object.keys(parsed.on)).toContain("merge_group");
    expect(parsed.jobs.verify?.name).toBe("verify");
    expect(parsed.jobs.verify?.if).toBe("always()");
  });

  test("ci.yml: every download from github.com is retried on any error", () => {
    // github.com's release downloads answered some runs HTTP 618 on 30 November. curl's plain
    // --retry counts only a few status codes as transient, so it failed the job at once, and in
    // the merge queue a failed run removes every pull request in its group.
    const parsed = Bun.YAML.parse(
      readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8"),
    ) as { jobs: Record<string, { steps?: { run?: string }[] }> };
    const downloads = Object.values(parsed.jobs)
      .flatMap((job) => job.steps ?? [])
      .flatMap((step) => (step.run ?? "").split("\n"))
      .filter((line) => /\bcurl\b.*https:\/\/github\.com\//.test(line));
    expect(downloads.length).toBeGreaterThan(0);
    for (const line of downloads)
      expect(line).toMatch(/--retry \d+ --retry-all-errors/);
  });

  test("ci.yml: each real-browser job runs its files side by side, in one step", () => {
    // The WebKit job began with one file and no --parallel. Files were added to its list, and as
    // steps of their own, until it ran 30 files in two engines one after another: 35 minutes, the
    // whole length of a run. A run narrowed to some of a file's tests (-t) is the one exception.
    const parsed = Bun.YAML.parse(
      readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8"),
    ) as { jobs: Record<string, { steps?: { run?: string }[] }> };
    for (const job of [
      "app-browser",
      "app-browser-webkit",
      "app-browser-desktop",
    ]) {
      const lists = (parsed.jobs[job]?.steps ?? [])
        .map((step) => step.run ?? "")
        .filter((run) => /\bbun test\b/.test(run) && !/\s-t\s/.test(run));
      expect({ job, steps: lists.length }).toEqual({ job, steps: 1 });
      const files = lists[0]?.match(/\S+\.test\.tsx?\b/g) ?? [];
      if (files.length > 1) {
        expect({
          job,
          parallel: /\bbun test --parallel\b/.test(lists[0] ?? ""),
        }).toEqual({
          job,
          parallel: true,
        });
      }
    }
  });

  test("ci.yml: each real-browser list names one file per line, sorted", () => {
    // The lists were one long line each, so every pull request that added a browser test changed
    // that one line, and on a busy night every such pull request conflicted with every other. One
    // file per line in order puts two additions on different lines, and git merges them.
    const parsed = Bun.YAML.parse(
      readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8"),
    ) as { jobs: Record<string, { steps?: { run?: string }[] }> };
    for (const job of ["app-browser", "app-browser-webkit"]) {
      const run = (parsed.jobs[job]?.steps ?? [])
        .map((step) => step.run ?? "")
        .find((step) => /\bbun test --parallel\b/.test(step));
      const list = run?.match(/^files=\(\n([\s\S]*?)\n\)$/m)?.[1] ?? "";
      const files = list.split("\n").map((line) => line.trim());
      expect({ job, files: files.length > 1 }).toEqual({ job, files: true });
      expect({
        job,
        lines: files.filter((file) => !/^\S+\.test\.tsx?$/.test(file)),
      }).toEqual({ job, lines: [] });
      expect({ job, files }).toEqual({ job, files: files.toSorted() });
      expect({
        job,
        outside: (run ?? "").replace(list, "").match(/\S+\.test\.tsx?\b/g),
      }).toEqual({ job, outside: null });
      expect(run).toContain(` "\${files[@]}"`);
    }
  });

  test("ci.yml: every real-browser test file is in a real-browser job, or on the shrinking list of those not yet", () => {
    // A real-browser test skips itself unless OPENBOT_APP_BROWSER=1, which only the real-browser
    // jobs set, and those jobs name their files one by one. A file nobody named never ran in CI:
    // approval-answered-layout.test.tsx failed all 8 of its cases on main for days (a later change
    // folded the answer it looks for into its turn's work line) and nothing went red. A new file has
    // to be named in a job; the files below were never named when this rule came in, and come off
    // this list as each is made to pass and named. A name left here once its file is named, or
    // gone, fails too, so the list only shrinks.
    const NOT_YET_IN_CI = [
      // Loads the built print page the export worker serves: it waits for a build step in its job.
      "app/tests/artifact-print-browser.test.ts",
    ];
    const ci = readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8");
    const browserTests = ["app/tests", "extension/tests"].flatMap((dir) =>
      readdirSync(join(ROOT, dir), { recursive: true, encoding: "utf8" })
        .filter((file) => /\.test\.tsx?$/.test(file))
        .map((file) => `${dir}/${file}`)
        .filter((file) =>
          readFileSync(join(ROOT, file), "utf8").includes(
            "OPENBOT_APP_BROWSER",
          ),
        ),
    );
    const named = (file: string) =>
      new RegExp(`(^|\\s)${file.replaceAll(".", "\\.")}(\\s|$)`, "m").test(ci);
    expect(
      browserTests.filter(
        (file) => !named(file) && !NOT_YET_IN_CI.includes(file),
      ),
    ).toEqual([]);
    expect(
      NOT_YET_IN_CI.filter(
        (file) => !browserTests.includes(file) || named(file),
      ),
    ).toEqual([]);
  });

  test("ci.yml: every test file that runs in WebKit takes `test` from renderer-crash.ts, not bun's", () => {
    // WebKit on Linux crashes its own renderer under CI's load, and the test that had a page open
    // fails with "Target page, context or browser has been closed" for nothing it checks. On
    // 3 December that failed the 1.2.10 release run three times, on a file still on bun's `test`,
    // and failed other WebKit shards on pull requests. renderer-crash.ts's `test` runs a test the
    // renderer crashed in again and fails on anything else, so every file WebKit runs takes it:
    // the files a ci.yml step runs in WebKit, and every app browser test that reads
    // OPENBOT_APP_ENGINES, which `tests (changed files)` runs in WebKit when it changes.
    const EXEMPT = [
      // Proves the retry itself, by crashing a renderer in a process of its own: retrying it would
      // hide the failure it exists to catch.
      "app/tests/renderer-crash.test.ts",
      // The desktop's own jobs install only the desktop's dependencies and typecheck this file,
      // and renderer-crash.ts is typed by the root's Playwright. Only one of its tests runs in
      // WebKit (`-t`).
      "desktop/src/setupLayout.browser.test.ts",
    ];
    const parsed = Bun.YAML.parse(
      readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8"),
    ) as { jobs: Record<string, { steps?: { run?: string }[] }> };
    const inWebKit = Object.values(parsed.jobs)
      .flatMap((job) => job.steps ?? [])
      .map((step) => step.run ?? "")
      // The cross-browser list names its engine by the matrix's BROWSER_ENGINE, WebKit in one leg.
      .filter((run) =>
        /OPENBOT_APP_ENGINES?=(?:\S*\bwebkit\b|"\$BROWSER_ENGINE")/.test(run),
      )
      .flatMap((run) => {
        const folder = run.match(
          /--workdir "\$GITHUB_WORKSPACE\/([^"]+)"/,
        )?.[1];
        return (run.match(/\S+\.test\.tsx?\b/g) ?? []).map((file) =>
          folder ? `${folder}/${file}` : file,
        );
      });
    const askForEngines = ["app/tests", "extension/tests"].flatMap((dir) =>
      readdirSync(join(ROOT, dir), { recursive: true, encoding: "utf8" })
        .filter((file) => /\.test\.tsx?$/.test(file))
        .map((file) => `${dir}/${file}`)
        .filter((file) => isBrowserFile(file))
        .filter((file) => readTracked(file)?.includes("OPENBOT_APP_ENGINES")),
    );
    const files = [...new Set([...inWebKit, ...askForEngines])]
      .filter((file) => !EXEMPT.includes(file))
      .sort();
    // The WebKit job's list alone is over a hundred files.
    expect(files.length).toBeGreaterThan(100);
    const names = (source: string, from: RegExp) =>
      [...source.matchAll(/^import\s*\{([^}]*)\}\s*from\s*"([^"]+)";/gm)]
        .filter(([, , path]) => from.test(path ?? ""))
        .flatMap(([, list]) => (list ?? "").split(","))
        .map((name) => name.trim().split(/\s+as\s+/)[0]);
    const onBunsTest = files.filter((file) => {
      const source = readTracked(file);
      if (source === undefined) return true;
      const fromBun = names(source, /^bun:test$/);
      const fromRetry = names(source, /(^|\/)renderer-crash$/);
      return (
        fromBun.includes("test") ||
        fromBun.includes("it") ||
        !fromRetry.includes("test")
      );
    });
    expect(onBunsTest).toEqual([]);
    // An exemption is for a file WebKit runs, kept off the retry on purpose.
    expect(EXEMPT.filter((file) => !inWebKit.includes(file))).toEqual([]);
  });

  test("ci.yml: the WebKit list fits a fork's 4-core runner and keeps the larger runners' settings", () => {
    // On a fork's standard runner, eight workers timed tests out and crashed WebKit's renderer on
    // every outside pull request that touched the app. There it runs two at a time with more time
    // per test; on the 16-core runners it stays at eight, 5 seconds and 30 minutes.
    const parsed = Bun.YAML.parse(
      readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8"),
    ) as {
      jobs: Record<
        string,
        {
          "runs-on"?: string;
          "timeout-minutes"?: string | number;
          env?: Record<string, string>;
          steps?: { run?: string }[];
        }
      >;
    };
    const job = parsed.jobs["app-browser-webkit"];
    const fork =
      "github.event_name == 'pull_request' && github.event.pull_request.head.repo.full_name != github.repository";
    expect(job?.["runs-on"]).toBe(
      `\${{ ${fork} && 'ubuntu-latest' || 'openbot-ubuntu-16core' }}`,
    );
    expect(job?.env?.TEST_WORKERS).toBe(`\${{ ${fork} && '2' || '8' }}`);
    expect(job?.env?.TEST_TIMEOUT_MS).toBe(
      `\${{ ${fork} && '15000' || '5000' }}`,
    );
    expect(String(job?.["timeout-minutes"])).toBe(
      `\${{ ${fork} && 60 || 30 }}`,
    );
    const list = (job?.steps ?? [])
      .map((step) => step.run ?? "")
      .find((run) => /\bbun test --parallel\b/.test(run));
    expect(list).toContain(
      'bun test --parallel="$TEST_WORKERS" --timeout="$TEST_TIMEOUT_MS" ',
    );
  });

  test("desktop.yml: core, each platform the shared build makes, and the live tests beside them", () => {
    const names = jobNames("desktop.yml");
    expect(names).toContain("core");
    const parsed = Bun.YAML.parse(
      readFileSync(join(ROOT, ".github/workflows/desktop.yml"), "utf8"),
    ) as {
      jobs: {
        app: { with: { platforms: string } };
        live: { if: string };
      };
    };
    const platforms = JSON.parse(parsed.jobs.app.with.platforms) as string[];
    const live = names.filter((name) => name.startsWith("live ("));
    expect(live.length).toBeGreaterThan(0);
    expect(DESKTOP_RULES.find((rule) => rule.output === "app")?.checks).toEqual(
      [...platforms.map((platform) => `app / app (${platform})`), ...live],
    );
    // The live jobs stand on the app's gate, so a commit that skips the builds skips them too.
    expect(parsed.jobs.live.if).toBe("needs.changes.outputs.app == 'true'");
  });

  // The Docker regression tests moved out of the Linux build into desktop.yml's live jobs. Every
  // suite still runs, and runs once.
  test("desktop.yml's live jobs run every Docker regression suite once", () => {
    const parsed = Bun.YAML.parse(
      readFileSync(join(ROOT, ".github/workflows/desktop.yml"), "utf8"),
    ) as {
      jobs: {
        live: {
          strategy: { matrix: { suite: string[] } };
          steps: { if?: string; run?: string }[];
        };
      };
    };
    const { suite } = parsed.jobs.live.strategy.matrix;
    const runs = parsed.jobs.live.steps.filter((step) =>
      step.run?.includes("--ignored"),
    );
    expect(
      runs.map((step) => step.run?.match(/--lib (\S+) --/)?.[1]).sort(),
    ).toEqual([
      "ai_connection::tests::real_engine",
      "host_access::live",
      "local_eval::stack_lost_live::engine",
      "local_images::live",
      "netavark_rules::live",
      "update_ready::live",
    ]);
    for (const step of runs) {
      expect(suite.map((name) => `matrix.suite == '${name}'`)).toContain(
        step.if,
      );
    }
    for (const name of suite) {
      expect(runs.some((step) => step.if === `matrix.suite == '${name}'`)).toBe(
        true,
      );
    }
  });
});
