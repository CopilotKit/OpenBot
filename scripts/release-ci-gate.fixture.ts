/**
 * The histories and CI runs the release gate's tests decide on (release-ci-gate.test.ts and
 * release-ci-gate-script.test.ts): real git repositories in a temporary directory, the Actions API's
 * shapes for runs and jobs, and a `gh` that answers `gh api` from them as the Actions API does.
 *
 * Nothing here imports the gate, so the script's own test runs against any version of it.
 */
import { expect } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

export const REPOSITORY = "CopilotKit/OpenBot";
export const CI_PATH = ".github/workflows/ci.yml";
export const PUBLISH_PATH = ".github/workflows/publish-release.yml";

/** A workflow run's fields as the Actions API returns them. */
export type Run = {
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

/** A job's fields as the Actions API returns them. */
export type Job = { name: string; conclusion: string | null };

const made: string[] = [];

/** Removes every directory made since the last call. For afterEach. */
export function cleanUp() {
  for (const dir of made.splice(0))
    rmSync(dir, { recursive: true, force: true });
}

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  made.push(dir);
  return dir;
}

export function git(repo: string, ...args: string[]): string {
  const result = Bun.spawnSync(["git", "-C", repo, ...args]);
  if (result.exitCode !== 0) {
    throw new Error(`${args.join(" ")}: ${result.stderr.toString()}`);
  }
  return result.stdout.toString().trim();
}

export function write(repo: string, files: Record<string, string>) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), text);
  }
}

export function commit(repo: string, message: string): string {
  git(repo, "add", "-A");
  git(
    repo,
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.com",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    message,
  );
  return git(repo, "rev-parse", "HEAD");
}

export const pkg = (version: string, extra: Record<string, unknown> = {}) =>
  `${JSON.stringify({ name: "openbot", version, ...extra }, null, 2)}\n`;
export const lock = (desktop: string, serde = "1.0.0") =>
  `[[package]]\nname = "openbot-desktop"\nversion = "${desktop}"\n\n[[package]]\nname = "serde"\nversion = "${serde}"\n`;
export const cargo = (version: string) =>
  `[package]\nname = "openbot-desktop"\nversion = "${version}"\nedition = "2021"\n`;
export const images = (tag: string, comment = "# The OpenBot images.") =>
  `${comment}\nOPENBOT_BACKEND_TAG=${tag}\n`;
export const policy = (version: string, from: string[]) =>
  `${JSON.stringify({ version, upgrade: { fromVersions: from } }, null, 2)}\n`;

/** ci.yml's WebKit job, naming its list one file a line as the real one does. */
export const CI_YML = `name: CI
jobs:
  app-browser-webkit:
    steps:
      - run: |
          files=(
            app/tests/sidebar-current-row.test.tsx
          )
          bun test "\${files[@]}"
`;

/** The tests main carries: a browser test on the WebKit list, two plain ones, one naming another. */
export const TESTS = {
  "app/tests/sidebar-current-row.test.tsx":
    'const asked = process.env.OPENBOT_APP_BROWSER === "1";\ntest("the current row", () => {});\n',
  "app/tests/composer.test.tsx": 'test("the composer", () => {});\n',
  "scripts/release-version.test.ts": 'test("the version", () => {});\n',
  "app/tests/no-fixed-settle-waits.test.ts":
    "// Holds app/tests/sidebar-current-row.test.tsx to waiting on what it waits for.\n",
};

/** main at 0.3.1, as a release PR is cut from it. */
export function mainAt(): { repo: string; parent: string } {
  const repo = tempDir("openbot-ci-gate-");
  git(repo, "init", "-q", "-b", "main");
  write(repo, {
    "package.json": pkg("0.3.1"),
    "desktop/src-tauri/Cargo.toml": cargo("0.3.1"),
    "desktop/src-tauri/Cargo.lock": lock("0.3.1"),
    "backend-images.env": images("main"),
    "CHANGELOG.md": "# Changelog\n\n## Unreleased\n\n- A fix.\n\n## 0.3.1\n",
    "release-policy.json": policy("v0.3.1", ["v0.3.0"]),
    "server/src/index.ts": "export const answer = 42;\n",
    "app/src/home.tsx": "export const Home = () => null;\n",
    [CI_PATH]: CI_YML,
    ...TESTS,
  });
  return { repo, parent: commit(repo, "main") };
}

/** What Create release PR writes for 0.3.2, plus whatever else the PR carries. */
export function release(
  repo: string,
  extra: Record<string, string> = {},
): string {
  write(repo, {
    "package.json": pkg("0.3.2"),
    "desktop/src-tauri/Cargo.toml": cargo("0.3.2"),
    "desktop/src-tauri/Cargo.lock": lock("0.3.2"),
    "backend-images.env": images("v0.3.2"),
    "CHANGELOG.md":
      "# Changelog\n\n## Unreleased\n\n## 0.3.2\n\n- A fix.\n\n## 0.3.1\n",
    "release-policy.json": policy("v0.3.2", ["v0.3.1", "v0.3.0"]),
    ...extra,
  });
  return commit(repo, "Release v0.3.2");
}

let ids = 100;

/** main's CI on a push, finished and passed unless told otherwise. */
export function ciRun(overrides: Partial<Run> & { head_sha: string }): Run {
  const id = overrides.id ?? ids++;
  return {
    id,
    html_url: `https://github.com/CopilotKit/OpenBot/actions/runs/${id}`,
    path: CI_PATH,
    event: "push",
    head_branch: "main",
    status: "completed",
    conclusion: "success",
    head_repository: { full_name: REPOSITORY },
    ...overrides,
  };
}

/**
 * CI's run in main's old merge queue on the commit it merged, as the Actions API still lists it for
 * commits from before the queue was removed. Only main's own push run counts now.
 */
export function oldQueueRun(
  overrides: Partial<Run> & { head_sha: string },
): Run {
  return ciRun({
    event: "merge_group",
    head_branch:
      "gh-readonly-queue/main/pr-2581-bff854d1ab9cc25580bd3efa3308a7f954069c5c",
    ...overrides,
  });
}

/** A Publish release run on a release commit, as it shows on the commit's push. */
export function publishRun(
  overrides: Partial<Run> & { head_sha: string },
): Run {
  return ciRun({ path: PUBLISH_PATH, ...overrides });
}

/** A passing run's jobs as the API lists them: some run, some skipped as nothing they read changed. */
export const GREEN_CI: Job[] = [
  { name: "changes", conclusion: "success" },
  { name: "format, lint, types", conclusion: "success" },
  { name: "tests (shard 1 of 5)", conclusion: "success" },
  { name: "tests (changed files)", conclusion: "skipped" },
  { name: "verify", conclusion: "success" },
];

/** A passing publish whose own `checks` ran, as v1.2.10's second attempt's jobs read. */
export const GREEN_PUBLISH: Job[] = [
  { name: "classify", conclusion: "success" },
  { name: "checks needed", conclusion: "success" },
  { name: "checks / tests (shard 1 of 5)", conclusion: "success" },
  { name: "checks / tests (changed files)", conclusion: "skipped" },
  { name: "checks / verify", conclusion: "success" },
  { name: "images", conclusion: "success" },
];

/**
 * A `gh` that answers `gh api` from `runs` and `jobs` as the Actions API does: the runs at a commit
 * (all workflows, or one), a run's jobs, a page at a time, and 404 for anything else. Returns the
 * directory to put first on PATH.
 */
export function fakeGh(runs: Run[], jobs: Record<number, Job[]>): string {
  const dir = tempDir("openbot-ci-gate-gh-");
  const state = join(dir, "api.json");
  writeFileSync(state, JSON.stringify({ runs, jobs }));
  const bin = join(dir, "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(
    join(bin, "gh"),
    `#!${process.execPath}
const { runs, jobs } = JSON.parse(require("node:fs").readFileSync(${JSON.stringify(state)}, "utf8"));
const [command, path] = process.argv.slice(2);
const url = new URL(path ?? "", "https://api.github.com/");
const page = Number(url.searchParams.get("page") ?? 1);
const per = Number(url.searchParams.get("per_page") ?? 30);
const slice = (list) => list.slice((page - 1) * per, page * per);
let match;
if (command !== "api") {
  console.error("unknown command");
  process.exit(1);
} else if ((match = /^\\/repos\\/[^/]+\\/[^/]+\\/actions\\/(?:workflows\\/([^/]+)\\/)?runs$/.exec(url.pathname))) {
  const all = runs.filter((run) => run.head_sha === url.searchParams.get("head_sha") &&
    (!match[1] || run.path === ".github/workflows/" + match[1]));
  console.log(JSON.stringify({ total_count: all.length, workflow_runs: slice(all) }));
} else if ((match = /^\\/repos\\/[^/]+\\/[^/]+\\/actions\\/runs\\/(\\d+)\\/jobs$/.exec(url.pathname)) && jobs[match[1]]) {
  const all = jobs[match[1]];
  console.log(JSON.stringify({ total_count: all.length, jobs: slice(all) }));
} else {
  console.error("gh: Not Found (HTTP 404)");
  process.exit(1);
}
`,
  );
  chmodSync(join(bin, "gh"), 0o755);
  return bin;
}

/**
 * Runs scripts/release-ci-gate.ts in `repo` on `sha`, as publish-release.yml's `checks needed` runs
 * it, with the `gh` in `bin`, and reads back what it wrote to $GITHUB_OUTPUT.
 */
export function runGate(repo: string, bin: string, sha: string) {
  const output = join(dirname(bin), "output");
  writeFileSync(output, "");
  const PATH = `${bin}:${process.env.PATH}`;
  // The fake is the `gh` the script finds, so no real API is reached.
  expect(Bun.which("gh", { PATH })).toBe(join(bin, "gh"));
  const result = Bun.spawnSync(
    [process.execPath, join(import.meta.dir, "release-ci-gate.ts"), sha],
    {
      cwd: repo,
      env: {
        ...process.env,
        PATH,
        GITHUB_REPOSITORY: REPOSITORY,
        GITHUB_OUTPUT: output,
        GITHUB_STEP_SUMMARY: "",
        GITHUB_RUN_ID: "1",
        CI_WAIT_SECONDS: "0",
      },
    },
  );
  // Both forms Actions reads: name=value, and name<<delimiter, the value, the delimiter.
  const outputs: Record<string, string> = {};
  const lines = readFileSync(output, "utf8").split("\n");
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index] ?? "";
    const heredoc = /^([\w-]+)<<(.+)$/.exec(line);
    if (heredoc?.[1] && heredoc[2]) {
      const end = lines.indexOf(heredoc[2], index + 1);
      outputs[heredoc[1]] = lines.slice(index + 1, end).join("\n");
      index = end;
    } else if (line.includes("=")) {
      outputs[line.slice(0, line.indexOf("="))] = line.slice(
        line.indexOf("=") + 1,
      );
    }
  }
  return {
    exitCode: result.exitCode,
    stdout: result.stdout.toString(),
    outputs,
  };
}
