/**
 * Nothing a release publishes depends on main's state after its PR merges.
 *
 * v1.2.15's publish created its tag at the end, with the workflow's GITHUB_TOKEN. By then main had
 * merged seven workflow changes past the release commit, and GitHub refuses that token any ref
 * whose commit's `.github/workflows` differ from the default branch's (HTTP 403). Every earlier
 * release worked only because main had not moved its workflows yet.
 *
 * The first half reads the release workflows and everything they call or dispatch:
 * - every action and called workflow is pinned to a commit or is this commit's own (`$/`);
 * - nothing checks out, dispatches on or reads a branch, but for the few jobs named below, each
 *   with its reason;
 * - every ref the publish makes is made by `release refs`, the first job after `classify`, and
 *   every other job comes after it;
 * - a pull request's `verify` waits for a release's tag before a workflow change merges past it.
 *
 * The second half runs scripts/release-refs.ts against a stand-in for `gh api` that answers as
 * GitHub does, the 403 included.
 */
import { describe, expect, test, setDefaultTimeout } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// It starts real processes (scripts/test-timeouts.ts): 5x its slowest test (2,321 ms on a laptop), at least 15 s, not bun's default 5 s.
setDefaultTimeout(15_000);

const root = join(import.meta.dir, "..");

type Step = {
  name?: string;
  if?: string;
  uses?: string;
  run?: string;
  with?: Record<string, unknown>;
  env?: Record<string, unknown>;
};
type Job = {
  name?: string;
  if?: string;
  needs?: string | string[];
  uses?: string;
  with?: Record<string, unknown>;
  steps?: Step[];
  "timeout-minutes"?: number;
};
type Workflow = { jobs: Record<string, Job> };

const read = (path: string) => readFileSync(join(root, path), "utf8");
const workflow = (file: string) =>
  Bun.YAML.parse(read(`.github/workflows/${file}`)) as Workflow;
const needsOf = (job: Job) => [job.needs ?? []].flat();

const RELEASE_ENTRY = ["publish-release.yml", "release.yml"];

/** The workflow files and local actions the release runs, followed through calls and dispatches. */
function releasePath() {
  const files = new Set<string>();
  const actions = new Set<string>();
  const queue = [...RELEASE_ENTRY];
  while (queue.length) {
    const file = queue.shift() as string;
    if (files.has(file)) continue;
    files.add(file);
    for (const job of Object.values(workflow(file).jobs)) {
      const called = /^(?:\$|\.)\/\.github\/workflows\/(.+)$/.exec(
        job.uses ?? "",
      );
      if (called) queue.push(called[1] as string);
      for (const step of job.steps ?? []) {
        const local = /^(?:\$|\.)\/(\.github\/actions\/.+)$/.exec(
          step.uses ?? "",
        );
        if (local) actions.add(local[1] as string);
        for (const dispatched of (step.run ?? "").matchAll(
          /\bgh(?:\.sh"?)? workflow run ([\w.-]+\.ya?ml)/g,
        ))
          queue.push(dispatched[1] as string);
      }
    }
  }
  return { files: [...files], actions: [...actions] };
}

/** Every `uses:` in a workflow or a composite action, with where it is. */
function usesIn(file: string): { where: string; uses: string }[] {
  const found: { where: string; uses: string }[] = [];
  if (file.startsWith(".github/actions/")) {
    const path = existsSync(join(root, file, "action.yml"))
      ? `${file}/action.yml`
      : `${file}/action.yaml`;
    const action = Bun.YAML.parse(read(path)) as { runs?: { steps?: Step[] } };
    for (const step of action.runs?.steps ?? [])
      if (step.uses) found.push({ where: path, uses: step.uses });
    return found;
  }
  for (const [name, job] of Object.entries(workflow(file).jobs)) {
    if (job.uses) found.push({ where: `${file} ${name}`, uses: job.uses });
    for (const step of job.steps ?? [])
      if (step.uses) found.push({ where: `${file} ${name}`, uses: step.uses });
  }
  return found;
}

/**
 * Jobs in the release path that read a branch on purpose, and why that is safe. Each must keep
 * the condition that makes it safe; a new branch read anywhere else fails the test.
 */
const BRANCH_READS: Record<
  string,
  { reason: string; holds: (job: Job) => boolean }
> = {
  // Starts the server repository's check of a candidate on that repository's own main, never in
  // the release's call of CI, which is a push.
  "ci.yml server": {
    reason: "runs on a pull request only",
    holds: (job) =>
      /pull_request/.test(job.if ?? "") && !/'push'/.test(job.if ?? ""),
  },
  // Cutting a release checks that the commit it starts from is on main. That is before the cut.
  "release.yml create": {
    reason: "runs before the cut",
    holds: () => true,
  },
  // After the release is out: opens the PR that brings a final back to main, with main's own
  // copies of the files the release pinned.
  "publish-release.yml merge-back": {
    reason: "runs after the release is published, for main",
    holds: (job) => needsOf(job).includes("github-release"),
  },
};

const BRANCH = /^(main|master|develop|release\/[\w.-]+)$/;
const BRANCH_IN_SCRIPT = [
  /--ref[ =]["']?(main|master)\b/,
  /\bref=(main|master)\b/,
  /\?ref=(main|master)\b/,
  /\borigin\/(main|master)\b/,
  /read_file "[^"]*" (main|master)\b/,
  /default_branch/,
];

describe("the release reads nothing from a branch", () => {
  const { files, actions } = releasePath();

  test("the release path is followed through every call and dispatch", () => {
    // Pins the walk itself: if a call stops being found, the checks below would pass on nothing.
    expect(files).toEqual(
      expect.arrayContaining([
        "publish-release.yml",
        "release.yml",
        "ci.yml",
        "images.yml",
        "desktop-build.yml",
        "desktop-macos-signing.yml",
        "desktop-signing.yml",
      ]),
    );
  });

  test("every action and called workflow is pinned to a commit, or is this commit's own", () => {
    const loose = [...files, ...actions]
      .flatMap(usesIn)
      .filter(
        ({ uses }) =>
          !/^(?:\$|\.)\//.test(uses) &&
          !/^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/.test(uses),
      );
    expect(loose).toEqual([]);
  });

  test("no checkout, dispatch or script in the release path reads a branch, but the jobs named with their reasons", () => {
    const reads: string[] = [];
    for (const file of files) {
      for (const [name, job] of Object.entries(workflow(file).jobs)) {
        const key = `${file} ${name}`;
        const found: string[] = [];
        for (const step of job.steps ?? []) {
          const ref = step.with?.ref;
          if (
            step.uses?.startsWith("actions/checkout@") &&
            typeof ref === "string"
          ) {
            if (BRANCH.test(ref) || /default_branch/.test(ref))
              found.push(`checkout ${ref}`);
          }
          const run = step.run ?? "";
          for (const dispatch of run.matchAll(
            /\bgh(?:\.sh"?)? workflow run [^\n]*--ref ("?)([^\s"]+)\1/g,
          ))
            if (dispatch[2] !== "$VERSION")
              found.push(`dispatch on ${dispatch[2]}`);
          for (const pattern of BRANCH_IN_SCRIPT)
            if (pattern.test(run)) found.push(`script ${pattern}`);
        }
        if (found.length === 0) continue;
        const allowed = BRANCH_READS[key];
        if (allowed?.holds(job)) continue;
        reads.push(`${key}: ${found.join(", ")}`);
      }
    }
    expect(reads).toEqual([]);
  });
});

describe("the release's refs are made the moment its PR merges", () => {
  const publish = workflow("publish-release.yml");
  const jobs = publish.jobs;
  const after = (name: string, seen = new Set<string>()): Set<string> => {
    for (const need of needsOf(jobs[name] as Job)) {
      if (seen.has(need)) continue;
      seen.add(need);
      after(need, seen);
    }
    return seen;
  };

  test("`release refs` is the first job after `classify`, and creates the tag last", () => {
    const refs = jobs.refs;
    expect(refs).toBeDefined();
    expect(needsOf(refs as Job)).toEqual(["metadata"]);
    expect(refs?.if).toBe("needs.metadata.outputs.is_release == 'true'");
    const run = (refs?.steps ?? []).map((step) => step.run ?? "").join("\n");
    expect(run).toContain(
      `bun scripts/release-refs.ts create "$GITHUB_SHA" "$\{refs[@]}"`,
    );
    expect(run).toContain('refs+=("refs/heads/main-images/$VERSION")');
    // The tag goes last: a pull request's `verify` waits for it, so the other refs exist by then.
    expect(run.lastIndexOf("refs+=(")).toBe(
      run.indexOf('refs+=("refs/tags/$VERSION")'),
    );
  });

  test("every other job comes after `release refs`, so nothing is built, signed or published before the tag exists", () => {
    const before = Object.keys(jobs).filter(
      (name) =>
        name !== "metadata" && name !== "refs" && !after(name).has("refs"),
    );
    expect(before).toEqual([]);
  });

  test("every ref the publish makes goes through release-refs.ts, which explains GitHub's refusal", () => {
    const direct: string[] = [];
    for (const file of RELEASE_ENTRY)
      for (const [name, job] of Object.entries(workflow(file).jobs))
        for (const step of job.steps ?? []) {
          const run = step.run ?? "";
          if (
            /git\/refs"?\s[^\n]*-f "?ref=/.test(run) ||
            /\bgit tag [^-]|\bgit push\b/.test(run)
          )
            direct.push(`${file} ${name}`);
        }
    // Cutting a candidate's release branch, from a commit the person names, before any release:
    // a known gap (a commit older than main's last workflow change is refused to this token).
    expect(direct).toEqual(["release.yml create"]);
  });

  test("the signing runs are dispatched on the tag, after it exists", () => {
    for (const [name, job] of Object.entries(jobs))
      for (const step of job.steps ?? [])
        if (/\bgh(?:\.sh"?)? workflow run/.test(step.run ?? "")) {
          expect(step.run).toContain('--ref "$VERSION"');
          expect(after(name).has("refs")).toBe(true);
        }
  });
});

test("a pull request's verify holds a workflow change behind an untagged release", () => {
  const verify = workflow("ci.yml").jobs.verify as Job;
  const step = (verify.steps ?? []).find((candidate) =>
    candidate.run?.includes("scripts/release-refs.ts freeze"),
  );
  expect(step?.if).toContain("github.event_name == 'pull_request'");
  expect(step?.if ?? "").not.toContain("merge_group");
  expect(step?.run).toBe(
    'bun scripts/release-refs.ts freeze "$BASE_SHA" "$HEAD_SHA"',
  );
  // main's tip when the check runs, not the pull request's base, which is main when it was pushed:
  // a release that merged since then is what a workflow change must wait behind.
  expect(step?.env?.BASE_SHA).toBeTruthy();
  expect(String(step?.env?.BASE_SHA)).not.toContain("pull_request.base");
  expect(step?.env?.HEAD_SHA).toBe(`$\{{ github.sha }}`);
  // Room for the script's 10-minute wait.
  expect(verify["timeout-minutes"]).toBeGreaterThan(10);
});

// ---- scripts/release-refs.ts against a stand-in for GitHub ----

/**
 * GitHub, as `gh api` sees it, for the calls release-refs.ts makes. The rule that broke v1.2.15 is
 * the one in POST git/refs: a ref whose commit's workflows differ from the default branch's is
 * refused to the workflow's token with a 403.
 */
const FAKE_GH = `#!/usr/bin/env bun
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
const statePath = process.env.FAKE_STATE;
const state = JSON.parse(readFileSync(statePath, "utf8"));
const args = process.argv.slice(2);
appendFileSync(process.env.FAKE_LOG, args.join(" ") + "\\n");
const save = () => writeFileSync(statePath, JSON.stringify(state));
const out = (body) => { process.stdout.write(JSON.stringify(body)); process.exit(0); };
const err = (status, message) => { process.stderr.write("gh: " + message + " (HTTP " + status + ")\\n"); process.exit(1); };
if (args[0] !== "api") err(400, "unexpected");
const rest = args.slice(1);
const repo = "repos/" + state.repository;
const resolve = (ref) => state.branches[ref] ?? ref;
if (rest[0] === "-X" && rest[1] === "POST" && rest[2] === repo + "/git/refs") {
  const field = (name) => rest.find((arg) => arg.startsWith(name + "="))?.slice(name.length + 1);
  const ref = field("ref"); const sha = field("sha");
  const main = state.branches[state.defaultBranch];
  // A token with the workflows permission (the CI App's, state.workflowsToken) may make it anyway.
  if (state.workflows[sha] !== state.workflows[main] && !(state.workflowsToken && process.env.GH_TOKEN === state.workflowsToken))
    err(403, "Resource not accessible by integration");
  if (state.refs[ref]) err(422, "Reference already exists");
  state.refs[ref] = sha; save(); out({ ref, object: { sha } });
}
const path = rest[0];
if (path === repo) out({ default_branch: state.defaultBranch });
let match;
if ((match = /^repos\\/[^/]+\\/[^/]+\\/contents\\/\\.github\\?ref=(.+)$/.exec(path)))
  out([{ name: "workflows", sha: state.workflows[resolve(match[1])] }]);
if ((match = /^repos\\/[^/]+\\/[^/]+\\/git\\/ref\\/(.+)$/.exec(path))) {
  const ref = "refs/" + match[1];
  state.lookups[ref] = (state.lookups[ref] ?? 0) + 1;
  const appear = state.appears?.[ref];
  if (appear && state.lookups[ref] >= appear.after) state.refs[ref] = appear.sha;
  save();
  if (state.refs[ref]) out({ ref, object: { sha: state.refs[ref] } });
  err(404, "Not Found");
}
if ((match = /^repos\\/[^/]+\\/[^/]+\\/commits\\/(.+)$/.exec(path)))
  out({ commit: { message: state.messages[match[1]] ?? "Something else (#1)" } });
if ((match = /^repos\\/[^/]+\\/[^/]+\\/pulls\\/(\\d+)$/.exec(path))) {
  const pull = state.pulls[match[1]];
  if (!pull) err(404, "Not Found");
  out(pull);
}
err(404, "Not Found");
`;

const RELEASE = "8c22c22dc0000000000000000000000000000000";
const MOVED = "1111111111111111111111111111111111111111";
const CHANGE = "2222222222222222222222222222222222222222";
const REPO = "acme/openbot";

type State = {
  repository: string;
  defaultBranch: string;
  branches: Record<string, string>;
  workflows: Record<string, string>;
  refs: Record<string, string>;
  lookups: Record<string, number>;
  appears?: Record<string, { after: number; sha: string }>;
  messages: Record<string, string>;
  pulls: Record<string, unknown>;
  /** The one token GitHub lets make a ref whose workflows differ from main's. */
  workflowsToken?: string;
};

function github(state: Partial<State>) {
  const dir = mkdtempSync(join(tmpdir(), "release-refs-"));
  writeFileSync(join(dir, "gh"), FAKE_GH);
  chmodSync(join(dir, "gh"), 0o755);
  const statePath = join(dir, "state.json");
  const log = join(dir, "calls.log");
  writeFileSync(log, "");
  writeFileSync(
    statePath,
    JSON.stringify({
      repository: REPO,
      defaultBranch: "main",
      branches: { main: RELEASE },
      workflows: { [RELEASE]: "tree-a", [MOVED]: "tree-b", [CHANGE]: "tree-b" },
      refs: {},
      lookups: {},
      messages: {},
      pulls: {},
      ...state,
    }),
  );
  const runWith = (
    more: { cwd?: string; env?: Record<string, string> },
    ...args: string[]
  ) => {
    const result = spawnSync(
      "bun",
      [join(root, "scripts/release-refs.ts"), ...args],
      {
        encoding: "utf8",
        cwd: more.cwd,
        env: {
          ...process.env,
          PATH: `${dir}:${process.env.PATH}`,
          GITHUB_REPOSITORY: REPO,
          FAKE_STATE: statePath,
          FAKE_LOG: log,
          // Longer than any test here: a tag that appears does so after a count of lookups, and
          // the wait never runs out first however slow the runner (the one test of a wait that
          // runs out sets its own).
          RELEASE_REFS_WAIT_SECONDS: "600",
          // Timed on purpose: the pace of the lookups, not a race; what appears does so after a count of them.
          RELEASE_REFS_POLL_SECONDS: "0.2",
          ...more.env,
        },
      },
    );
    return { status: result.status, out: result.stdout + result.stderr };
  };
  const run = (...args: string[]) => runWith({}, ...args);
  return {
    run,
    runWith,
    refs: () => (JSON.parse(readFileSync(statePath, "utf8")) as State).refs,
    calls: () => readFileSync(log, "utf8").trim().split("\n").filter(Boolean),
    done: () => rmSync(dir, { recursive: true, force: true }),
  };
}

describe("release-refs.ts create", () => {
  test("creates the tag and the branch while the release commit's workflows are main's", () => {
    const gh = github({});
    const result = gh.run(
      "create",
      RELEASE,
      "refs/heads/main-images/v1.2.15",
      "refs/tags/v1.2.15",
    );
    expect(result.status).toBe(0);
    expect(gh.refs()).toEqual({
      "refs/heads/main-images/v1.2.15": RELEASE,
      "refs/tags/v1.2.15": RELEASE,
    });
    gh.done();
  });

  test("v1.2.15: once main has moved its workflows, GitHub refuses the tag, and the error says why and how to finish", () => {
    const gh = github({ branches: { main: MOVED } });
    const result = gh.run("create", RELEASE, "refs/tags/v1.2.15");
    expect(result.status).toBe(1);
    expect(gh.refs()).toEqual({});
    expect(result.out).toContain("HTTP 403");
    expect(result.out).toContain("main has tree-b");
    expect(result.out).toContain(
      `git push origin ${RELEASE}:refs/tags/v1.2.15`,
    );
    gh.done();
  });

  // Releases come from release/X.Y while main stays open (docs/releasing.md), so main's workflows
  // can move on between the cut and the merge, and the workflow's token is refused the tag.
  test("a release branch behind main's workflows is tagged with the CI App's token, and the run's token is tried first", () => {
    const gh = github({
      branches: { main: MOVED },
      workflowsToken: "ghs_ci-app",
    });
    const result = gh.runWith(
      {
        env: {
          GH_TOKEN: "ghs_run",
          RELEASE_REFS_WORKFLOWS_TOKEN: "ghs_ci-app",
        },
      },
      "create",
      RELEASE,
      "refs/tags/v1.3.0",
    );
    expect(result.status).toBe(0);
    expect(gh.refs()).toEqual({ "refs/tags/v1.3.0": RELEASE });
    expect(result.out).toContain("with the CI App's token");
    expect(gh.calls().filter((call) => call.includes("POST"))).toHaveLength(2);
    gh.done();
  });

  test("a re-run leaves a ref that names the release commit, and refuses one that names another", () => {
    const same = github({ refs: { "refs/tags/v1.2.15": RELEASE } });
    expect(same.run("create", RELEASE, "refs/tags/v1.2.15").status).toBe(0);
    expect(same.calls().some((call) => call.includes("POST"))).toBe(false);
    same.done();
    const other = github({ refs: { "refs/tags/v1.2.15": MOVED } });
    const result = other.run("create", RELEASE, "refs/tags/v1.2.15");
    expect(result.status).toBe(1);
    expect(other.refs()["refs/tags/v1.2.15"]).toBe(MOVED);
    other.done();
  });
});

describe("release-refs.ts freeze", () => {
  const behindRelease = (state: Partial<State> = {}) =>
    github({
      messages: { [RELEASE]: "Release v1.2.15 (#3413)" },
      pulls: {
        "3413": {
          head: { ref: "release/publish/v1.2.15", repo: { full_name: REPO } },
          labels: [{ name: "release" }],
        },
      },
      ...state,
    });

  test("a merge that is not behind a release passes with one call", () => {
    const gh = github({});
    expect(gh.run("freeze", MOVED, CHANGE).status).toBe(0);
    expect(gh.calls()).toHaveLength(1);
    gh.done();
  });

  // CI's verify runs this on every pull request's run, so its common path reads the base commit's
  // title over git (RELEASE_REFS_GIT, set in ci.yml), not the API: .github/api-budgets.json.
  test("in CI, a merge not behind a release reads its base over git and makes no API call", () => {
    const repo = mkdtempSync(join(tmpdir(), "release-refs-git-"));
    const git = (...args: string[]) =>
      spawnSync("git", ["-C", repo, ...args], { encoding: "utf8" });
    git("init", "-q");
    git(
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@example.com",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "Fix the sidebar (#3500)",
    );
    const base = git("rev-parse", "HEAD").stdout.trim();
    const gh = github({});
    const result = gh.runWith(
      { cwd: repo, env: { RELEASE_REFS_GIT: "1" } },
      "freeze",
      base,
      CHANGE,
    );
    expect(result.status).toBe(0);
    expect(result.out).toContain("not behind a release");
    const budgets = JSON.parse(
      readFileSync(join(root, ".github/api-budgets.json"), "utf8"),
    ) as Record<string, { rest: number }>;
    expect(gh.calls().length).toBeLessThanOrEqual(
      budgets["release-refs freeze, not behind a release"]?.rest ?? -1,
    );
    // And behind a release, read over git, it still checks the release PR through the API.
    git(
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@example.com",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "Release v1.2.15 (#3413)",
    );
    const release = git("rev-parse", "HEAD").stdout.trim();
    const behind = gh.runWith(
      { cwd: repo, env: { RELEASE_REFS_GIT: "1" } },
      "freeze",
      release,
      CHANGE,
    );
    expect(behind.out).toContain("#3413");
    gh.done();
    rmSync(repo, { recursive: true, force: true });
  });

  test("behind a release, a merge that changes no workflow passes at once", () => {
    const gh = behindRelease({
      workflows: { [RELEASE]: "tree-a", [CHANGE]: "tree-a" },
    });
    expect(gh.run("freeze", RELEASE, CHANGE).status).toBe(0);
    gh.done();
  });

  test("behind a release, a workflow change waits for the tag, then passes", () => {
    const gh = behindRelease({
      appears: { "refs/tags/v1.2.15": { after: 3, sha: RELEASE } },
    });
    const result = gh.run("freeze", RELEASE, CHANGE);
    expect(result.status).toBe(0);
    expect(
      gh.calls().filter((call) => call.endsWith("git/ref/tags/v1.2.15")),
    ).toHaveLength(3);
    gh.done();
  });

  // Merge commits only since 24 Dec 2026: the release PR's commit has GitHub's own title.
  test("behind a release PR merged with a merge commit, a workflow change waits for the tag too", () => {
    const gh = behindRelease({
      messages: {
        [RELEASE]:
          "Merge pull request #3413 from acme/release/publish/v1.2.15\n\nRelease v1.2.15",
        [MOVED]: "Merge pull request #3500 from acme/fix/sidebar\n\nFix it",
      },
      appears: { "refs/tags/v1.2.15": { after: 3, sha: RELEASE } },
    });
    expect(gh.run("freeze", MOVED, CHANGE).out).toContain(
      "not behind a release",
    );
    expect(gh.run("freeze", RELEASE, CHANGE).status).toBe(0);
    expect(
      gh.calls().filter((call) => call.endsWith("git/ref/tags/v1.2.15")),
    ).toHaveLength(3);
    gh.done();
  });

  test("behind a release that is never tagged, a workflow change fails once the wait is up", () => {
    const gh = behindRelease();
    const result = gh.runWith(
      // Timed on purpose: the wait running out is what this tests, and the tag never appears.
      { env: { RELEASE_REFS_WAIT_SECONDS: "2" } },
      "freeze",
      RELEASE,
      CHANGE,
    );
    expect(result.status).toBe(1);
    expect(result.out).toContain("release refs");
    expect(result.out).not.toContain("queue");
    gh.done();
  });

  test("a title that only looks like a release does not hold a pull request", () => {
    const gh = behindRelease({
      pulls: {
        "3413": {
          head: {
            ref: "release/publish/v1.2.15",
            repo: { full_name: "someone/fork" },
          },
          labels: [],
        },
      },
    });
    expect(gh.run("freeze", RELEASE, CHANGE).status).toBe(0);
    gh.done();
  });
});
