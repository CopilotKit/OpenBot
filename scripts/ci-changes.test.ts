import { describe, expect, setDefaultTimeout, test } from "bun:test";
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
  BROWSER_JOBS as BROWSER_JOB_IDS,
  type BrowserJob,
  browserFilesAt,
  discoveryLine,
  IN_NO_JOB,
} from "./browser-files";
import {
  browserEngines,
  type Change,
  CI_RULES,
  DESKTOP_RULES,
  type Deps,
  decide,
  decideDesktopMainPush,
  isBrowserTest,
  isBunTest,
  isCode,
  isDocs,
  isIgnored,
  isTestFile,
  ownBase,
  PUBLISHED_IMAGES,
  type PullRequest,
  PYTHON_HARNESSES,
  rulesOf,
  SHARDS,
  SUITE_RULE,
  TESTED_CHECKOUT_STEP,
  testedCheckout,
  WEBKIT_LABELS,
  WEBKIT_SHARDS,
} from "./ci-changes";

// It starts real processes (scripts/test-timeouts.ts): 5x its slowest test (4,299 ms on a laptop), at least 15 s, not bun's default 5 s.
setDefaultTimeout(25_000);

const ROOT = join(import.meta.dir, "..");

/** Every check a full CI run passes, by the job names the Actions API reports. */
const ALL_CI = [...CI_RULES, SUITE_RULE].flatMap((rule) => rule.checks);
const API_BASELINE_JOBS = [
  ...[...new Set(ALL_CI)].map((name) => ({ name, conclusion: "success" })),
  { name: "tests (changed files)", conclusion: "skipped" },
];

/** The tests that name CHANGELOG.md, as `git grep -l CHANGELOG.md -- '*.test.ts'` finds them. */
const NAME_CHANGELOG = [
  "scripts/release-candidate-check.test.ts",
  "scripts/release-ci-gate.test.ts",
  "scripts/release-prepare.test.ts",
  "shared/tests/api-deprecations.test.ts",
];

/** #2654, the change whose CHANGELOG.md line collided with #2646: its files as GitHub lists them. */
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

/**
 * How long a run of the real CLI may take before the test kills it. A run that waited out a stall
 * is killed here, with no exit code, and fails on that rather than on how long it took.
 */
const CLI_OUTER_BOUND_MS = 60_000;

/**
 * What a loaded machine did to each `gh` call of these tests, measured on a shared Mac: 500 to
 * 850 ms a call, where an idle one takes a few. Two such calls spent a 1 s history budget before
 * the run reached the Git probe, and seven decisions in a row outlasted their test's 15 s.
 */
const LOADED_GH_CALL_MS = 500;

/** The remote CI's whole checkout (ci.yml, never a partial clone) fetches from. */
type Remote = {
  /** Never answers, as a stalled network: each contact waits until its client is gone. */
  stalls?: boolean;
  /** The local Git command each contact came from, in order: `fetch`, or the command that lazily fetched. */
  contacts: string[];
};

/** Runs `git` in `cwd`, without the test's PATH shims. */
async function gitIn(cwd: string, ...args: string[]): Promise<string> {
  const proc = Bun.spawn(["git", "-c", "commit.gpgsign=false", ...args], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (code !== 0) throw new Error(`git ${args.join(" ")}: ${err}`);
  return out.trim();
}

/** The file name the fake `gh` serves an endpoint's recorded response from. */
const responseFile = (endpoint: string) =>
  endpoint.replace(/[^A-Za-z0-9._-]/g, "_");

/**
 * The fake `gh`: it answers from files written before the run, so a call costs one shell, not a
 * runtime's start. It keeps the real CLI's contract: `api` prints the endpoint's JSON (an array of
 * every page with `--paginate --slurp`) or fails, and `run download` (an artifact: the run's
 * artifacts, then the archive) fails, as for a run with no such artifact. Each REST request the real
 * CLI would make is a line in `requests`: one a call, one a page with `--paginate`, two for
 * `run download`.
 */
const FAKE_GH = `#!/bin/bash
F="$CI_FIXTURE"
# Timed on purpose: a loaded runner's slow API, to show no decision depends on how slow it is.
if [ -n "$CI_GH_DELAY" ]; then sleep "$CI_GH_DELAY"; fi
if [ "$1" = run ] && [ "$2" = download ]; then
  printf 'run download %s\\nrun download %s\\n' "$3" "$3" >> "$F/requests"
  exit 1
fi
endpoint=""; slurp=""; paginate=""
for arg in "$@"; do
  case "$arg" in
    repos/*) [ -z "$endpoint" ] && endpoint="$arg" ;;
    --slurp) slurp=".slurp" ;;
    --paginate) paginate=1 ;;
  esac
done
case "$endpoint" in */actions/runs*) : > "$F/history-called" ;; esac
file="$F/responses/\${endpoint//[^A-Za-z0-9._-]/_}$slurp.json"
if [ -n "$endpoint" ] && [ -f "$file" ] && [ -n "$paginate" ] && [ -n "$slurp" ]; then
  # One request a page: the slurped file is the array of pages.
  pages=$(grep -o '"jobs":' "$file" | wc -l)
  [ "$pages" -gt 0 ] || pages=1
  for _ in $(seq 1 "$pages"); do echo "$endpoint" >> "$F/requests"; done
else
  echo "$endpoint" >> "$F/requests"
fi
[ -n "$endpoint" ] && [ -f "$file" ] || exit 1
cat "$file"
`;

/**
 * How many runs of the CLI go at once. Side by side, a test of several states takes a few runs'
 * time rather than their sum; more at once would be a burst of processes that starves the test
 * files a CI runner runs beside this one (the guards job runs four groups of files in parallel).
 */
const CLI_RUNS_AT_ONCE = 3;
let cliRuns = 0;
const waitingForARun: (() => void)[] = [];

/** Holds one of the CLI's places until `work` ends, waiting for one if all are taken. */
async function inACliPlace<T>(work: () => Promise<T>): Promise<T> {
  if (cliRuns < CLI_RUNS_AT_ONCE) cliRuns++;
  else await new Promise<void>((resolve) => waitingForARun.push(resolve));
  try {
    return await work();
  } finally {
    // The place passes straight to the next waiting run, or is given back.
    const next = waitingForARun.shift();
    if (next) next();
    else cliRuns--;
  }
}

/** Runs the real Actions entry point with a local repository and recorded GitHub responses. */
function actionsDecision(
  options: Parameters<typeof runActionsDecision>[0],
): Promise<Record<string, string>> {
  return inACliPlace(() => runActionsDecision(options));
}

async function runActionsDecision(options: {
  event: "pull_request" | "push";
  workflow?: "ci" | "desktop";
  responses: (sha: string, commits: string[]) => Record<string, unknown>;
  proof?: boolean | string;
  proofs?: (commits: string[]) => Record<string, string>;
  commits?: Record<string, string | null>[];
  base?: string;
  baseIndex?: number;
  expectFailure?: boolean;
  historyBudgetMs?: number;
  /** How long each `gh` call takes first: the API of a loaded machine. */
  ghDelayMs?: number;
  /**
   * The checkout is a clone of this remote, and the run's checkout proof
   * (`ci-tested-tree-1`) is a commit only the remote has, with the head's tree.
   */
  remote?: Remote;
  /**
   * CI checks out GitHub's merge of the head into `base` (its first parent), as a pull request's
   * run does: GITHUB_SHA is that merge, a commit no run is listed under.
   */
  merge?: boolean;
  /** Filled with the REST requests the run made, as the fake `gh` counts them. */
  requests?: string[];
}): Promise<Record<string, string>> {
  const root = mkdtempSync(join(tmpdir(), "openbot-ci-changes-test-"));
  try {
    const repo = join(root, "repo");
    const bin = join(root, "bin");
    const fixture = join(root, "fixture");
    for (const directory of [
      repo,
      bin,
      join(fixture, "responses"),
      join(fixture, "proofs"),
    ])
      mkdirSync(directory, { recursive: true });
    const git = (...args: string[]) => gitIn(repo, ...args);
    const author = ["-c", "user.name=CI", "-c", "user.email=ci@example.test"];
    await git("init", "--quiet");
    await git(...author, "commit", "--quiet", "--allow-empty", "-m", "test");
    const commits = [await git("rev-parse", "HEAD")];
    for (const files of options.commits ?? []) {
      for (const [file, content] of Object.entries(files)) {
        if (content === null) {
          rmSync(join(repo, file), { force: true });
          continue;
        }
        mkdirSync(dirname(join(repo, file)), { recursive: true });
        writeFileSync(join(repo, file), content);
      }
      await git("add", "--all");
      await git(...author, "commit", "--quiet", "-m", "next");
      commits.push(await git("rev-parse", "HEAD"));
    }
    const sha = commits.at(-1) as string;
    const repository = "CopilotKit/OpenBot";

    const proofs = { ...options.proofs?.(commits) };
    if (options.proof && proofs["ci-tested-tree-1"] === undefined)
      proofs["ci-tested-tree-1"] =
        typeof options.proof === "string" ? options.proof : sha;
    if (options.remote) {
      const realGit = Bun.which("git");
      if (!realGit) throw new Error("git is not installed");
      // The remote has the checkout's history and one commit more: the tested merge, which CI's
      // checkout never fetched, with the head's tree so the proof covers everything.
      const origin = join(root, "origin.git");
      await gitIn(root, "clone", "--quiet", "--bare", repo, origin);
      const testedBase = await gitIn(
        origin,
        ...author,
        "commit-tree",
        `${sha}^{tree}`,
        "-m",
        "tested base",
      );
      const tested = await gitIn(
        origin,
        ...author,
        "commit-tree",
        `${sha}^{tree}`,
        "-p",
        testedBase,
        "-p",
        sha,
        "-m",
        "tested merge",
      );
      await gitIn(origin, "update-ref", "refs/heads/tested", tested);
      await gitIn(origin, "config", "uploadpack.allowAnySHA1InWant", "true");
      proofs["ci-tested-tree-1"] = tested;
      // Every contact names the local command it came from (the `git` shim below exports it).
      const contacts = join(root, "remote-contacts");
      const uploadPack = join(bin, "upload-pack");
      writeFileSync(
        uploadPack,
        `#!/bin/bash
echo "\${OPENBOT_TEST_GIT_COMMAND:-unknown}" >> ${JSON.stringify(contacts)}
if [ ${options.remote.stalls ? 1 : 0} = 1 ]; then
  # Never answers, and ends when the client closes its end of the pipe (the deadline killed the
  # fetch), so no stalled remote outlives the test. Git may start this through \`sh -c\`, so the
  # client's exit, not the parent's, is what ends it.
  exec 2>/dev/null
  while read -r -t ${(CLI_OUTER_BOUND_MS * 2) / 1000} _; do :; done
  exit 1
fi
exec ${JSON.stringify(realGit)} upload-pack "$@"
`,
      );
      chmodSync(uploadPack, 0o755);
      writeFileSync(
        join(bin, "git"),
        `#!/bin/bash
export OPENBOT_TEST_GIT_COMMAND="$1"
exec ${JSON.stringify(realGit)} "$@"
`,
      );
      chmodSync(join(bin, "git"), 0o755);
      for (const [key, value] of [
        ["remote.origin.url", origin],
        ["remote.origin.uploadpack", uploadPack],
      ])
        await git("config", key, value);
      options.remote.contacts = [];
    }

    // Model the exact-attempt Actions endpoints the production planner reads. Fixture declarations
    // may override any run or job field, including forged attempt IDs and truncated first pages.
    const responses = options.responses(sha, commits);
    const prefix = `repos/${repository}`;
    const completedStep = (name: string) => ({
      name,
      status: "completed",
      conclusion: "success",
    });
    responses[`${prefix}/issues/7/timeline?per_page=100&page=1`] ??= [];
    responses[`${prefix}/pulls/7`] ??= { draft: false };
    for (const [endpoint, data] of Object.entries(responses)) {
      const head = endpoint.match(
        /actions\/runs\?head_sha=([a-f0-9]{40})/,
      )?.[1];
      if (!head) continue;
      const { workflow_runs } = data as {
        workflow_runs: Record<string, unknown>[];
      };
      const runs = [];
      for (const fields of workflow_runs) {
        const run = {
          id: 0,
          event: "push",
          head_sha: head,
          head_branch: fields.event === "pull_request" ? "fix" : "main",
          path: ".github/workflows/ci.yml",
          workflow_id: 7,
          created_at: "2027-01-01T00:00:02Z",
          run_started_at: "2027-01-01T00:00:02Z",
          run_attempt: 1,
          status: "completed",
          conclusion: "success",
          pull_requests:
            fields.event === "pull_request"
              ? [{ number: 7, base: { ref: "main" } }]
              : [],
          ...fields,
        };
        runs.push(run);
        const jobPath = `${prefix}/actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`;
        const legacy = responses[
          `${prefix}/actions/runs/${run.id}/jobs?filter=all&per_page=100`
        ] as
          | { jobs: Record<string, unknown>[] }
          | { jobs: Record<string, unknown>[] }[]
          | undefined;
        if (!responses[jobPath] && legacy) {
          const paged = Array.isArray(legacy);
          const raw = (paged ? (legacy[0]?.jobs ?? []) : legacy.jobs).filter(
            (job) =>
              job.run_attempt === undefined ||
              job.run_attempt === run.run_attempt,
          );
          let tested = proofs[`ci-tested-tree-${run.id}`];
          if (tested && /^[a-f0-9]{40}$/.test(tested) && !options.remote) {
            const testedBase =
              commits[0] === head
                ? await git(
                    ...author,
                    "commit-tree",
                    `${tested}^{tree}`,
                    "-m",
                    "tested base",
                  )
                : (commits[0] as string);
            tested = await git(
              ...author,
              "commit-tree",
              `${tested}^{tree}`,
              "-p",
              testedBase,
              "-p",
              head,
              "-m",
              "tested merge",
            );
          }
          if (run.event === "pull_request" && tested) {
            const baseline = [
              "changes",
              "budget (cost of a push)",
              "watched workflows",
              "server serves this commit",
            ];
            raw.push({
              name: "changes",
              conclusion: "success",
              steps: [
                completedStep(`Tested checkout ${tested}`),
                completedStep("Ready CI plan: synchronize PR 7 into main"),
              ],
            });
            raw.push(
              ...baseline
                .slice(1)
                .map((name) => ({ name, conclusion: "success" })),
            );
            raw.push({
              name: "verify",
              conclusion: "success",
              steps: [
                completedStep("Require current ready validation"),
                completedStep(
                  `CI validation: synchronize PR 7 into main checkout ${tested}`,
                ),
                completedStep(
                  `CI coverage: ${JSON.stringify([...new Set([...baseline, ...raw.filter((job) => job.conclusion === "success" && job.name !== "verify").map((job) => job.name)])])}`,
                ),
              ],
            });
          }
          if (
            run.event === "pull_request" &&
            !raw.some((job) =>
              String(job.name).startsWith("Validation event: "),
            )
          )
            raw.push({
              name: `Validation event: ready synchronize PR 7 at 2027-01-01T00:00:01Z into main base ${commits[0]}`,
              conclusion: "skipped",
            });
          if (
            raw.some(
              (job) =>
                job.conclusion === "failure" || job.conclusion === "cancelled",
            ) &&
            fields.conclusion === undefined
          )
            run.conclusion = "failure";
          responses[jobPath] = {
            total_count:
              raw.length +
              (paged
                ? legacy.slice(1).reduce((n, page) => n + page.jobs.length, 0)
                : 0),
            jobs: raw.map((job, index) => ({
              id: index + 1,
              run_id: run.id,
              run_attempt: run.run_attempt,
              status: "completed",
              head_sha: run.head_sha,
              ...(job.name === "API spec"
                ? {
                    steps: [
                      completedStep("The generated clients match the spec"),
                      completedStep(
                        "The live channels' breaking-change check works",
                      ),
                    ],
                  }
                : {}),
              ...job,
            })),
          };
        }
        responses[`${prefix}/actions/runs/${run.id}`] ??= run;
      }
      responses[endpoint] = {
        ...(data as object),
        workflow_runs: runs,
        total_count: runs.length,
      };
    }
    let checkout = sha;
    if (options.merge) {
      const base = options.base ?? commits[options.baseIndex ?? 0];
      checkout = await git(
        ...author,
        "commit-tree",
        `${sha}^{tree}`,
        "-p",
        base as string,
        "-p",
        sha,
        "-m",
        "Merge head into base",
      );
    }
    for (const [endpoint, response] of Object.entries(responses)) {
      const file = join(fixture, "responses", responseFile(endpoint));
      const payload =
        Array.isArray(response) && !endpoint.includes("/timeline?")
          ? response[0]
          : response;
      writeFileSync(`${file}.json`, `${JSON.stringify(payload)}\n`);
      writeFileSync(
        `${file}.slurp.json`,
        `${JSON.stringify(Array.isArray(response) ? response : [response])}\n`,
      );
    }
    writeFileSync(join(bin, "gh"), FAKE_GH);
    chmodSync(join(bin, "gh"), 0o755);

    const event = join(root, "event.json");
    writeFileSync(
      event,
      JSON.stringify({
        before: "b".repeat(40),
        pull_request: {
          number: 7,
          draft: false,
          labels: [],
          head: { ref: "fix", sha, repo: { full_name: repository } },
          base: {
            ref: "main",
            sha: options.base ?? commits[options.baseIndex ?? 0],
          },
        },
      }),
    );
    const output = join(root, "outputs");
    const cli = Bun.spawn(
      [
        process.execPath,
        join(ROOT, "scripts/ci-changes.ts"),
        options.workflow ?? "ci",
      ],
      {
        cwd: repo,
        env: {
          ...process.env,
          PATH: `${bin}:${process.env.PATH}`,
          CI_FIXTURE: fixture,
          ...(options.ghDelayMs
            ? { CI_GH_DELAY: String(options.ghDelayMs / 1000) }
            : {}),
          GITHUB_EVENT_NAME: options.event,
          GITHUB_EVENT_PATH: event,
          GITHUB_REPOSITORY: repository,
          GITHUB_SHA: checkout,
          GITHUB_REF:
            options.event === "push" ? "refs/heads/main" : "refs/pull/7/merge",
          GITHUB_RUN_ID: "2",
          WORKFLOW_NAME: options.workflow === "desktop" ? "Desktop" : "CI",
          GITHUB_OUTPUT: output,
          GITHUB_STEP_SUMMARY: "",
          CI_HISTORY_BUDGET_MS: String(options.historyBudgetMs ?? 45_000),
        },
        stdout: "ignore",
        stderr: "pipe",
        timeout: CLI_OUTER_BOUND_MS,
      },
    );
    const [stderr, exitCode] = await Promise.all([
      new Response(cli.stderr).text(),
      cli.exited,
    ]);
    if (options.requests) {
      const requests = join(fixture, "requests");
      options.requests.push(
        ...(existsSync(requests)
          ? readFileSync(requests, "utf8").split("\n").filter(Boolean)
          : []),
      );
    }
    if (options.remote) {
      const contacts = join(root, "remote-contacts");
      options.remote.contacts = existsSync(contacts)
        ? readFileSync(contacts, "utf8").split("\n").filter(Boolean)
        : [];
    }
    if (options.expectFailure) {
      expect(exitCode).not.toBe(0);
      expect(existsSync(output)).toBe(false);
      return {};
    }
    // A run killed at the outer bound has no exit code; its stderr says what it was doing.
    expect({ exitCode, stderr: exitCode === 0 ? "" : stderr }).toEqual({
      exitCode: 0,
      stderr: "",
    });
    if (options.historyBudgetMs === 0)
      expect(existsSync(join(fixture, "history-called"))).toBe(false);
    return Object.fromEntries(
      [
        ...readFileSync(output, "utf8").matchAll(
          /^(\w+)<<([^\n]+)\n([^\n]*)\n\2$/gm,
        ),
      ].map((match) => [match[1], match[3]]),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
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
/** The same pull request labelled `webkit`: its cross-browser list runs in both engines. */
const WEBKIT_PR: PullRequest = { ...PR, labels: ["webkit"] };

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
    // From the event's base (`main`), the pull request's own diff: everything it changed since any
    // of its pushes, as on a real pull request that has not merged main in.
    diff: (from): Change[] =>
      (
        options.changes[from] ??
        (from === PR.base
          ? [...new Set(Object.values(options.changes).flat())]
          : [])
      ).map((path) => ({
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

  // FOUND IN CI (16 December 2026): OpenBot #4096 merged a busy main in, its newest commits not yet
  // passed, and its own last passing push came before the merge: everything main took on in
  // between, 230 browser tests, went into `tests (changed files)`, past its 25-minute limit.
  test("a pull request that merges main in runs the tests for its own changes, none of main's", () => {
    const own = "app/tests/composer-dictation-language.test.tsx";
    const mainBrowser = "app/tests/main-only-browser.test.tsx";
    const mainUnit = "app/tests/main-only.test.ts";
    const mainDoc = "docs/using-openbot.md";
    const namesMainDoc = "app/tests/names-the-doc-browser.test.tsx";
    const browser =
      "process.env.OPENBOT_APP_BROWSER; process.env.OPENBOT_APP_ENGINES";
    const base = deps({
      passed: {},
      changes: {},
      mentions: { [mainDoc]: [namesMainDoc] },
      files: {
        [own]: browser,
        [mainBrowser]: browser,
        [namesMainDoc]: browser,
        ".github/workflows/ci.yml": readTracked(
          ".github/workflows/ci.yml",
        ) as string,
      },
    });
    // The merge CI checks out, on main's line, whose two newest commits have not passed yet; and the
    // pull request's own line, which passed at `before-merge`, before main was merged in.
    const histories = {
      checkout: ["checkout", "main", "main-1", "old"],
      head: ["head", "before-merge", "old"],
    };
    const mainTookOn = [mainBrowser, mainUnit, mainDoc];
    const result = decide(
      "ci",
      { ...PR, head: "head", checkout: "checkout", base: "main" },
      {
        ...base,
        ancestors: (head) => histories[head as keyof typeof histories],
        passed: (sha) =>
          new Set(["before-merge", "old"].includes(sha) ? ALL_CI : []),
        diff: (from, to) => {
          expect(to).toBe("checkout");
          // From the event's base, the pull request's own diff; from any earlier pass, main's too.
          const paths =
            from === "main"
              ? [own]
              : from === "before-merge"
                ? mainTookOn
                : [own, ...mainTookOn];
          return paths.map((path) => ({ path, deleted: false }));
        },
      },
    );
    const owed = [...result.tests, ...result.browserTests];
    expect(owed).toContain(own);
    for (const file of [mainBrowser, mainUnit, namesMainDoc])
      expect(owed).not.toContain(file);
  });

  // The same class from the other end: the event's base.sha can be older than the main commit
  // GitHub merged the pull request with, and the diff from it then holds main's work too.
  test("the pull request's own diff is GitHub's Files changed, in real Git, after it merges main in", () => {
    const root = mkdtempSync(join(tmpdir(), "openbot-own-base-"));
    const git = (...args: string[]) => {
      const result = Bun.spawnSync(["git", "-C", root, ...args], {
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: "t",
          GIT_AUTHOR_EMAIL: "t@example.com",
          GIT_COMMITTER_NAME: "t",
          GIT_COMMITTER_EMAIL: "t@example.com",
        },
      });
      if (result.exitCode !== 0) throw new Error(result.stderr.toString());
      return result.stdout.toString().trim();
    };
    const commit = (path: string) => {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), path);
      git("add", path);
      git("commit", "--quiet", "-m", path);
      return git("rev-parse", "HEAD");
    };
    try {
      git("init", "--quiet", "--initial-branch=main");
      const forkPoint = commit("README.md");
      git("checkout", "--quiet", "-b", "pr");
      commit("app/src/own.ts");
      git("checkout", "--quiet", "main");
      const staleBase = commit("app/src/main-a.ts");
      git("checkout", "--quiet", "pr");
      git("merge", "--quiet", "--no-edit", "main");
      const head = git("rev-parse", "HEAD");
      git("checkout", "--quiet", "main");
      commit("app/src/main-b.ts");
      // GitHub's merge, as CI checks it out: main's newest commit, then the pull request's head.
      git("merge", "--quiet", "--no-ff", "--no-edit", "pr");
      const checkout = git("rev-parse", "HEAD");
      const parentsOf = (sha: string) =>
        git("rev-list", "--parents", "--max-count=1", sha).split(" ").slice(1);
      const filesFrom = (base: string) =>
        git("diff", "--name-only", base, checkout).split("\n").filter(Boolean);
      // GitHub's Files changed: the three-dot diff from the merge base of main and the head.
      const filesChanged = git("diff", "--name-only", `${checkout}^1...${head}`)
        .split("\n")
        .filter(Boolean);
      for (const eventBase of [forkPoint, staleBase]) {
        expect(
          filesFrom(ownBase(eventBase, checkout, head, parentsOf)),
        ).toEqual(["app/src/own.ts"]);
      }
      expect(filesChanged).toEqual(["app/src/own.ts"]);
      // Before: from the event's base, main's own commits read as the pull request's.
      expect(filesFrom(staleBase)).toContain("app/src/main-b.ts");
      // Anything but a merge of the head keeps the event's base.
      expect(ownBase(staleBase, head, head, parentsOf)).toBe(staleBase);
      expect(ownBase(staleBase, undefined, head, parentsOf)).toBe(staleBase);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("script fixture markers stay ordinary suite tests rather than browser obligations", () => {
    const scripts = [
      "scripts/ci-changes.test.ts",
      "scripts/ci-run-tests.test.ts",
    ];
    for (const source of [false, true]) {
      const paths = [...scripts, ...(source ? ["core/src/main.ts"] : [])];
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
    // In `app (real browser)` since it builds the app first: a job that runs covers it too.
    const printPage = "app/tests/artifact-print-browser.test.ts";
    const desktop = "desktop/src/setupLayout.browser.test.ts";
    for (const extra of [false, true]) {
      const files = [listed, ...(extra ? [printPage, desktop] : [])];
      const base = deps({
        passed: { c2: ALL_CI },
        changes: { c2: ["app/src/main.tsx", ...files] },
        files: {
          [listed]:
            "process.env.OPENBOT_APP_BROWSER; process.env.OPENBOT_APP_ENGINES",
          [printPage]:
            "process.env.OPENBOT_APP_BROWSER; process.env.OPENBOT_APP_ENGINES",
          ".github/workflows/ci.yml": readTracked(
            ".github/workflows/ci.yml",
          ) as string,
        },
      });
      const result = decide("ci", WEBKIT_PR, {
        ...base,
        diff: (from, to) =>
          from === PR.base
            ? files.map((path) => ({ path, deleted: false }))
            : base.diff(from, to),
      });
      expect(result.run.app_browser_webkit).toBe(true);
      expect(result.browserTests).toEqual([]);
      expect(result.webkitTests).toEqual([]);
      // The app changed, so `app (real browser)` runs the print page's file and the desktop setup
      // window's job runs its whole file: no second run of either.
      expect(result.run.app_browser).toBe(true);
      expect(result.desktopBrowserTests).toEqual([]);
      expect(result.run.partial).toBe(false);
    }
  });
  test("sharded full-array coverage requires the complete supported engine and shard matrix", () => {
    const file = "app/tests/selected.browser.test.ts";
    const run = `files=(\n  ${file}\n)\nbun test --parallel --shard="$TEST_SHARD" "\${files[@]}"`;
    const job = {
      name: `app (real browser, ${expression("matrix.engine")}) (shard ${expression("matrix.shard")} of ${WEBKIT_SHARDS})`,
      if: "needs.changes.outputs.app_browser_webkit == 'true'",
      strategy: {
        matrix: {
          engine: ["Chromium", "WebKit"],
          shard: Array.from({ length: WEBKIT_SHARDS }, (_, index) => index + 1),
        },
      },
      env: { TEST_SHARD: `${expression("matrix.shard")}/${WEBKIT_SHARDS}` },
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

  test("the cross-browser baseline requires every one of each engine's successful shards", () => {
    const checks = ["Chromium", "WebKit"].flatMap((engine) =>
      Array.from({ length: WEBKIT_SHARDS }, (_, index) => index + 1).map(
        (shard) =>
          `app (real browser, ${engine}) (shard ${shard} of ${WEBKIT_SHARDS})`,
      ),
    );
    for (const missing of [...checks, undefined]) {
      // Without a WebKit label, the list runs in Chromium alone, so only its shards must pass.
      const chromiumOnly = decide(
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
      expect({ missing, run: chromiumOnly.run.app_browser_webkit }).toEqual({
        missing,
        run: missing?.includes("Chromium") ?? false,
      });
      const result = decide(
        "ci",
        WEBKIT_PR,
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

  test("only a job's own discovery line, unaltered, proves it covers the files it finds", () => {
    const file = "app/tests/selected-engines.test.tsx";
    const source =
      "process.env.OPENBOT_APP_BROWSER; process.env.OPENBOT_APP_ENGINES";
    const line = discoveryLine("app-browser-webkit");
    const run = `${line}\n[ "\${#files[@]}" -gt 0 ] || exit 1\nbun test --parallel "\${files[@]}"`;
    for (const [step, covered, fileSource] of [
      [{ run }, true, source],
      // The file is found for the Chromium list, not this job.
      [{ run }, false, "process.env.OPENBOT_APP_BROWSER"],
      // Another job's line, a filtered or extended list, or another directory proves nothing.
      [
        { run: run.replace("app-browser-webkit", "app-browser") },
        false,
        source,
      ],
      [{ run: run.replace(line, `${line} | head -1`) }, false, source],
      [{ run: `${run}\nfiles+=(app/tests/other.test.tsx)` }, false, source],
      [{ run: `${run}\nunset 'files[0]'` }, false, source],
      [
        {
          run: run.replace(line, line.replace("mapfile -t", "mapfile -t -n 1")),
        },
        false,
        source,
      ],
      [{ run, "working-directory": "app" }, false, source],
      [{ run, if: "matrix.shard == 1" }, false, source],
    ] as const) {
      const base = deps({ passed: { c2: ALL_CI }, changes: {} });
      const result = decide("ci", WEBKIT_PR, {
        ...base,
        diff: (from, to) =>
          from === PR.base
            ? [{ path: file, deleted: false }]
            : base.diff(from, to),
        read: (path) =>
          path === ".github/workflows/ci.yml"
            ? JSON.stringify({
                jobs: { "app-browser-webkit": { steps: [step] } },
              })
            : fileSource,
      });
      expect({ step, covered: result.browserTests.length === 0 }).toEqual({
        step,
        covered,
      });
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
                (name) =>
                  name !==
                  `app (real browser, WebKit) (shard 2 of ${WEBKIT_SHARDS})`,
              ),
          c1: ALL_CI,
        },
        changes: {
          c2: ["README.md"],
          c1: ["core/src/main.ts", file, "README.md"],
        },
        files: {
          [file]:
            "process.env.OPENBOT_APP_BROWSER; process.env.OPENBOT_APP_ENGINES",
          ".github/workflows/ci.yml": readTracked(
            ".github/workflows/ci.yml",
          ) as string,
        },
      });
      const result = decide("ci", WEBKIT_PR, {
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
      // Without the label, the list never ran it in WebKit on this pull request: its own change
      // is owed there, in `tests (changed files)`, however the list's Chromium shards did.
      const unlabelled = decide("ci", PR, {
        ...base,
        diff: (from, to) =>
          from === PR.base
            ? [{ path: file, deleted: false }]
            : base.diff(from, to),
      });
      expect(unlabelled.run.app_browser_webkit).toBe(false);
      expect(unlabelled.webkitTests).toEqual([file]);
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
      WEBKIT_PR,
      deps({
        passed: {
          c2: ALL_CI.filter(
            (name) =>
              name !==
              `app (real browser, WebKit) (shard 2 of ${WEBKIT_SHARDS})`,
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
            c2: [...(source ? ["core/src/main.ts"] : []), app, desktop],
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
        changes: { c2: ["core/src/routes/bots.ts"] },
      }),
    );
    expect(decision.run.app_browser).toBe(true);
    expect(decision.run.app_browser_webkit).toBe(false);
  });

  test("without a WebKit label, a changed WebKit test runs in WebKit on its own, not the whole list", () => {
    const file = "app/tests/composer-dictation-language.test.tsx";
    const decision = decide(
      "ci",
      PR,
      deps({
        passed: { c2: ALL_CI },
        changes: { c2: ["core/src/routes/bots.ts", file] },
        files: {
          [file]:
            "process.env.OPENBOT_APP_BROWSER; process.env.OPENBOT_APP_ENGINES",
        },
      }),
    );
    expect(decision.run.app_browser).toBe(true);
    expect(decision.run.app_browser_webkit).toBe(false);
    expect(decision.browserTests).toContain(file);
    expect(decision.webkitTests).toContain(file);
  });

  test("without a WebKit label, a changed WebKit test the Chromium-only list runs still runs in WebKit", () => {
    const file = "app/tests/composer-dictation-language.test.tsx";
    const decision = decide(
      "ci",
      PR,
      deps({
        passed: { c2: ALL_CI },
        changes: { c2: ["app/src/main.tsx", file] },
        files: {
          [file]:
            "process.env.OPENBOT_APP_BROWSER; process.env.OPENBOT_APP_ENGINES",
          ".github/workflows/ci.yml": readTracked(
            ".github/workflows/ci.yml",
          ) as string,
        },
      }),
    );
    expect(decision.run.app_browser_webkit).toBe(true);
    expect(decision.webkitTests).toContain(file);
  });

  test("the cross-browser list's engines: Chromium alone on a pull request, both with a WebKit label and off pull requests", () => {
    expect(browserEngines(PR)).toEqual(["Chromium"]);
    expect(browserEngines(undefined)).toEqual(["Chromium", "WebKit"]);
    for (const label of WEBKIT_LABELS)
      expect(browserEngines({ ...PR, labels: [label] })).toEqual([
        "Chromium",
        "WebKit",
      ]);
    expect(browserEngines({ ...PR, labels: ["documentation"] })).toEqual([
      "Chromium",
    ]);
  });

  test("a changed WebKit test still runs in WebKit when a server change runs the browser jobs", () => {
    const decision = decide(
      "ci",
      WEBKIT_PR,
      deps({
        passed: { c2: ALL_CI },
        changes: {
          c2: [
            "core/src/routes/bots.ts",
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

  test("this tree's docs run no job, only the tests that name one", () => {
    const changed = [...UNREAD_DOCS, "CHANGELOG.md"];
    const decision = decide("ci", PR, {
      ...deps({ passed: { c2: ALL_CI }, changes: { c2: changed } }),
      mentions: realMentions,
      read: readTracked,
    });
    const named = realMentions(UNREAD_DOCS);
    expect(running(decision)).toEqual(named.length > 0 ? ["partial"] : []);
    expect(decision.tests).toEqual(
      named.filter((file) => !isBrowserFile(file)).sort(),
    );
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
          c2: ALL_CI.filter((name) => name !== "python harnesses"),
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
    {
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
      const result = decide(
        "ci",
        {
          ...PR,
          base: "base",
          checkout: "checkout",
          labels: ["full-ci"],
        },
        noHistory,
      );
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

/** A pull request run of ci.yml on this repository, as the Actions API lists it. */
const prRun = (run_attempt?: number) => ({
  id: 1,
  event: "pull_request",
  path: ".github/workflows/ci.yml",
  ...(run_attempt === undefined ? {} : { run_attempt }),
  head_repository: { full_name: "CopilotKit/OpenBot" },
});

/**
 * The run's checkout proof is a commit CI's clone never fetched. Asking the local clone whether it
 * has it must not fetch it: only the explicit fetch, which the history deadline bounds, reaches the
 * remote. Then the proof stands and nothing it covers runs again.
 */
async function probeAsksTheLocalCloneOnly(ghDelayMs?: number) {
  const remote: Remote = { contacts: [] };
  const result = await actionsDecision({
    event: "pull_request",
    remote,
    ghDelayMs,
    responses: (sha) => ({
      [`repos/CopilotKit/OpenBot/actions/runs?head_sha=${sha}&per_page=100`]: {
        workflow_runs: [prRun()],
      },
      "repos/CopilotKit/OpenBot/actions/runs/1/jobs?filter=all&per_page=100": {
        jobs: API_BASELINE_JOBS,
      },
    }),
  });
  expect(remote.contacts).toEqual(["fetch"]);
  expect(result.suite).toBe("false");
  expect(result.static).toBe("false");
}

/**
 * A remote that never answers: the deadline cuts the fetch, the run proves nothing, and the job
 * decides with the local diff. However much of the 1 s budget the API calls before it spent, the
 * decision is the same, and no presence probe ever waited on the remote.
 */
async function silentRemoteIsCutAtTheDeadline(ghDelayMs?: number) {
  const file = "app/tests/artifact-print-browser.test.ts";
  const remote: Remote = { stalls: true, contacts: [] };
  const result = await actionsDecision({
    event: "pull_request",
    historyBudgetMs: 1_000,
    remote,
    ghDelayMs,
    commits: [{ [file]: "process.env.OPENBOT_APP_BROWSER" }],
    responses: (sha) => ({
      [`repos/CopilotKit/OpenBot/actions/runs?head_sha=${sha}&per_page=100`]: {
        workflow_runs: [prRun()],
      },
      "repos/CopilotKit/OpenBot/actions/runs/1/jobs?filter=all&per_page=100": {
        jobs: API_BASELINE_JOBS,
      },
    }),
  });
  expect(remote.contacts.filter((command) => command !== "fetch")).toEqual([]);
  expect(result.suite).toBe("true");
  expect(JSON.parse(result.browser_tests)).toEqual([file]);
}

/**
 * Each state of the earlier run's `tests (changed files)` job: only a passing (or skipped) latest
 * attempt lets its fixed browser jobs stand in, and the current unlisted files run either way. The
 * states are independent runs of the CLI, so they run side by side (`CLI_RUNS_AT_ONCE`): the test
 * takes a few runs' time, not seven.
 */
async function partialResultsGovernFixedJobReuse(
  ghDelayMs?: number,
  states = [
    "failure",
    "cancelled",
    "missing",
    "unreadable",
    "success",
    "skipped",
    "retry",
  ],
) {
  const app = "app/tests/artifact-print-browser.test.ts";
  const desktop = "desktop/src/unlisted.browser.test.ts";
  const results = await Promise.all(
    states.map((state) =>
      actionsDecision({
        event: "pull_request",
        ghDelayMs,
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
            head_branch: event === "push" ? "main" : "fix",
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
          const full = [...new Set(ALL_CI)].map((name) => ({
            name,
            conclusion: "success",
          }));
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
      }),
    ),
  );
  for (const [index, state] of states.entries()) {
    const result = results[index];
    const recovered = ["success", "skipped", "retry"].includes(state);
    expect({ state, browser: JSON.parse(result.browser_tests) }).toEqual({
      state,
      browser: [app],
    });
    expect(JSON.parse(result.desktop_browser_tests)).toEqual([desktop]);
    expect(result.partial).toBe("true");
    expect({ state, app_browser: result.app_browser }).toEqual({
      state,
      app_browser: String(!recovered),
    });
    const complete = !["failure", "cancelled", "unreadable"].includes(state);
    expect({
      state,
      suite: result.suite,
      static: result.static,
      build: result.build,
    }).toEqual({
      state,
      suite: "false",
      static: String(!complete),
      build: String(!complete),
    });
  }
}

describe("the checkout a passing run proves", () => {
  test("the Git presence probe asks the local clone only; the deadline-bounded fetch is the one call to the remote", async () => {
    await probeAsksTheLocalCloneOnly();
  });

  // A CLI that waited on the remote is killed at its outer bound and fails on its exit code.
  test(
    "a remote that never answers is cut at the history deadline, and the job runs what it could not prove",
    async () => {
      await silentRemoteIsCutAtTheDeadline();
    },
    CLI_OUTER_BOUND_MS * 2,
  );

  // Both used to fail under load: the probe's test because two slow `gh` calls spent its 1 s budget
  // before the probe started, the partial-results test because its seven runs went one at a time.
  test(
    "a loaded machine's slow GitHub API changes none of these decisions",
    async () => {
      await Promise.all([
        probeAsksTheLocalCloneOnly(LOADED_GH_CALL_MS),
        silentRemoteIsCutAtTheDeadline(LOADED_GH_CALL_MS),
        // One state of each outcome: not recovered, recovered, recovered by a failed-only rerun.
        partialResultsGovernFixedJobReuse(LOADED_GH_CALL_MS, [
          "failure",
          "success",
          "retry",
        ]),
      ]);
    },
    CLI_OUTER_BOUND_MS * 2,
  );

  test("CLI CI script edits run unit fixtures in the full suite without browser partial work", async () => {
    const result = await actionsDecision({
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

  test("zero history budget runs unresolved checks and keeps current unlisted browser files", async () => {
    const file = "app/tests/artifact-print-browser.test.ts";
    const result = await actionsDecision({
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

  test("a cached static proof survives unreadable older history for unresolved checks", async () => {
    const result = await actionsDecision({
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
  test("restoring a browser file a job lists owes nothing once its old main tree passed", async () => {
    const file = "app/tests/artifact-print-browser.test.ts";
    const content = "process.env.OPENBOT_APP_BROWSER";
    const result = await actionsDecision({
      event: "pull_request",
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
    // The print page's test is in `app (real browser)` now, which main's own push runs whole: a pull
    // request that only sits on main's restoring it owes nothing. Before, it was in no job, so it
    // was owed here (IN_NO_JOB in scripts/browser-files.ts, now empty).
    expect(JSON.parse(result.browser_tests)).toEqual([]);
    expect(result.partial).toBe("false");
    expect(result.suite).toBe("false");
    expect(result.static).toBe("false");
    expect(result.app_browser).toBe("false");
  });

  test("only supported producer events provide reusable fixed-list browser checks", async () => {
    const file = "app/tests/composer-dictation-language.test.tsx";
    const producers = [
      ["workflow_dispatch", "feature", false],
      ["schedule", "main", false],
      ["push", "feature", false],
      ["push", "main", true],
    ] as const;
    const results = await Promise.all(
      producers.map(([event, head_branch]) =>
        actionsDecision({
          event: "pull_request",
          // The workflow on the base, so the pull request's own diff is the browser file alone: a
          // pull request that changes a workflow runs everything (.github/ci-run-everything.json).
          commits: [
            {
              ".github/workflows/ci.yml": readTracked(
                ".github/workflows/ci.yml",
              ) as string,
            },
            { [file]: "process.env.OPENBOT_APP_BROWSER" },
          ],
          baseIndex: 1,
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
        }),
      ),
    );
    for (const [index, [event, head_branch, covered]] of producers.entries()) {
      const result = results[index];
      expect(JSON.parse(result.browser_tests)).toEqual([]);
      expect({ event, head_branch, webkit: result.app_browser_webkit }).toEqual(
        { event, head_branch, webkit: String(!covered) },
      );
      expect(result.partial).toBe("false");
      expect(result.suite).toBe(String(!covered));
      expect(result.static).toBe(String(!covered));
      expect(result.build).toBe(String(!covered));
    }
  });

  test("current unlisted work remains owed while partial results govern fixed-job reuse", async () => {
    await partialResultsGovernFixedJobReuse();
  }, 15_000);

  test("historical API failure still runs changed browser files from the local PR diff", async () => {
    const file = "app/tests/artifact-print-browser.test.ts";
    const result = await actionsDecision({
      event: "pull_request",
      commits: [{ [file]: "process.env.OPENBOT_APP_BROWSER" }],
      responses: () => ({}),
    });
    expect(result.suite).toBe("true");
    expect(JSON.parse(result.browser_tests)).toEqual([file]);
    expect(result.partial).toBe("true");
  });

  test("unreadable historical evidence and local changes fail the changes job", async () => {
    await actionsDecision({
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
  test("incomplete attempt pages cannot supply reusable jobs", async () => {
    const result = await actionsDecision({
      event: "pull_request",
      proof: true,
      responses: (sha) => ({
        [`repos/CopilotKit/OpenBot/actions/runs?head_sha=${sha}&per_page=100`]:
          { workflow_runs: [prRun(3)] },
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
    expect(result.suite).toBe("true");
    expect(result.app_browser).toBe("true");
    expect(result.app_browser_webkit).toBe("true");
  });
  test("first attempts and reruns with full current evidence reuse the checkout proof", async () => {
    const results = await Promise.all(
      [1, 2].map((attempt) =>
        actionsDecision({
          event: "pull_request",
          proof: true,
          responses: (sha) => ({
            [`repos/CopilotKit/OpenBot/actions/runs?head_sha=${sha}&per_page=100`]:
              { workflow_runs: [prRun(attempt)] },
            "repos/CopilotKit/OpenBot/actions/runs/1/jobs?filter=all&per_page=100":
              { jobs: API_BASELINE_JOBS },
          }),
        }),
      ),
    );
    for (const result of results) {
      expect(result.suite).toBe("false");
      expect(result.static).toBe("false");
    }
  });

  test("draft API coverage, a newer failed rerun and conflicting PR provenance all require fresh API validation", async () => {
    for (const failure of [
      "draft",
      "newer attempt",
      "different target",
      "API steps skipped",
    ] as const) {
      const result = await actionsDecision({
        event: "pull_request",
        proof: true,
        responses: (sha) => {
          const passing = { ...prRun(1), id: 5 };
          const later = {
            ...prRun(2),
            run_started_at: "2027-01-01T00:00:10Z",
            conclusion: "failure",
          };
          const malformed =
            failure === "draft"
              ? { ...prRun(1), conclusion: "failure" }
              : failure === "different target"
                ? {
                    ...prRun(1),
                    pull_requests: [
                      { number: 7, base: { ref: "another-target" } },
                    ],
                  }
                : prRun(1);
          const jobs = API_BASELINE_JOBS.map((item) =>
            item.name === "API spec" && failure === "API steps skipped"
              ? {
                  ...item,
                  steps: [
                    {
                      name: "The generated clients match the spec",
                      status: "completed",
                      conclusion: "skipped",
                    },
                  ],
                }
              : item,
          );
          return {
            [`repos/CopilotKit/OpenBot/actions/runs?head_sha=${sha}&per_page=100`]:
              {
                workflow_runs:
                  failure === "newer attempt" ? [passing, later] : [malformed],
              },
            "repos/CopilotKit/OpenBot/actions/runs/1/jobs?filter=all&per_page=100":
              { jobs },
            "repos/CopilotKit/OpenBot/actions/runs/5/jobs?filter=all&per_page=100":
              { jobs: API_BASELINE_JOBS },
          };
        },
        proofs: (commits) => ({ "ci-tested-tree-5": commits[0] as string }),
      });
      expect({
        failure,
        api: result.api,
        policy: result.release_policy,
      }).toEqual({ failure, api: "true", policy: "true" });
    }
  });

  test("Desktop's planner rejects an older green Windows job after a failed rerun or retarget", async () => {
    for (const kind of ["green", "rerun", "retarget"] as const) {
      const result = await actionsDecision({
        workflow: "desktop",
        event: "pull_request",
        commits: [{ "desktop/src-tauri/Cargo.toml": "fixture only" }],
        responses: (sha) => {
          const attempt = kind === "rerun" ? 2 : 1;
          const run = {
            ...prRun(attempt),
            path: ".github/workflows/desktop.yml",
            pull_requests: [
              {
                number: 7,
                base: { ref: kind === "retarget" ? "harness-cc" : "main" },
              },
            ],
            conclusion: kind === "rerun" ? "failure" : "success",
          };
          const step = (name: string) => ({
            name,
            status: "completed",
            conclusion: "success",
          });
          const jobs = [
            {
              name: "changes",
              conclusion: "success",
              steps: [
                step(`Desktop checkout: ${"d".repeat(40)} head ${sha}`),
                step(
                  `Ready Desktop plan: true true synchronize PR 7 into ${run.pull_requests[0]?.base.ref}`,
                ),
              ],
            },
            ...DESKTOP_RULES.flatMap((rule) => rule.checks).map((name) => ({
              name,
              conclusion: "success",
              run_attempt: 1,
            })),
            ...(kind === "rerun"
              ? [
                  {
                    name: "app / tests (windows, rust)",
                    conclusion: "failure",
                    run_attempt: 2,
                  },
                ]
              : []),
          ];
          return {
            [`repos/CopilotKit/OpenBot/actions/runs?head_sha=${sha}&per_page=100`]:
              { workflow_runs: [run] },
            "repos/CopilotKit/OpenBot/actions/runs/1/jobs?filter=all&per_page=100":
              { jobs },
          };
        },
      });
      expect({ kind, app: result.app }).toEqual({
        kind,
        app: String(kind !== "green"),
      });
    }
  });

  for (const workflow of ["ci", "desktop"] as const) {
    test(`${workflow} planner ignores a delayed validation from an earlier ready period and keeps the latest red`, async () => {
      for (const failed of [true, false]) {
        const output = await actionsDecision({
          workflow,
          event: "pull_request",
          merge: true,
          commits: [{ "desktop/src-tauri/Cargo.toml": "fixture only" }],
          responses: (sha, commits) => {
            const time = (seconds: string) => `2027-01-01T00:00:${seconds}Z`;
            const step = (name: string) => ({
              name,
              status: "completed",
              conclusion: "success",
            });
            const path = `.github/workflows/${workflow}.yml`;
            const marker = (seconds: string) => ({
              name: `Validation event: ready synchronize PR 7 at ${time(seconds)} into main base ${commits[0]}`,
              conclusion: "skipped",
            });
            const jobs =
              workflow === "ci"
                ? API_BASELINE_JOBS
                : [
                    {
                      name: "changes",
                      conclusion: "success",
                      steps: [
                        step(`Desktop checkout: ${"d".repeat(40)} head ${sha}`),
                        step(
                          "Ready Desktop plan: true true synchronize PR 7 into main",
                        ),
                      ],
                    },
                    ...DESKTOP_RULES.flatMap((rule) => rule.checks).map(
                      (name) => ({ name, conclusion: "success" }),
                    ),
                  ];
            const fresh = {
              ...prRun(1),
              path,
              id: 5,
              created_at: time("16"),
              conclusion: failed ? "failure" : "success",
            };
            const delayed = {
              ...fresh,
              id: 6,
              conclusion: "success",
              created_at: time("20"),
            };
            return {
              [`repos/CopilotKit/OpenBot/actions/runs?head_sha=${sha}&per_page=100`]:
                { workflow_runs: [delayed, fresh] },
              "repos/CopilotKit/OpenBot/actions/runs/5/jobs?filter=all&per_page=100":
                { jobs: [...jobs, marker("16")] },
              "repos/CopilotKit/OpenBot/actions/runs/6/jobs?filter=all&per_page=100":
                { jobs: [...jobs, marker("08")] },
              "repos/CopilotKit/OpenBot/issues/7/timeline?per_page=100&page=1":
                [
                  { event: "ready_for_review", created_at: time("08") },
                  { event: "convert_to_draft", created_at: time("10") },
                  { event: "ready_for_review", created_at: time("15") },
                ],
            };
          },
          proofs: (commits): Record<string, string> =>
            workflow === "ci"
              ? {
                  "ci-tested-tree-5": commits.at(-1)!,
                  "ci-tested-tree-6": commits.at(-1)!,
                }
              : {},
        });
        expect(
          output[workflow === "ci" ? "api" : "app"],
          `${workflow} red=${failed}`,
        ).toBe(String(failed));
      }
    });
  }

  test("a missing or malformed proof cannot stand in for a tested checkout", async () => {
    const results = await Promise.all(
      [false, "not a commit"].map((proof) =>
        actionsDecision({
          event: "pull_request",
          proof,
          responses: (sha) => ({
            [`repos/CopilotKit/OpenBot/actions/runs?head_sha=${sha}&per_page=100`]:
              { workflow_runs: [prRun(2)] },
            "repos/CopilotKit/OpenBot/actions/runs/1/jobs?filter=all&per_page=100":
              { jobs: API_BASELINE_JOBS },
          }),
        }),
      ),
    );
    for (const result of results) {
      expect(result.suite).toBe("true");
      expect(result.static).toBe("true");
    }
  });

  test("ci.yml's `changes` names the commit it checked out in a step, on every event, and checks it", () => {
    const workflow = Bun.YAML.parse(
      readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8"),
    ) as {
      jobs: {
        changes: {
          steps: {
            name?: string;
            if?: string;
            run?: string;
            uses?: string;
            env?: Record<string, string>;
          }[];
        };
      };
    };
    const steps = workflow.jobs.changes.steps;
    const proof = steps.find(
      (step) =>
        step.name === `${TESTED_CHECKOUT_STEP} ${expression("github.sha")}`,
    );
    expect(proof).toBeDefined();
    expect(proof?.if).toBeUndefined();
    expect(proof?.env?.TESTED).toBe(expression("github.sha"));
    expect(proof?.run).toContain("git rev-parse HEAD");
    // It comes after the checkout it names.
    expect(steps.indexOf(proof as (typeof steps)[number])).toBeGreaterThan(
      steps.findIndex((step) => step.uses?.startsWith("actions/checkout@")),
    );
  });

  /**
   * What one pull request run's `changes` asks of the Actions token's REST hour, read through the
   * fake `gh` that counts each request the real CLI makes: a new head on an earlier head whose run
   * passed, over a base whose push run passed. 12 Dec 2026, before: 8 (the merge commit's empty
   * listing, and two a pull request run read for its proof artifact), measured against GitHub at
   * 5 to 10 a run. Held to .github/api-budgets.json.
   */
  test("a pull request run's history costs its budget's REST requests: no listing of the merge, no artifact", async () => {
    const budgets = JSON.parse(
      readFileSync(join(ROOT, ".github/api-budgets.json"), "utf8"),
    ) as Record<string, { rest: number; graphql: number }>;
    const budget =
      budgets[
        "ci-changes per pull request run, a new head on an earlier head and a base that passed"
      ];
    expect(budget).toBeDefined();
    const requests: string[] = [];
    const run = (id: number, event: string) => ({
      id,
      event,
      head_branch: event === "push" ? "main" : "fix",
      path: ".github/workflows/ci.yml",
      run_attempt: 1,
      head_repository: { full_name: "CopilotKit/OpenBot" },
    });
    const result = await actionsDecision({
      event: "pull_request",
      merge: true,
      requests,
      commits: [{ "README.md": "earlier head" }, { "docs/a.md": "new head" }],
      // The earlier head's run tested its own merge with the base: here, the earlier head itself.
      proofs: (commits) => ({ "ci-tested-tree-5": commits[1] as string }),
      responses: (sha, commits) => ({
        [`repos/CopilotKit/OpenBot/actions/runs?head_sha=${sha}&per_page=100`]:
          { workflow_runs: [] },
        [`repos/CopilotKit/OpenBot/actions/runs?head_sha=${commits[1]}&per_page=100`]:
          { workflow_runs: [run(5, "pull_request")] },
        [`repos/CopilotKit/OpenBot/actions/runs?head_sha=${commits[0]}&per_page=100`]:
          { workflow_runs: [run(6, "push")] },
        "repos/CopilotKit/OpenBot/actions/runs/5/jobs?filter=all&per_page=100":
          { jobs: API_BASELINE_JOBS },
        "repos/CopilotKit/OpenBot/actions/runs/6/jobs?filter=all&per_page=100":
          { jobs: API_BASELINE_JOBS },
      }),
    });
    // The earlier head's run stood in: nothing it covers runs again.
    expect(result.static).toBe("false");
    expect(result.suite).toBe("false");
    expect(requests.filter((r) => r.startsWith("run download"))).toEqual([]);
    const historical = requests.filter(
      (request) => !request.includes("/pulls/7"),
    );
    expect(historical.length).toBeLessThanOrEqual(budget?.rest ?? 0);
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
  test("main proves its SHA, an old merge-queue run proves nothing, and Desktop tests the PR head", () => {
    expect(testedCheckout("ci", head, "push")).toBe(head);
    expect(testedCheckout("ci", head, "merge_group")).toBeUndefined();
    expect(testedCheckout("desktop", head, "pull_request")).toBe(head);
    expect(
      testedCheckout("ci", head, "pull_request_target", merge),
    ).toBeUndefined();
  });
});

describe("main's run of a push", () => {
  const everyJob = [...CI_RULES.map((rule) => rule.output), "suite"].sort();

  // With no merge queue, main's push is the first run of the merged tree: it runs every job, and asks
  // the API about no other run (the queue lookup used to wait up to two minutes for one).
  test("runs every job, reading no other run", async () => {
    const result = await actionsDecision({
      event: "push",
      historyBudgetMs: 0,
      commits: [{ "app/src/lib/marks.ts": "export {};\n" }],
      responses: () => ({}),
    });
    expect(
      Object.entries(result)
        .filter(([, value]) => value === "true")
        .map(([output]) => output)
        .sort(),
    ).toEqual(everyJob);
    expect(result.queue_run).toBeUndefined();
  });

  test("ci.yml: the image builds follow a pull request's `components` decision, and always run on main", () => {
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
    expect(list.if).toContain("github.event_name != 'pull_request'");
    expect(list.if).toContain("needs.changes.outputs.components == 'true'");
    expect(list.if).toContain(
      "contains(github.event.pull_request.labels.*.name, 'full-ci')",
    );
    expect(list.if).not.toContain("merge_group");
    expect(parsed.jobs.changes?.outputs?.components).toContain(
      "steps.decide.outputs.components",
    );
  });

  test("a change to the script that builds the images builds them on its pull request", () => {
    const components = CI_RULES.find((rule) => rule.output === "components");
    expect(components?.checks).toEqual([
      "component list",
      "component dockerfiles",
    ]);
    expect(components?.reads("scripts/component-dockerfiles.sh")).toBe(true);
    // ci.yml's job runs that script, so the two cannot drift apart.
    expect(
      readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8"),
    ).toContain("run: bash scripts/component-dockerfiles.sh");
  });
});

/*
 * REGRESSION (1.2.16, 2026-12-11). The release policy was checked only when publishing, so the
 * starting database #3463 wrote (0242) first failed at 1.2.16's publish. A pull request that changes
 * the policy, or anything its check reads, now runs the check, in `API spec`, which `verify`
 * requires.
 */
describe("the release policy check", () => {
  const ci = Bun.YAML.parse(
    readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8"),
  ) as {
    jobs: Record<
      string,
      {
        name?: string;
        if?: string;
        needs?: string | string[];
        outputs?: Record<string, string>;
        steps?: { run?: string; if?: string }[];
      }
    >;
  };

  test("runs on a pull request that changes the policy or what its check reads", () => {
    for (const path of [
      "release-policy.json",
      "scripts/release-manifest.ts",
      "backend-images.env",
      "shared/release-policy.schema.json",
    ]) {
      const decision = decide(
        "ci",
        PR,
        deps({
          passed: { m0: ["API spec"] },
          changes: { m0: [path] },
        }),
      );
      expect({ path, run: decision.run.release_policy }).toEqual({
        path,
        run: true,
      });
    }
  });

  test("is skipped on a pull request that changes nothing it reads, once it passed", () => {
    const decision = decide(
      "ci",
      PR,
      deps({
        passed: { m0: ["API spec"] },
        changes: { m0: ["app/src/lib/marks.ts"] },
      }),
    );
    expect(decision.run.release_policy).toBe(false);
  });

  test("runs on every push to main", () => {
    expect(
      decide("ci", undefined, deps({ passed: {}, changes: {} })).run,
    ).toMatchObject({ release_policy: true });
  });

  test("ci.yml: the check runs in a job verify requires, whenever the plan decides it, and checks before publishing", () => {
    const job = ci.jobs.api;
    expect(job?.name).toBe("API spec");
    expect(ci.jobs.verify?.needs).toContain("api");
    expect(ci.jobs.changes?.outputs?.release_policy).toContain(
      "steps.decide.outputs.release_policy",
    );
    const gate = "needs.changes.outputs.release_policy == 'true'";
    // The job runs whenever the plan decides to check the policy, even when the spec is unchanged.
    expect(job?.if?.split(" || ")).toContain(gate);
    const check = job?.steps?.find((step) =>
      step.run?.includes(
        "bun scripts/release-manifest.ts --validate-policy --before-publish",
      ),
    );
    expect(check?.if).toBe(gate);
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

  test("of only the release files runs everything, as main does: no test selection on what ships", () => {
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
    // Every job, `API spec` (its support window counts a new deprecation from the release) and the
    // release policy (the release PR pins the backend tag to its own version) among them.
    expect(running(decision)).toEqual(
      rulesOf("ci")
        .map((rule) => rule.output)
        .sort(),
    );
    expect(decision.run.partial).toBe(false);
  });

  test("a pin labelled release, the release policy alone, runs everything too", () => {
    // Release policy for 1.2.18 (#3535): `release`-labelled, off a branch of its own.
    const decision = decide(
      "ci",
      { ...PR, labels: ["release"], headRef: "release-policy-1-2-18" },
      deps({
        passed: {},
        changes: { m0: [".github/database-guard", "release-policy.json"] },
      }),
    );
    expect(decision.run.suite).toBe(true);
    expect(decision.run.app_browser_webkit).toBe(true);
    expect(decision.run.partial).toBe(false);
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
              ...(source ? ["core/src/main.ts"] : []),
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
      // The cross-browser list's engines come from `changes`: both, at most.
      const choices =
        typeof values === "string" &&
        values.includes("needs.component-list.outputs.components")
          ? PUBLISHED_IMAGES
          : typeof values === "string" &&
              values.includes("needs.changes.outputs.browser_engines")
            ? browserEngines(undefined)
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
      "ready_for_review",
      "converted_to_draft",
      "edited",
    ]);
    expect(workflow.jobs.changes.if).toContain("action == 'edited'");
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
            matrix?: { engine?: string; shard?: number[] };
            "fail-fast"?: boolean;
          };
          name?: string;
          env?: Record<string, string>;
          steps: { run?: string; if?: string }[];
        }
      >;
    };
    const job = ci.jobs["app-browser-webkit"];
    // Its engines come from `changes` (browserEngines): both, but on a pull request without a
    // WebKit label.
    expect(job.strategy?.matrix?.engine).toBe(
      expression("fromJSON(needs.changes.outputs.browser_engines)"),
    );
    expect(job.strategy?.matrix?.shard).toEqual(
      Array.from({ length: WEBKIT_SHARDS }, (_, index) => index + 1),
    );
    expect(job.strategy?.["fail-fast"]).toBe(false);
    expect(job.name).toBe(
      `app (real browser, ${expression("matrix.engine")}) (shard ${expression("matrix.shard")} of ${WEBKIT_SHARDS})`,
    );
    expect(job.env?.TEST_SHARD).toBe(
      `${expression("matrix.shard")}/${WEBKIT_SHARDS}`,
    );
    const rule = CI_RULES.find((rule) => rule.output === "app_browser_webkit");
    expect(rule?.checks).toEqual(
      ["Chromium", "WebKit"].flatMap((engine) =>
        Array.from({ length: WEBKIT_SHARDS }, (_, index) => index + 1).map(
          (shard) =>
            `app (real browser, ${engine}) (shard ${shard} of ${WEBKIT_SHARDS})`,
        ),
      ),
    );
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

  test("ci.yml: the harness job tests every harness with tests, and the rule waits on it", () => {
    const withTests = readdirSync(ROOT)
      .filter(
        (dir) =>
          dir.startsWith("agent-") &&
          existsSync(join(ROOT, dir, "requirements-test.txt")),
      )
      .sort();
    expect([...PYTHON_HARNESSES].sort()).toEqual(withTests);
    const job = (
      Bun.YAML.parse(
        readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8"),
      ) as {
        jobs: Record<
          string,
          {
            name?: string;
            steps?: { run?: string; env?: Record<string, string> }[];
          }
        >;
      }
    ).jobs["python-harness"];
    expect(job?.name).toBe("python harnesses");
    const step = job?.steps?.find((each) => each.env?.HARNESSES);
    expect(step?.env?.HARNESSES?.trim().split(/\s+/)).toEqual([
      ...PYTHON_HARNESSES,
    ]);
    // Each harness to its end, and each that failed named in an error of its own.
    expect(step?.run).toContain(`wait "\${pids[$harness]}"`);
    expect(step?.run).toContain("::error title=python harness ($harness)::");
    const rule = CI_RULES.find((each) => each.output === "python_harness");
    expect(rule?.checks).toContain("python harnesses");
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
    const pinned = new RegExp(
      `^mcr\\.microsoft\\.com/playwright:v${version?.replaceAll(".", "\\.")}-noble@sha256:[0-9a-f]{64}$`,
    );
    for (const job of [
      "app-browser",
      "app-browser-webkit",
      "app-browser-desktop",
    ]) {
      expect(parsed.jobs[job]?.env?.PLAYWRIGHT_IMAGE ?? "").toMatch(pinned);
    }
    // And every other place any workflow names the image (the changed tests, the release's tests,
    // the scheduled date-bomb run), so a bump that misses one workflow fails here, not on a
    // schedule weeks later.
    const workflows = readdirSync(join(ROOT, ".github/workflows")).filter(
      (file) => file.endsWith(".yml") || file.endsWith(".yaml"),
    );
    const naming: string[] = [];
    for (const file of workflows) {
      const text = readFileSync(join(ROOT, ".github/workflows", file), "utf8");
      const named = [
        ...text.matchAll(
          /(?:PLAYWRIGHT_IMAGE: |image: )(mcr\.microsoft\.com\/playwright\S*)/g,
        ),
      ].map((match) => match[1]);
      if (named.length > 0) naming.push(file);
      for (const image of named)
        expect({ file, image }).toEqual({
          file,
          image: expect.stringMatching(pinned),
        });
    }
    expect(naming).toEqual(
      expect.arrayContaining([
        "ci.yml",
        "publish-release.yml",
        "date-bomb.yml",
      ]),
    );
  });

  test("ci.yml: runs on main's pushes and on pull requests, with no merge queue, and `verify` reports", () => {
    // A pull request merges once its own required check, `verify`, passes; every push to main then
    // runs the whole suite. A merge_group trigger would start runs nothing waits on.
    const parsed = Bun.YAML.parse(
      readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8"),
    ) as {
      on: Record<string, unknown>;
      jobs: Record<string, { name?: string; if?: string }>;
    };
    expect(Object.keys(parsed.on)).toEqual(
      expect.arrayContaining(["pull_request", "push"]),
    );
    expect(Object.keys(parsed.on)).not.toContain("merge_group");
    expect(parsed.jobs.verify?.name).toBe("verify");
    expect(parsed.jobs.verify?.if).toBe("always()");
  });

  test("ci.yml: every download from github.com comes from the cache, and is retried on any error on a miss", () => {
    // github.com's release downloads answered some runs HTTP 618 on 30 November, and 504 on 16
    // December. curl's plain --retry counts only a few status codes as transient, so it failed the
    // job at once; and a retry rides out a blip, not an hour of a slow host. So each pinned tool
    // comes through .github/actions/cached-tool (scripts/ci-tool-cache.test.ts), whose download on
    // a miss retries on any error.
    const parsed = Bun.YAML.parse(
      readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8"),
    ) as {
      jobs: Record<
        string,
        { steps?: { run?: string; uses?: string; with?: { url?: string } }[] }
      >;
    };
    const steps = Object.values(parsed.jobs).flatMap((job) => job.steps ?? []);
    expect(
      steps
        .flatMap((step) => (step.run ?? "").split("\n"))
        .filter((line) => /\bcurl\b.*https:\/\/github\.com\//.test(line)),
    ).toEqual([]);
    const cached = steps.filter((step) =>
      step.with?.url?.startsWith("https://github.com/"),
    );
    expect(cached.length).toBeGreaterThan(0);
    for (const step of cached)
      expect(step.uses).toBe("$/.github/actions/cached-tool");
    expect(
      readFileSync(join(ROOT, ".github/actions/cached-tool/tool.sh"), "utf8"),
    ).toMatch(/--retry \d+ --retry-all-errors/);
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
        // A run narrowed by `bun test -t` (not mapfile's own -t) is the one exception.
        .filter(
          (run) =>
            /\bbun test\b/.test(run) && !/\bbun test\b.*\s-t\s/.test(run),
        );
      expect({ job, steps: lists.length }).toEqual({ job, steps: 1 });
      // A list of more than one file runs them side by side; a new file joins a list by itself.
      if (browserFilesAt(job as BrowserJob, ROOT).length > 1) {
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

  test("ci.yml: no real-browser job names its files; each finds them in the tree by its one line", () => {
    // Each job held a written list, so a pull request that only added a browser test had to change
    // ci.yml, which runs everything (.github/ci-run-everything.json): #3577 ran every job whole for
    // one new file. scripts/browser-files.ts finds each job's files, and scripts/ci-changes.ts trusts
    // exactly this line to prove what a running job covers.
    const parsed = Bun.YAML.parse(
      readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8"),
    ) as { jobs: Record<string, { steps?: { run?: string }[] }> };
    for (const job of BROWSER_JOB_IDS) {
      const runs = (parsed.jobs[job]?.steps ?? []).map(
        (step) => step.run ?? "",
      );
      const full = runs.filter((run) => run.includes(`"\${files[@]}"`));
      expect({ job, steps: full.length }).toEqual({ job, steps: 1 });
      expect({
        job,
        finds: full[0]
          ?.split("\n")
          .some((line) => line.trim() === discoveryLine(job)),
      }).toEqual({ job, finds: true });
      // No literal list: a `files=(` array or a test file named on a full run.
      expect({ job, literal: /\bfiles=\(/.test(full[0] ?? "") }).toEqual({
        job,
        literal: false,
      });
      expect({
        job,
        named: (full[0] ?? "").match(/\S+\.test\.tsx?\b/g),
      }).toEqual({ job, named: null });
    }
    // And no step anywhere in ci.yml writes a list of browser test files out.
    expect(
      Object.values(parsed.jobs)
        .flatMap((job) => job.steps ?? [])
        .filter((step) => /^\s*files=\(\s*$/m.test(step.run ?? "")),
    ).toEqual([]);
  });

  test("a pull request that only adds a browser test runs it alone, in its engines, and main's full jobs then run it", () => {
    // Before, the new file ran only once a ci.yml list named it, and that edit ran every job whole.
    const added = "app/tests/brand-new-browser.test.tsx";
    const files = {
      [added]:
        'import { test } from "./renderer-crash"; process.env.OPENBOT_APP_BROWSER; process.env.OPENBOT_APP_ENGINES;',
      ".github/workflows/ci.yml": readTracked(
        ".github/workflows/ci.yml",
      ) as string,
    };
    // Only the new file: no full browser job, the file in `tests (changed files)` in both engines.
    const only = decide(
      "ci",
      PR,
      deps({
        passed: { m0: ALL_CI },
        changes: { m0: [added], main: [added] },
        files,
      }),
    );
    expect(only.run.app_browser).toBe(false);
    expect(only.run.app_browser_webkit).toBe(false);
    expect(only.run.suite).toBe(false);
    expect(only.run.partial).toBe(true);
    expect(only.browserTests).toEqual([added]);
    expect(only.webkitTests).toEqual([added]);
    // With app code too, the full jobs run, and with a WebKit label the cross-browser matrix runs
    // the new file in both engines: nothing is left to run again in `tests (changed files)`.
    const withCode = decide(
      "ci",
      WEBKIT_PR,
      deps({
        passed: { m0: ALL_CI },
        changes: {
          m0: ["app/src/main.tsx", added],
          main: ["app/src/main.tsx", added],
        },
        files,
      }),
    );
    expect(withCode.run.app_browser_webkit).toBe(true);
    expect(withCode.browserTests).toEqual([]);
    expect(withCode.webkitTests).toEqual([]);
    // Without one, the matrix runs it in Chromium, and `tests (changed files)` in WebKit too.
    const unlabelled = decide(
      "ci",
      PR,
      deps({
        passed: { m0: ALL_CI },
        changes: {
          m0: ["app/src/main.tsx", added],
          main: ["app/src/main.tsx", added],
        },
        files,
      }),
    );
    expect(unlabelled.run.app_browser_webkit).toBe(true);
    expect(unlabelled.webkitTests).toEqual([added]);
    // A file every job reads (a stylesheet) runs everything, in the matrix's engines alone: without
    // a WebKit label, the new file still runs in WebKit in `tests (changed files)`.
    const everything = (pr: PullRequest) =>
      decide(
        "ci",
        pr,
        deps({
          passed: { m0: ALL_CI },
          changes: {
            m0: ["app/src/theme.css", added],
            main: ["app/src/theme.css", added],
          },
          files,
        }),
      );
    expect(everything(PR).run.app_browser_webkit).toBe(true);
    expect(everything(PR).webkitTests).toEqual([added]);
    expect(everything(WEBKIT_PR).webkitTests).toEqual([]);
  });

  test("ci.yml: every real-browser test file is in a real-browser job, or on the shrinking list of those not yet", () => {
    // A real-browser test skips itself unless OPENBOT_APP_BROWSER=1, which only the real-browser
    // jobs set. A file no job ran never ran in CI: approval-answered-layout.test.tsx failed all 8
    // of its cases on main for days (a later change folded the answer it looks for into its turn's
    // work line) and nothing went red. Each job now finds its files (scripts/browser-files.ts), so a
    // new file is in one by itself; IN_NO_JOB names the few kept out, and only shrinks: a name left
    // there once its file is gone, or no longer a browser test, fails too.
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
    const inJobs = new Set(
      BROWSER_JOB_IDS.flatMap((job) =>
        browserFilesAt(job, ROOT).map((file) =>
          job === "app-browser-desktop" ? `desktop/${file}` : file,
        ),
      ),
    );
    expect(
      browserTests.filter((file) => !inJobs.has(file) && !(file in IN_NO_JOB)),
    ).toEqual([]);
    expect(
      Object.keys(IN_NO_JOB).filter(
        (file) => !browserTests.includes(file) || inJobs.has(file),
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
    const inWebKit = Object.entries(parsed.jobs)
      .flatMap(([id, job]) =>
        (job.steps ?? []).map((step) => [id, step.run ?? ""] as const),
      )
      // The cross-browser list names its engine by the matrix's BROWSER_ENGINE, WebKit in one leg.
      .filter(([, run]) =>
        /OPENBOT_APP_ENGINES?=(?:\S*\bwebkit\b|"\$BROWSER_ENGINE")/.test(run),
      )
      .flatMap(([id, run]) => {
        const folder = run.match(
          /--workdir "\$GITHUB_WORKSPACE\/([^"]+)"/,
        )?.[1];
        // The files a step names, and those its job finds in the tree (scripts/browser-files.ts).
        const found =
          (BROWSER_JOB_IDS as readonly string[]).includes(id) &&
          run.includes(discoveryLine(id as BrowserJob))
            ? browserFilesAt(id as BrowserJob, ROOT)
            : [];
        return [...(run.match(/\S+\.test\.tsx?\b/g) ?? []), ...found].map(
          (file) => (folder ? `${folder}/${file}` : file),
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
    // per test; on the larger runners it runs one file per two cores and 30 minutes.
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
    // A fork's standard runner, and otherwise the other browser jobs' runner (its class is
    // scripts/runner-class.test.ts's).
    expect(job?.["runs-on"]).toStartWith(`\${{ ${fork} && 'ubuntu-latest' || `);
    expect(job?.["runs-on"]).toBe(parsed.jobs["app-browser"]?.["runs-on"]);
    // One file per two of the runner's cores, whatever its size, as browserParallel
    // (scripts/ci-run-tests.ts): a fixed eight on 8 cores timed tests out.
    expect(job?.env?.TEST_WORKERS).toBeUndefined();
    // A fork's 15 s on every runner now: a loaded larger runner failed tests at 5
    // (scripts/browser-test-timeout.ts).
    expect(job?.env?.TEST_TIMEOUT_MS).toBe("15000");
    expect(String(job?.["timeout-minutes"])).toBe(
      `\${{ ${fork} && 60 || 30 }}`,
    );
    const list = (job?.steps ?? [])
      .map((step) => step.run ?? "")
      .find((run) => /\bbun test --parallel\b/.test(run));
    expect(list).toContain("TEST_WORKERS=$(( $(nproc) / 2 ))");
    expect(list).toContain(
      'bun test --parallel="$TEST_WORKERS" --max-concurrency="$TEST_CONCURRENCY" --timeout="$TEST_TIMEOUT_MS" ',
    );
    // A file that marks its groups `describe.concurrent` runs four of its tests at a time on the
    // larger runners, and one at a time on a fork's 4 cores, where two files at once fill them.
    expect(job?.env?.TEST_CONCURRENCY).toBe(`\${{ ${fork} && '1' || '4' }}`);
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
    // Windows' Rust tests run beside its build, in two jobs (desktop-build.yml's `tests`).
    const windowsTests = platforms.includes("windows")
      ? ["app / tests (windows, rust)", "app / tests (windows, window)"]
      : [];
    expect(DESKTOP_RULES.find((rule) => rule.output === "app")?.checks).toEqual(
      [
        ...platforms.map((platform) => `app / app (${platform})`),
        ...windowsTests,
        ...live,
      ],
    );
    // The live jobs stand on the app's gate, so a commit that skips the builds skips them too.
    expect(parsed.jobs.live.if).toBe(
      (parsed.jobs as unknown as Record<string, { if: string }>).app.if,
    );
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
      "app_update::tests::live",
      "host_access::live",
      "local_eval::stack_lost_live::engine",
      "local_images::live",
      "netavark_rules::live",
      "update_ready::live",
    ]);
    for (const step of runs) {
      expect(suite.map((name) => `matrix.suite == '${name}'`)).toContain(
        String(step.if),
      );
    }
    for (const name of suite) {
      expect(runs.some((step) => step.if === `matrix.suite == '${name}'`)).toBe(
        true,
      );
    }
  });
});
