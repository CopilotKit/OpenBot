#!/usr/bin/env bun
/**
 * GUARDS ON MAIN'S TIP: A PULL REQUEST'S FILE-SCANNING GUARDS PASS ON MAIN AS IT IS NOW.
 *
 * Some tests read the whole tree, not their own code: every workflow's runner, every test file's
 * timeout, every download's retries. With no merge queue and no up-to-date rule, a pull request
 * merges on a run against the main it branched from, so a guard and the files it scans can meet
 * for the first time on main, which goes red:
 *
 * - a guard lands or tightens on main, and an open pull request that never saw it merges
 *   (11 December 2026: one pull request's new downloads merged after the guard that requires their
 *   retries; another's new workflow merged after the guard that bans its runner);
 * - a pull request that changes a guard merges after main gained files the new guard rejects.
 *
 * So `guards.yml` runs these tests on the pull request merged onto main's current tip, as its own
 * required check, and this sweep runs that check again (a fresh run, `workflow_dispatch` on the pull
 * request's branch) whenever a push to main could change its answer: for every open pull request
 * when the push changed a guard or anything under .github/ or scripts/, and otherwise for the open
 * pull requests that change one themselves. Each run runs every guard: a run of some reported the
 * same required check as a run of all, and ended it (11 December 2026, #3540). Most product pushes
 * start nothing. Chromium's commit queue tests a
 * change rebased on the tip; Ramp keeps "up to date" only for the narrow kind of change that can
 * conflict without touching the same lines. This is both, for this kind.
 *
 * A guard is found, not listed: the whole CI-of-CI set (scripts/ci-of-ci.ts), and every test file
 * (not a live one) in GUARD_DIRS whose source, or a module it imports from beside it, walks the tree
 * (SCAN). A new guard is one the day it lands.
 *
 * Usage:
 *   bun scripts/guards-on-tip.ts list                     the guard test files, one per line
 *   bun scripts/guards-on-tip.ts run                      runs them, PARALLEL at a time (4 in CI, else 1)
 *   bun scripts/guards-on-tip.ts run <guard> -t <pattern> one test of one guard, as the flaky-test
 *                                                         wrapper's retry asks (scripts/flaky-tests.ts)
 *   bun scripts/guards-on-tip.ts sweep [--all] [--dry-run] (GITHUB_REPOSITORY, GH_TOKEN, BEFORE, AFTER)
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, normalize, relative } from "node:path";
import { ciOfCi } from "./ci-of-ci";
import { exitWritten } from "./exit-written";
import { GH } from "./gh";
import { processesAtOnce } from "./processes-at-once";

/**
 * Source that walks the tree (lists files it does not name) rather than reading its own module or a
 * file it names: the mark of a file-scanning guard. A file another pull request adds is one it reads.
 */
export const SCAN = /\bls-files\b|\bGlob\(|\breaddirSync\(|\bwalk\(/;

const TEST = /\.test\.(ts|tsx)$/;
const LIVE = /\.live\.test\.|-live\.test\./;
/**
 * Tests that need more than the tree and its packages (a chart rendered by helm, a database, a
 * container) run in CI's own suite, not here: guards.yml sets up bun and nothing else. Judged by
 * what a test runs (a spawn whose command is helm, docker or podman, or a database's URL), never by
 * the words: a guard that checks how CI calls `docker pull` names it without running it.
 */
const SPAWNS_TOOL = /\[\s*"(helm|docker|podman)"\s*,|\bDATABASE_URL\b/;
const SHELLS_TOOL = /\$`(helm|docker|podman)\s/;

/** A source with its comments and single-quoted strings blanked: what it runs, not what it shows. */
function code(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`])\/\/[^\n]*/g, "$1")
    .replace(/'(?:\\.|[^'\\\n])*'/g, "''");
}

/**
 * Whether a test runs helm, docker or podman, or reads a database: judged on its code, so a guard
 * whose examples spawn docker inside a quoted string (tests/ci-downloads.test.ts) is still a guard.
 */
export function needsSetup(source: string): boolean {
  return SPAWNS_TOOL.test(code(source)) || SHELLS_TOOL.test(source);
}

/** The local modules a source imports from beside it ("./x", "../scripts/x"), as repository paths. */
export function localImports(file: string, source: string): string[] {
  const found = new Set<string>();
  for (const match of source.matchAll(/from\s+"(\.{1,2}\/[^"]+)"/g)) {
    const spec = match[1] as string;
    const base = normalize(join(dirname(file), spec));
    for (const candidate of [base, `${base}.ts`, `${base}.tsx`])
      if (/\.tsx?$/.test(candidate)) {
        found.add(candidate);
        break;
      }
  }
  return [...found];
}

/** Whether a test file is a guard, from its source and the sources of the modules it imports. */
export function isGuard(
  file: string,
  source: string,
  read: (path: string) => string | undefined,
): boolean {
  if (!TEST.test(file) || LIVE.test(file) || needsSetup(source)) return false;
  if (SCAN.test(source)) return true;
  return localImports(file, source).some((path) => {
    const imported = read(path);
    return imported !== undefined && SCAN.test(imported);
  });
}

export const guardDirs = (root: string) =>
  (process.env.GUARD_DIRS ?? "scripts tests")
    .split(/\s+/)
    .filter((dir) => dir && existsSync(join(root, dir)));

/** A test that needs a real browser: it runs in CI's real-browser jobs, not here. */
const BROWSER = /\.browser\.test\./;

/**
 * Code (its comments left out) that reads CI's files: a path into .github/ or the repository's
 * scripts/, a file it opens or a module it imports.
 */
export const READS_CI =
  /\.github\/|["'`]\.github["'`]|["'`]scripts\/|["'`]scripts["'`]/;

/** A source with its comments blanked, its strings kept: the paths it names in code. */
export function withoutComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`\\])\/\/[^\n]*/g, "$1");
}

/** Whether a test's code reads .github/ or scripts/: a path it names, or a module it imports. */
export function readsCi(file: string, source: string): boolean {
  return (
    READS_CI.test(withoutComments(source)) ||
    localImports(file, source).some(
      (path) => path.startsWith("scripts/") || path.startsWith(".github/"),
    )
  );
}

/**
 * Whether a test must run on main's tip, besides the CI-of-CI set and the tree walkers: every test
 * under scripts/ (CI's own code, all of it; the ones that look like they need docker or a database
 * fake them), and every other test that reads .github/ or scripts/, unless it needs a browser,
 * helm, docker or a database, which CI's own suite gives it. On 11 December 2026 a pull request's
 * guards ran one test of the 93, and scripts/fetched-by-other-repos.test.ts, which checks what
 * other repositories fetch from scripts/, first ran on main, red.
 */
export function mustRun(file: string, source: string): boolean {
  if (!TEST.test(file) || LIVE.test(file)) return false;
  if (file.startsWith("scripts/")) return true;
  if (BROWSER.test(file) || needsSetup(source)) return false;
  return readsCi(file, source);
}

/** Every test file in the repository, from git (what a pull request merged onto main holds). */
function testFiles(root: string): string[] {
  const listed = Bun.spawnSync(
    ["git", "ls-files", "--", "*.test.ts", "*.test.tsx"],
    { cwd: root, stdout: "pipe", stderr: "pipe" },
  );
  if (listed.exitCode !== 0)
    throw new Error(`git ls-files failed: ${listed.stderr.toString().trim()}`);
  return listed.stdout
    .toString()
    .split("\n")
    .filter((file) => file && !file.split("/").includes("node_modules"));
}

/**
 * The guard test files: the whole CI-of-CI set (scripts/ci-of-ci.ts, every test that reads what CI
 * runs on), every test in GUARD_DIRS that walks the tree, and every test mustRun names. And every
 * path whose change can change a guard's answer: each guard and the modules it imports from beside it.
 */
export function guards(root: string): {
  tests: string[];
  paths: Set<string>;
  /** Each guard path, and the guard tests that change when it does (a test, or its importers). */
  testsOf: Map<string, string[]>;
} {
  const read = (path: string) =>
    existsSync(join(root, path))
      ? readFileSync(join(root, path), "utf8")
      : undefined;
  const found = new Set<string>();
  for (const file of ciOfCi(root)) {
    const source = read(file);
    if (source !== undefined && !LIVE.test(file) && !needsSetup(source))
      found.add(file);
  }
  for (const dir of guardDirs(root))
    for (const name of readdirSync(join(root, dir))) {
      const file = `${dir}/${name}`;
      const source = TEST.test(name) ? read(file) : undefined;
      if (source !== undefined && isGuard(file, source, read)) found.add(file);
    }
  for (const file of testFiles(root)) {
    const source = read(file);
    if (source !== undefined && mustRun(file, source)) found.add(file);
  }
  const tests = [...found].sort();
  const testsOf = new Map<string, string[]>(tests.map((t) => [t, [t]]));
  for (const file of tests)
    for (const path of localImports(file, read(file) ?? ""))
      if (read(path) !== undefined && !found.has(path))
        testsOf.set(path, [...(testsOf.get(path) ?? []), file]);
  return { tests, paths: new Set(testsOf.keys()), testsOf };
}

/** The nearest folder above a file with a package.json: where its tests run from (its bunfig). */
function packageOf(root: string, file: string): string {
  let at = dirname(join(root, file));
  while (at.startsWith(root) && !existsSync(join(at, "package.json")))
    at = dirname(at);
  return at.startsWith(root) ? at : root;
}

const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");
const FILE_HEADER = /^(?:\.\/)?([^\s()][^\s]*\.[cm]?[jt]sx?):$/;
const COUNT = /^\s*(\d+) (pass|fail|skip|todo|errors?)\s*$/;

/**
 * One slice's `bun test` output, as the run passes it on to scripts/flaky-tests.ts (guards.yml runs
 * this under it, as every test step runs): each file bun names, named from the repository's root
 * (a slice of desktop/ names `src/x.test.ts`, which is `desktop/src/x.test.ts`), so a test set aside
 * or tried again is the same test as anywhere else; and its closing counts taken out and returned,
 * to be added up for the run, since the wrapper reads one set of counts.
 */
export function relayed(
  where: string,
  output: string,
): { text: string; counts: Record<string, number> } {
  const counts: Record<string, number> = {};
  const lines: string[] = [];
  for (const line of output.split("\n")) {
    const plain = line.replace(ANSI, "").trim();
    const count = COUNT.exec(plain);
    if (count) {
      const kind = (count[2] as string).startsWith("error")
        ? "error"
        : (count[2] as string);
      counts[kind] = (counts[kind] ?? 0) + Number(count[1]);
      continue;
    }
    // On GitHub Actions bun prints a file's header as a log group (`::group::x.test.ts:`).
    const group = /^(::group::|##\[group\])/.exec(plain)?.[0] ?? "";
    const header = FILE_HEADER.exec(plain.slice(group.length));
    lines.push(
      header && where !== "."
        ? `${group}${where}/${header[1] as string}:`
        : line,
    );
  }
  return { text: lines.join("\n"), counts };
}

/**
 * What a process that stopped short had printed, its results set off, so scripts/flaky-tests.ts takes
 * none of them for a result: every one of its files runs again.
 */
const withoutResults = (text: string) =>
  text.replace(/^(\((?:pass|fail|skip|todo)\))/gm, "| $1");

/**
 * The most test files one bun process runs. Bun runs every file it is given in one process, and what
 * a file leaves in memory (a module's cache, a parsed tree) stays until that process ends: with a
 * quarter of the guards in each, one grew to 2.7 GB of the runner's 8, and to 1.5 GB with 8 files
 * (28 Dec 2026, run 52332259918). A new process every few files gives it all back, as Jest does with a
 * worker past `workerIdleMemoryLimit` and Vitest past `vmMemoryLimit`. It also shares the work out:
 * a quarter each left some processes idle while the slowest one finished.
 */
export const FILES_A_PROCESS = 8;

/**
 * How many guard processes run at once: PARALLEL when given, 4 in CI, one on a machine a run shares
 * (scripts/processes-at-once.ts).
 */
export const guardsAtOnce = (env: Record<string, string | undefined>) =>
  processesAtOnce(env, ["PARALLEL"], 4);

/**
 * Runs the guards, each from its own package, guardsAtOnce processes at a time (each FILES_A_PROCESS of
 * one package's files at most), and says which failed. Exit 1 when any did. A process that ends
 * before bun's closing counts (killed, or crashed) runs its files once more; one that does so again
 * fails the run by name, and the run then has no counts, so no test set aside can pass it.
 * Bun's output goes to stderr, where scripts/flaky-tests.ts reads it, with the run's counts at the
 * end. `pattern`, with one test file given, runs only the tests it matches (`-t`): the wrapper's retry
 * of one test, in a fresh process.
 * `--retry=1`, when the run is given it, goes on to bun: a wrapper that leaves the retry to bun.
 */
async function runGuards(
  root: string,
  tests: string[],
  pattern?: string,
  retry = false,
) {
  const parallel = guardsAtOnce(process.env);
  const groups = new Map<string, string[]>();
  for (const file of tests) {
    const pkg = packageOf(root, file);
    groups.set(pkg, [
      ...(groups.get(pkg) ?? []),
      relative(pkg, join(root, file)),
    ]);
  }
  const slices: { pkg: string; files: string[]; again?: boolean }[] = [];
  // Dealt out like cards, not cut in runs of eight: the tests that scan the whole tree are neighbours
  // by name, and four processes of them at once took a scan of 4 s to 11 (run 52333605860).
  for (const [pkg, files] of groups) {
    const processes = Math.ceil(files.length / FILES_A_PROCESS);
    for (let i = 0; i < processes; i++)
      slices.push({ pkg, files: files.filter((_, n) => n % processes === i) });
  }
  let failed = false;
  let stopped = false;
  const counts: Record<string, number> = {};
  const queue = [...slices];
  await Promise.all(
    Array.from({ length: parallel }, async () => {
      for (let slice = queue.shift(); slice; slice = queue.shift()) {
        const proc = Bun.spawn(
          [
            "bun",
            "test",
            ...slice.files.map((f) => `./${f}`),
            ...(retry ? ["--retry=1"] : []),
            ...(pattern === undefined ? [] : ["-t", pattern]),
          ],
          { cwd: slice.pkg, stdout: "pipe", stderr: "pipe" },
        );
        const [out, err, code] = await Promise.all([
          new Response(proc.stdout).text(),
          new Response(proc.stderr).text(),
          proc.exited,
        ]);
        const where = relative(root, slice.pkg) || ".";
        const relay = relayed(where, `${out}${err}`);
        const most = `${Math.round((proc.resourceUsage()?.maxRSS ?? 0) / 1e6)} MB at most`;
        // Bun prints "N pass" at the end of every run that got there, even one with no test to run.
        if (relay.counts.pass === undefined) {
          const how = `ended ${proc.signalCode ? `by ${proc.signalCode}` : `with exit ${code}`} before its closing counts (${most}): ${where}: ${slice.files.join(" ")}`;
          process.stderr.write(
            `::group::${how}\n${withoutResults(relay.text)}\n::endgroup::\n`,
          );
          if (slice.again) {
            failed = stopped = true;
            console.log(
              `::error title=Guards stopped on main's tip::bun ${how}. It did so twice, so these guards have no answer.`,
            );
          } else {
            console.log(
              `::warning title=Guards run again::bun ${how}. They run once more, in a new process.`,
            );
            queue.push({ ...slice, again: true });
          }
          continue;
        }
        for (const [kind, n] of Object.entries(relay.counts))
          counts[kind] = (counts[kind] ?? 0) + n;
        process.stderr.write(
          `::group::${where}: ${slice.files.join(" ")} (${code === 0 ? "passed" : "FAILED"}, ${most})\n${relay.text}\n::endgroup::\n`,
        );
        if (code !== 0) {
          failed = true;
          for (const line of `${out}\n${err}`.split("\n"))
            if (line.startsWith("(fail)"))
              console.log(
                `::error title=Guard failed on main's tip::${where}: ${line}`,
              );
        }
      }
    }),
  );
  // With a process that never reached its counts, the run has none: scripts/flaky-tests.ts fails it.
  if (!stopped)
    process.stderr.write(
      `${Object.entries(counts)
        .map(([kind, n]) => ` ${n} ${kind}`)
        .join("\n")}\n`,
    );
  return failed;
}

export interface OpenPull {
  number: number;
  headRefName: string;
  isCrossRepository: boolean;
  isDraft: boolean;
  files: string[];
  /** More files than were read: treated as changing a guard. */
  truncated: boolean;
  /** Test files the pull request adds that are guards themselves (read at its head). */
  addsGuards: string[];
  /** The head commit, where the sweep reads whether the branch's guards.yml can be dispatched. */
  headRefOid?: string;
}

export interface Target {
  pull: OpenPull;
  why: string;
}

/**
 * A path whose change can change a guard's answer: a guard or a module one imports, or anything
 * under .github/ or scripts/, which the guards read without importing (a manifest, a workflow).
 */
export const changesGuards = (path: string, testsOf: Map<string, string[]>) =>
  testsOf.has(path) ||
  path.startsWith(".github/") ||
  path.startsWith("scripts/");

/**
 * The open pull requests whose guards check a push to main can change, and which guards: every
 * guard on every open pull request when the push changed one; otherwise, on the pull requests that
 * change or add a guard themselves, just those guards. Drafts are left until they are ready (that
 * event runs the check), and a fork's branch cannot be dispatched on.
 */
export function sweepTargets(
  changedOnMain: string[],
  pulls: OpenPull[],
  testsOf: Map<string, string[]>,
  all = false,
): Target[] {
  const mainGuard = changedOnMain.find((path) => changesGuards(path, testsOf));
  const targets: Target[] = [];
  for (const pull of pulls) {
    if (pull.isDraft || pull.isCrossRepository) continue;
    if (all) targets.push({ pull, why: "every open pull request, by hand" });
    else if (mainGuard)
      targets.push({ pull, why: `main changed the guard ${mainGuard}` });
    else if (pull.truncated)
      targets.push({
        pull,
        why: "it changes more files than were read, and main moved",
      });
    else {
      const own = [
        ...pull.files.filter((path) => changesGuards(path, testsOf)),
        ...pull.addsGuards,
      ];
      if (own.length)
        targets.push({
          pull,
          why: `it changes ${[...new Set(own)].slice(0, 5).join(", ")}${own.length > 5 ? " and more" : ""}, and main moved`,
        });
    }
  }
  return targets;
}

// --- GitHub ------------------------------------------------------------------------------------
//
// The Actions token's REST quota is the scarce thing (1,000 requests an hour for a repository's
// GITHUB_TOKEN; https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api).
// So the sweep reads with GraphQL (its own points budget, and one query for every open pull request
// and its files), finds what main changed with git (no API at all), and spends REST only on the
// dispatches it needs, one each. It reads the REST quota first (GET /rate_limit does not count
// against it) and holds back a reserve for everything else the repository's CI does; below that it
// waits for the reset. A rate-limit answer is waited on and tried again, never a failure: a
// dispatch left undone leaves that pull request's last run of the check as it was.

/** Runs gh with these arguments and returns what it printed; throws with gh's own message. */
export type Gh = (args: string[]) => string;

/**
 * The GitHub CLI through scripts/gh.sh, the one retry for every gh call CI makes: a 5xx, a dropped
 * connection or an answer cut short is tried again with full jitter, a rate limit waited out as
 * GitHub asks. No loop of its own here: until 17 Dec 2026 one sat on top, with its own words
 * (`HTTP 5xx` or `timeout` only) and a fixed wait, and a bare `gh` when gh.sh was missing.
 */
const ghCli: Gh = (args) => {
  const result = Bun.spawnSync([...GH, ...args], {
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.exitCode === 0) return result.stdout.toString();
  throw new Error(
    `gh ${args[0]} ${args[1] ?? ""} failed: ${result.stderr.toString().trim()}`,
  );
};

/** GitHub's answers that mean "too many requests, wait": primary and secondary limits alike. */
export const RATE_LIMITED =
  /rate limit|HTTP 429|abuse detection|secondary rate|was submitted too quickly/i;

const QUERY = `query($owner: String!, $name: String!, $after: String) {
  rateLimit { remaining resetAt }
  repository(owner: $owner, name: $name) {
    pullRequests(states: OPEN, baseRefName: "main", first: 50, after: $after) {
      pageInfo { hasNextPage endCursor }
      nodes {
        number headRefName headRefOid isCrossRepository isDraft
        files(first: 100) { totalCount nodes { path changeType } }
      }
    }
  }
}`;

interface PullNode {
  number: number;
  headRefName: string;
  headRefOid: string;
  isCrossRepository: boolean;
  isDraft: boolean;
  files: { totalCount: number; nodes: { path: string; changeType: string }[] };
}

/** The open pull requests into main, their files, and the guards they add: GraphQL only. */
export function openPulls(
  gh: Gh,
  owner: string,
  name: string,
  root: string,
): OpenPull[] {
  const nodes: PullNode[] = [];
  let after: string | undefined;
  for (;;) {
    const page = JSON.parse(
      gh([
        "api",
        "graphql",
        "-f",
        `query=${QUERY}`,
        "-f",
        `owner=${owner}`,
        "-f",
        `name=${name}`,
        ...(after ? ["-f", `after=${after}`] : []),
      ]),
    ).data.repository.pullRequests as {
      pageInfo: { hasNextPage: boolean; endCursor: string };
      nodes: PullNode[];
    };
    nodes.push(...page.nodes);
    if (!page.pageInfo.hasNextPage) break;
    after = page.pageInfo.endCursor;
  }
  const dirs = guardDirs(root);
  // Test files a pull request adds in the guard directories, read at its head in one query.
  const added = nodes.flatMap((pull) =>
    pull.isDraft || pull.isCrossRepository
      ? []
      : pull.files.nodes
          .filter(
            (file) =>
              file.changeType === "ADDED" &&
              TEST.test(file.path) &&
              dirs.some((dir) => file.path.startsWith(`${dir}/`)),
          )
          .map((file) => ({
            pull: pull.number,
            oid: pull.headRefOid,
            path: file.path,
          })),
  );
  const adds = new Map<number, string[]>();
  if (added.length) {
    const fields = added
      .map(
        (file, i) =>
          `f${i}: object(expression: ${JSON.stringify(`${file.oid}:${file.path}`)}) { ... on Blob { text } }`,
      )
      .join("\n");
    const repository = JSON.parse(
      gh([
        "api",
        "graphql",
        "-f",
        `query=query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { ${fields} } }`,
        "-f",
        `owner=${owner}`,
        "-f",
        `name=${name}`,
      ]),
    ).data.repository as Record<string, { text?: string } | null>;
    const read = (path: string) =>
      existsSync(join(root, path))
        ? readFileSync(join(root, path), "utf8")
        : undefined;
    added.forEach((file, i) => {
      const text = repository[`f${i}`]?.text;
      if (text && isGuard(file.path, text, read))
        adds.set(file.pull, [...(adds.get(file.pull) ?? []), file.path]);
    });
  }
  return nodes.map((pull) => ({
    number: pull.number,
    headRefName: pull.headRefName,
    isCrossRepository: pull.isCrossRepository,
    isDraft: pull.isDraft,
    files: pull.files.nodes.map((file) => file.path),
    truncated: pull.files.totalCount > pull.files.nodes.length,
    addsGuards: adds.get(pull.number) ?? [],
    headRefOid: pull.headRefOid,
  }));
}

/**
 * The workflow a dispatch runs is the branch's own copy, so a branch from before guards.yml, or
 * before its `workflow_dispatch`, answers 422 ("Workflow does not have 'workflow_dispatch'
 * trigger": #870, Guards sweep run 48739024266, 11 December 2026). Read each target's copy at its head, in
 * one GraphQL query, and skip those that can't be dispatched: they get the check when they next
 * merge main, which a merge needs anyway. True for a pull request whose head was not read.
 */
export function dispatchable(
  gh: Gh,
  owner: string,
  name: string,
  pulls: OpenPull[],
): Map<number, boolean> {
  const read = pulls.filter((pull) => pull.headRefOid);
  const answer = new Map<number, boolean>(pulls.map((p) => [p.number, true]));
  if (!read.length) return answer;
  const fields = read
    .map(
      (pull, i) =>
        `w${i}: object(expression: ${JSON.stringify(`${pull.headRefOid}:.github/workflows/guards.yml`)}) { ... on Blob { text } }`,
    )
    .join("\n");
  const repository = JSON.parse(
    gh([
      "api",
      "graphql",
      "-f",
      `query=query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { ${fields} } }`,
      "-f",
      `owner=${owner}`,
      "-f",
      `name=${name}`,
    ]),
  ).data.repository as Record<string, { text?: string } | null>;
  read.forEach((pull, i) => {
    answer.set(
      pull.number,
      /^\s*workflow_dispatch:/m.test(repository[`w${i}`]?.text ?? ""),
    );
  });
  return answer;
}

/** A dispatch the branch itself refuses: no guards.yml there, or one without the trigger. */
export const NOT_DISPATCHABLE =
  /HTTP 422|does not have 'workflow_dispatch' trigger|HTTP 404|could not find any workflows|not found on the default branch/i;

/**
 * The files a push to main changed, from git (the sweep's checkout has main's history): no API.
 * Null when `before` is no commit of this history (a new branch, a force push): every guard then
 * counts as changed.
 */
export function changedOnMain(
  root: string,
  before: string,
  after: string,
): string[] | null {
  if (!/^[0-9a-f]{40}$/.test(before) || /^0+$/.test(before)) return null;
  const diff = Bun.spawnSync(
    ["git", "diff", "--name-only", "--no-renames", before, after],
    { cwd: root, stdout: "pipe", stderr: "pipe" },
  );
  if (diff.exitCode !== 0) return null;
  return diff.stdout.toString().split("\n").filter(Boolean);
}

export interface SweepOptions {
  root: string;
  repository: string;
  /** What the push to main changed; null when unknown (every guard counts as changed). */
  changed: string[] | null;
  all: boolean;
  dryRun: boolean;
  gh: Gh;
  sleep: (ms: number) => void;
  now: () => number;
  log: (line: string) => void;
  /** REST requests left alone for the rest of the repository's CI (RESERVE, default 200). */
  reserve?: number;
  /** The longest the sweep waits for the quota's reset before it leaves the rest (default 10 min). */
  maxWait?: number;
  /** A draw in [0, 1) for each rate-limit wait's random part. Default: Math.random. */
  random?: () => number;
}

export interface SweepResult {
  dispatched: number[];
  /** Pull requests left undispatched because the quota stayed out of reach. */
  left: number[];
  /** Branches whose guards.yml can't be dispatched (none there, or no trigger): they wait for main. */
  skipped: number[];
  /** Dispatches that failed for another reason, with GitHub's answer; the sweep carried on. */
  failed: { pull: number; said: string }[];
  /** The sweep's own requests: GraphQL queries, REST requests, and quota reads (free). */
  calls: { graphql: number; rest: number; rateLimit: number };
}

/** The sweep: GraphQL to read, git for main's change, one REST request per dispatch. */
export function sweep(options: SweepOptions): SweepResult {
  const { root, repository, gh: run, sleep, now, log } = options;
  const reserve = options.reserve ?? 200;
  const maxWait = options.maxWait ?? 10 * 60_000;
  const calls = { graphql: 0, rest: 0, rateLimit: 0 };
  const gh: Gh = (args) => {
    if (args[0] === "api" && args[1] === "graphql") calls.graphql++;
    else if (args[0] === "api" && args[1] === "rate_limit") calls.rateLimit++;
    else calls.rest++;
    return run(args);
  };
  const random = options.random ?? Math.random;
  /**
   * The wait after the `attempt`th rate-limit answer: a minute, then two, plus up to a tenth more at
   * random, as scripts/gh.sh adds, so sweeps a limit hit together don't ask again together.
   */
  const limitWait = (attempt: number): number => {
    const least = 60_000 * 2 ** (attempt - 1);
    return least + Math.round((least / 10) * random());
  };
  // A rate-limit answer: wait (a minute, then two) and try again; then leave it, with a warning.
  const patiently = (args: string[]): string | undefined => {
    for (let attempt = 1; ; attempt++) {
      try {
        return gh(args);
      } catch (error) {
        const said = error instanceof Error ? error.message : String(error);
        if (!RATE_LIMITED.test(said)) throw error;
        if (attempt > 2) {
          log(
            `::warning title=Guards sweep::GitHub's rate limit held: ${said}`,
          );
          return undefined;
        }
        log(`GitHub's rate limit (try ${attempt}): waiting before the next.`);
        sleep(limitWait(attempt));
      }
    }
  };
  const [owner, name] = repository.split("/");
  if (!owner || !name) throw new Error("GITHUB_REPOSITORY must be owner/name.");
  const { tests, paths, testsOf } = guards(root);
  const pulls = (() => {
    for (let attempt = 1; ; attempt++) {
      try {
        return openPulls(gh, owner, name, root);
      } catch (error) {
        const said = error instanceof Error ? error.message : String(error);
        if (!RATE_LIMITED.test(said)) throw error;
        if (attempt > 2) {
          log(
            `::warning title=Guards sweep::GitHub's rate limit held; nothing dispatched: ${said}`,
          );
          return undefined;
        }
        log(`GitHub's rate limit (try ${attempt}): waiting before the next.`);
        sleep(limitWait(attempt));
      }
    }
  })();
  const result: SweepResult = {
    dispatched: [],
    left: [],
    skipped: [],
    failed: [],
    calls,
  };
  if (pulls === undefined) return result;
  const wanted = sweepTargets(
    options.changed ?? [...paths],
    pulls,
    testsOf,
    options.all,
  );
  log(
    `${tests.length} guards; ${options.changed === null ? "no usable before" : `${options.changed.length} files changed on main`}; ${pulls.length} open pull requests; ${wanted.length} to check again.`,
  );
  if (!wanted.length) return result;
  const canDispatch = dispatchable(
    gh,
    owner,
    name,
    wanted.map((t) => t.pull),
  );
  const targets = wanted.filter((t) => canDispatch.get(t.pull.number));
  result.skipped = wanted
    .filter((t) => !canDispatch.get(t.pull.number))
    .map((t) => t.pull.number);
  if (result.skipped.length)
    log(
      `${result.skipped.length} branches predate guards.yml's dispatch and get the check when they next merge main: ${result.skipped.map((n) => `#${n}`).join(", ")}.`,
    );
  if (options.dryRun) {
    for (const { pull, why } of targets) log(`#${pull.number}: ${why}.`);
    return result;
  }
  if (!targets.length) return result;
  // The REST quota, read once (free), then counted down here; re-read only after a wait.
  let remaining = 0;
  let reset = 0;
  const readQuota = () => {
    const core = (
      JSON.parse(gh(["api", "rate_limit"])) as {
        resources: { core: { remaining: number; reset: number } };
      }
    ).resources.core;
    remaining = core.remaining;
    reset = core.reset * 1000;
  };
  readQuota();
  for (const [i, { pull, why }] of targets.entries()) {
    if (remaining <= reserve) {
      const wait = reset - now() + 1000;
      if (wait > maxWait) {
        result.left = targets.slice(i).map((t) => t.pull.number);
        log(
          `::warning title=Guards sweep::${remaining} REST requests left, under the reserve of ${reserve}, until ${new Date(reset).toISOString()}: ${result.left.length} pull requests keep their last run (${result.left.map((n) => `#${n}`).join(", ")}).`,
        );
        break;
      }
      log(
        `${remaining} REST requests left, under the reserve of ${reserve}: waiting ${Math.ceil(Math.max(wait, 0) / 1000)} s for the reset.`,
      );
      sleep(Math.max(wait, 0));
      readQuota();
      if (remaining <= reserve) {
        result.left = targets.slice(i).map((t) => t.pull.number);
        log(
          `::warning title=Guards sweep::Still ${remaining} REST requests left after the reset: ${result.left.length} pull requests keep their last run.`,
        );
        break;
      }
    }
    log(`#${pull.number} (${pull.headRefName}): ${why}.`);
    // One pull request's refusal never ends the sweep: note it and go on to the next.
    let done: string | undefined;
    try {
      done = patiently([
        "workflow",
        "run",
        "guards.yml",
        "--repo",
        repository,
        "--ref",
        pull.headRefName,
        "-f",
        `pull=${pull.number}`,
      ]);
    } catch (error) {
      remaining--;
      const said = error instanceof Error ? error.message : String(error);
      if (NOT_DISPATCHABLE.test(said)) {
        result.skipped.push(pull.number);
        log(
          `#${pull.number}: its branch can't be dispatched on (${said}); it gets the check when it next merges main.`,
        );
      } else {
        result.failed.push({ pull: pull.number, said });
        log(`#${pull.number}: the dispatch failed (${said}); going on.`);
      }
      continue;
    }
    remaining--;
    if (done === undefined) {
      result.left = targets.slice(i).map((t) => t.pull.number);
      break;
    }
    result.dispatched.push(pull.number);
  }
  if (result.failed.length)
    log(
      `::warning title=Guards sweep::${result.failed.length} dispatches failed and keep their pull request's last run: ${result.failed.map((f) => `#${f.pull} (${f.said})`).join("; ")}`,
    );
  log(
    `Dispatched ${result.dispatched.length}, skipped ${result.skipped.length}, left ${result.left.length}, failed ${result.failed.length}. Requests: ${calls.graphql} GraphQL, ${calls.rest} REST, ${calls.rateLimit} quota reads (free).`,
  );
  return result;
}

async function main() {
  const root = join(import.meta.dir, "..");
  const command = process.argv[2];
  if (command === "list") {
    console.log(guards(root).tests.join("\n"));
    return;
  }
  if (command === "run") {
    // Every guard, every time. A run of some of them reported the same required check as a run of
    // all of them, and cancelled it (11 December 2026: #3540 merged on a run of 1 guard of 93).
    const { tests } = guards(root);
    // The one narrowing: scripts/flaky-tests.ts trying one failed test of a guard again, on its
    // own in a fresh process (`run <guard file> -t <its exact pattern>`), after the run of all.
    const args = process.argv.slice(3);
    const retry = args.includes("--retry=1");
    const at = args.indexOf("-t");
    if (at >= 0) {
      const files = args
        .filter((arg, i) => i !== at && i !== at + 1 && !arg.startsWith("-"))
        .map((file) => normalize(file));
      const pattern = args[at + 1];
      if (files.length !== 1 || !tests.includes(files[0] as string) || !pattern)
        throw new Error(
          "A retry names one guard file and its test: run <guard file> -t <pattern>.",
        );
      return exitWritten(
        (await runGuards(root, files, pattern, retry)) ? 1 : 0,
      );
    }
    console.log(`${tests.length} guards on ${process.env.TIP ?? "this tree"}.`);
    return exitWritten(
      (await runGuards(root, tests, undefined, retry)) ? 1 : 0,
    );
  }
  if (command !== "sweep")
    throw new Error(
      "Usage: bun scripts/guards-on-tip.ts list | run | sweep [--all] [--dry-run]",
    );
  const all = process.argv.includes("--all");
  sweep({
    root,
    repository: process.env.GITHUB_REPOSITORY ?? "",
    changed: all
      ? []
      : changedOnMain(root, process.env.BEFORE ?? "", process.env.AFTER ?? ""),
    all,
    dryRun: process.argv.includes("--dry-run"),
    gh: ghCli,
    sleep: Bun.sleepSync,
    now: Date.now,
    log: (line) => console.log(line),
    reserve: Number(process.env.RESERVE ?? 200),
  });
}

if (import.meta.main) {
  main().catch((error) => {
    console.error(
      `::error::${error instanceof Error ? error.message : String(error)}`,
    );
    process.exit(1);
  });
}
