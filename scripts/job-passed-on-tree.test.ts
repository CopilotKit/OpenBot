/**
 * The signing workflows' `reuse` job, as a release runs it: its own step, from the files its own
 * sparse checkout takes, in a real git checkout of the commit being signed, with `gh` answering as
 * the Actions API does. The regressions do not run again on a tree where they already passed by
 * themselves, and run on anything else.
 *
 * v1.2.17 (11 Dec 2026): the release PR's head (62391bdc) and the release commit main got
 * (34738026) had the same tree. Both signing runs on the tag still ran their regressions first,
 * 1.6 minutes on the Mac and 2.7 on Windows, before either could sign.
 */
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

// It starts real processes (scripts/test-timeouts.ts): git, bun and the fake gh, at least 15 s.
setDefaultTimeout(15_000);

const ROOT = join(import.meta.dir, "..");
const REPOSITORY = "CopilotKit/OpenBot";

type Step = {
  id?: string;
  run?: string;
  uses?: string;
  with?: Record<string, string>;
  env?: Record<string, string>;
};
type Job = {
  name?: string;
  if?: string;
  needs?: string | string[];
  outputs?: Record<string, string>;
  steps?: Step[];
};
type Workflow = { jobs: Record<string, Job> };

/** A GitHub Actions expression as a workflow writes it. */
const expression = (body: string) => `\${{ ${body} }}`;

const workflow = (file: string) =>
  Bun.YAML.parse(
    readFileSync(join(ROOT, ".github/workflows", file), "utf8"),
  ) as Workflow;

/** The two workflows that sign, and the regression job each runs before it signs. */
const SIGNING = [
  {
    file: "desktop-macos-signing.yml",
    checks: "Updater regressions (no Apple access)",
  },
  {
    file: "desktop-signing.yml",
    checks: "Signing regressions (no Azure access)",
  },
];

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  made.push(dir);
  return dir;
}

function git(repo: string, ...args: string[]): string {
  const result = Bun.spawnSync(["git", "-C", repo, ...args], {
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
    },
  });
  if (result.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")}: ${result.stderr.toString()}`);
  }
  return result.stdout.toString().trim();
}

/** The paths the `reuse` job's checkout takes, read from the workflow. */
function sparsePaths(job: Job): string[] {
  const checkout = job.steps?.find((step) =>
    step.uses?.startsWith("actions/checkout@"),
  );
  return (checkout?.with?.["sparse-checkout"] ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

/**
 * A repository holding exactly what the `reuse` job checks out, plus an app file. Returns the
 * release PR's head and the squashed release commit main gets from it: two commits, one tree.
 */
function releaseHistory(job: Job) {
  const repo = tempDir("openbot-reuse-");
  git(repo, "init", "-q", "-b", "main");
  for (const path of sparsePaths(job)) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    copyFileSync(join(ROOT, path), join(repo, path));
  }
  writeFileSync(join(repo, "package.json"), '{"version":"1.2.16"}\n');
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "main");
  const base = git(repo, "rev-parse", "HEAD");
  git(repo, "checkout", "-q", "-b", "release/publish/v1.2.17");
  writeFileSync(join(repo, "package.json"), '{"version":"1.2.17"}\n');
  git(repo, "commit", "-q", "-am", "Release v1.2.17");
  const head = git(repo, "rev-parse", "HEAD");
  const tree = git(repo, "rev-parse", "HEAD^{tree}");
  // The squash merge: main's next commit, with the pull request's tree and main as its parent.
  const release = git(
    repo,
    "commit-tree",
    tree,
    "-p",
    base,
    "-m",
    "Release v1.2.17 (#3523)",
  );
  git(repo, "checkout", "-q", "--detach", release);
  return { repo, base, head, release, tree };
}

type FakeRun = {
  id: number;
  path: string;
  event: string;
  head_sha: string;
  tree: string;
  conclusion?: string;
  status?: string;
  repository?: string;
};

/**
 * A `gh` that answers `gh api` as the Actions API does: "List workflow runs for a workflow" (by
 * file name, `status` and `per_page`, newest first, each run with its head commit's tree) and
 * "List jobs for a workflow run". Anything else is a 404; `fail` makes every call a 502.
 */
function fakeGh(
  runs: FakeRun[],
  jobs: Record<number, { name: string; conclusion: string | null }[]>,
  { fail = false } = {},
): string {
  const dir = tempDir("openbot-reuse-gh-");
  const state = join(dir, "api.json");
  const api = runs.map((run) => ({
    id: run.id,
    html_url: `https://github.com/${REPOSITORY}/actions/runs/${run.id}`,
    path: run.path,
    event: run.event,
    head_branch:
      run.event === "pull_request" ? "release/publish/v1.2.17" : "main",
    head_sha: run.head_sha,
    head_commit: { id: run.head_sha, tree_id: run.tree },
    status: run.status ?? "completed",
    conclusion: run.conclusion ?? "success",
    head_repository: { full_name: run.repository ?? REPOSITORY },
  }));
  writeFileSync(state, JSON.stringify({ runs: api, jobs, fail }));
  const bin = join(dir, "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(
    join(bin, "gh"),
    `#!${process.execPath}
const { runs, jobs, fail } = JSON.parse(require("node:fs").readFileSync(${JSON.stringify(state)}, "utf8"));
const [command, path] = process.argv.slice(2);
if (fail) {
  console.error("gh: Server Error (HTTP 502)");
  process.exit(1);
}
const url = new URL(path ?? "", "https://api.github.com/");
const per = Number(url.searchParams.get("per_page") ?? 30);
let match;
if (command !== "api") {
  console.error("unknown command");
  process.exit(1);
} else if ((match = /^\\/repos\\/[^/]+\\/[^/]+\\/actions\\/workflows\\/([^/]+)\\/runs$/.exec(url.pathname))) {
  const status = url.searchParams.get("status");
  const all = runs
    .filter((run) => run.path === ".github/workflows/" + match[1])
    .filter((run) => !status || run.status === status || run.conclusion === status)
    .sort((a, b) => b.id - a.id);
  console.log(JSON.stringify({ total_count: all.length, workflow_runs: all.slice(0, per) }));
} else if ((match = /^\\/repos\\/[^/]+\\/[^/]+\\/actions\\/runs\\/(\\d+)\\/jobs$/.exec(url.pathname)) && jobs[match[1]]) {
  console.log(JSON.stringify({ total_count: jobs[match[1]].length, jobs: jobs[match[1]] }));
} else {
  console.error("gh: Not Found (HTTP 404)");
  process.exit(1);
}
`,
  );
  chmodSync(join(bin, "gh"), 0o755);
  return bin;
}

/** Runs the `reuse` job's own step in `repo`, as the job does, and reads back its outputs. */
function runReuse(job: Job, repo: string, bin: string) {
  const step = job.steps?.find((candidate) => candidate.id === "tree");
  expect(step?.run).toBeDefined();
  const output = join(dirname(bin), "output");
  writeFileSync(output, "");
  const PATH = `${bin}:${dirname(process.execPath)}:${process.env.PATH}`;
  // The fake is the `gh` the script finds, so no real API is reached.
  expect(Bun.which("gh", { PATH })).toBe(join(bin, "gh"));
  const result = Bun.spawnSync(["bash", "-e", "-c", step?.run ?? ""], {
    cwd: repo,
    env: {
      ...process.env,
      PATH,
      GH_TOKEN: "test",
      GITHUB_REPOSITORY: REPOSITORY,
      GITHUB_OUTPUT: output,
      GITHUB_STEP_SUMMARY: "",
      GITHUB_RUN_ID: "1",
      // A 502 fails at once here rather than after scripts/gh.sh's back-off.
      GH_ATTEMPTS: "1",
    },
  });
  const outputs = Object.fromEntries(
    readFileSync(output, "utf8")
      .split("\n")
      .filter((line) => line.includes("="))
      .map((line) => [
        line.slice(0, line.indexOf("=")),
        line.slice(line.indexOf("=") + 1),
      ]),
  );
  return {
    exitCode: result.exitCode,
    stdout: result.stdout.toString(),
    outputs,
  };
}

for (const { file, checks } of SIGNING) {
  const jobs = workflow(file).jobs;
  const reuse = jobs.reuse ?? {};
  const path = `.github/workflows/${file}`;

  test(`${file}: the regressions wait on \`reuse\`, and attaching takes their pass from either`, () => {
    expect(jobs.checks?.name).toBe(checks);
    // Off a pull request only: a pull request's own run is the one later runs reuse.
    expect(reuse.if).toBe("github.event_name != 'pull_request'");
    expect(reuse.outputs?.passed).toBe(expression("steps.tree.outputs.passed"));
    // The step asks about this workflow's own regression job, by the name the API lists it by.
    const step = reuse.steps?.find((candidate) => candidate.id === "tree");
    expect(step?.run).toBe(
      `bun scripts/job-passed-on-tree.ts ${file} "${checks}"`,
    );
    expect(jobs.checks?.needs).toBe("reuse");
    expect(jobs.checks?.if).toBe(
      expression(
        "!cancelled() && needs.reuse.outputs.passed != 'true' && " +
          "(github.event_name != 'pull_request' || (toJSON(github.event.pull_request.draft) == 'false' && " +
          "(github.event.action != 'edited' || !!github.event.changes.base)))",
      ),
    );
    // Signing runs beside the regressions, so its approval is asked for at the start of the run
    // (scripts/release-signing-approval.test.ts); what is signed is attached only after they passed.
    expect(jobs.sign?.needs).toBeUndefined();
    expect(jobs.publish?.needs).toEqual(
      expect.arrayContaining(["reuse", "checks", "sign"]),
    );
    const publish = (jobs.publish?.if ?? "").replace(/\s+/g, " ");
    expect(publish).toContain("!cancelled()");
    expect(publish).toContain(
      "(needs.checks.result == 'success' || (needs.checks.result == 'skipped' && needs.reuse.outputs.passed == 'true'))",
    );
  });

  // v1.2.17 as it happened: the release PR's own run passed the regressions on its head, and the
  // tag's signing run is on the squashed release commit with the same tree.
  test(`regression: ${file} on v1.2.17's tag does not run the regressions its release PR passed`, () => {
    const { repo, head, release, tree } = releaseHistory(reuse);
    const bin = fakeGh(
      [{ id: 48757098216, path, event: "pull_request", head_sha: head, tree }],
      { 48757098216: [{ name: checks, conclusion: "success" }] },
    );
    const { exitCode, stdout, outputs } = runReuse(reuse, repo, bin);
    expect(exitCode).toBe(0);
    expect(outputs.passed).toBe("true");
    expect(outputs.run).toBe(
      `https://github.com/${REPOSITORY}/actions/runs/48757098216`,
    );
    expect(stdout).toContain(checks);
    expect(git(repo, "rev-parse", "HEAD")).toBe(release);
  });

  test(`${file}: the regressions run on a tree nobody tested, or where they did not pass by themselves`, () => {
    const { repo, base, head, tree } = releaseHistory(reuse);
    const baseTree = git(repo, "rev-parse", `${base}^{tree}`);
    const other =
      file === "desktop-signing.yml"
        ? ".github/workflows/desktop-macos-signing.yml"
        : ".github/workflows/desktop-signing.yml";
    const cases: [
      string,
      FakeRun[],
      Record<number, { name: string; conclusion: string | null }[]>,
    ][] = [
      ["no run at all", [], {}],
      [
        "passed on a different tree",
        [{ id: 10, path, event: "push", head_sha: base, tree: baseTree }],
        { 10: [{ name: checks, conclusion: "success" }] },
      ],
      [
        "failed on this tree",
        [
          {
            id: 11,
            path,
            event: "pull_request",
            head_sha: head,
            tree,
            conclusion: "failure",
          },
        ],
        { 11: [{ name: checks, conclusion: "failure" }] },
      ],
      [
        "cancelled on this tree",
        [
          {
            id: 12,
            path,
            event: "pull_request",
            head_sha: head,
            tree,
            conclusion: "cancelled",
          },
        ],
        { 12: [{ name: checks, conclusion: "cancelled" }] },
      ],
      // A run that reused an earlier pass proves nothing new.
      [
        "skipped on this tree",
        [{ id: 13, path, event: "push", head_sha: head, tree }],
        { 13: [{ name: checks, conclusion: "skipped" }] },
      ],
      [
        "still running on this tree",
        [
          {
            id: 14,
            path,
            event: "pull_request",
            head_sha: head,
            tree,
            status: "in_progress",
            conclusion: "",
          },
        ],
        { 14: [{ name: checks, conclusion: null }] },
      ],
      [
        "passed in a fork's run of this tree",
        [
          {
            id: 15,
            path,
            event: "pull_request",
            head_sha: head,
            tree,
            repository: "someone/OpenBot",
          },
        ],
        { 15: [{ name: checks, conclusion: "success" }] },
      ],
      [
        "passed in another workflow on this tree",
        [{ id: 16, path: other, event: "pull_request", head_sha: head, tree }],
        { 16: [{ name: checks, conclusion: "success" }] },
      ],
      // The run deciding never stands in for itself.
      [
        "only the current run",
        [{ id: 1, path, event: "workflow_dispatch", head_sha: head, tree }],
        { 1: [{ name: checks, conclusion: "success" }] },
      ],
    ];
    for (const [why, runs, runJobs] of cases) {
      const { exitCode, outputs } = runReuse(
        reuse,
        repo,
        fakeGh(runs, runJobs),
      );
      expect({ why, exitCode, passed: outputs.passed }).toEqual({
        why,
        exitCode: 0,
        passed: "false",
      });
    }
  });

  test(`${file}: when the API cannot be read, the regressions run`, () => {
    const { repo, head, tree } = releaseHistory(reuse);
    const bin = fakeGh(
      [{ id: 20, path, event: "pull_request", head_sha: head, tree }],
      { 20: [{ name: checks, conclusion: "success" }] },
      { fail: true },
    );
    const { exitCode, stdout, outputs } = runReuse(reuse, repo, bin);
    expect(exitCode).toBe(0);
    expect(outputs.passed).toBe("false");
    expect(stdout).toContain("HTTP 502");
  });
}
