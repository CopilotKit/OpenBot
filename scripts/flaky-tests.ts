#!/usr/bin/env bun
/**
 * Flaky tests, set aside automatically, so a test that flakes never fails a pull request or main.
 *
 * RETRY. CI runs every test once more when it fails (`bun test --retry=1`). A test that fails and
 * then passes is flaky: the run passes, and the test is named as flaky in the job's notes.
 *
 * QUARANTINE. Each open `flaky-test` issue titled "Flaky test: <name>" that the watch
 * (scripts/flaky-tests-watch.ts) opened, reopened or took on from a recorded fail-then-pass, and so
 * carries its state block, sets that test aside. Any other such issue sets nothing aside. A test
 * set aside still runs in every job it ran in before, and its result is still recorded, but its
 * failure does not fail the job: when every test that failed is set aside, and nothing else went
 * wrong (a file that failed to load, an error between tests), the job passes. Anything else still
 * fails, as before. This is how Trunk, Buildkite Test Engine ("mute"), Datadog and Airtable treat a
 * test in quarantine: it runs, and its result does not count.
 *
 * NOTES. Each step this wraps leaves one GitHub notice titled "Flaky tests" on the run, one line a
 * test: the flaky ones, and how each test set aside did. `scripts/flaky-tests-watch.ts` reads those
 * notes after the run, opens or reopens the issue for a new flaky test (owner, review date), counts
 * the runs a test set aside passes in a row, and closes its issue once it has passed enough of them.
 * The job's summary lists every test set aside, so none is set aside unseen.
 *
 *   bun scripts/flaky-tests.ts quarantine <file>
 *
 * reads the tests set aside from GITHUB_REPOSITORY's issues with GH_TOKEN (issues: read), in one
 * request, and writes them to <file>. CI does that once a run, in ci.yml's `changes`, and hands the
 * list to each test job, whose flaky-tests-quarantine step (.github/actions/flaky-tests-quarantine)
 * writes it to flaky-tests-quarantine.json in the runner's temporary folder, where the test steps
 * read it (FLAKY_TESTS_QUARANTINE names another file). When the read fails, a rate limit included,
 * the file says why, nothing is set aside, every failure counts, and the step still passes.
 *
 *   bun scripts/flaky-tests.ts run [--root <dir>] [--junit <report> | --rerun cargo|go] -- <command...>
 *
 * runs a `bun test` command (directly, or inside `docker run`) under these rules, with the list from
 * that file (scripts/test-ci.ts and scripts/ci-run-tests.ts apply them the same way). `--root` is
 * the folder bun ran in, from the repository's root, when it was not the root itself.
 *
 * With `--junit <report>`, it runs a runner that retries a failed test once by itself and writes
 * JUnit, and judges the report it leaves rather than bun's output (parseJUnit): `pytest --reruns 1`
 * (pytest-rerunfailures, pytest having no retry of its own).
 *
 * With `--rerun cargo` or `--rerun go`, it runs `cargo test` or `go test`, which cannot retry, and
 * then only the tests that failed once more, by name, in the same harness (runWithRerun): cargo
 * test's `-- --exact <names>` keeps the suite's in-process locks, which a runner that gives each
 * test a process of its own (cargo-nextest) does not. The same list, the same notes, the same watch.
 */
import {
  appendFileSync,
  existsSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { exitWritten } from "./exit-written";
import { fetchWithRetry, rateLimited } from "./fetch-retry";

export const LABEL = "flaky-test";
export const TITLE_PREFIX = "Flaky test: ";
/** The title of the notice each wrapped step leaves (scripts/flaky-tests-watch.ts reads it). */
export const NOTE_TITLE = "Flaky tests";
/** The runs in a row a test set aside has to pass, first time, to be released. */
export const RELEASE_AFTER = 60;
/** Days from setting a test aside to the date its owner is asked to look at it again. */
export const REVIEW_DAYS = 14;

/**
 * A TEST THAT NEVER PASSES IS BROKEN, NOT FLAKY. A flaky test "exhibits both a passing and a failing
 * result with the same code" (Google Testing Blog, 2016); Bazel marks a `flaky` test failed "only if
 * it fails each time"; Trunk never quarantines a test whose status is Broken, "they represent real
 * failures". So the list excuses a test only while it also passes: one set aside that passed no
 * attempt, first go or retry, in this many runs in a row is broken. The watch closes its issue
 * (scripts/flaky-tests-watch.ts), the list leaves it off, and its failures count. Ten runs is twenty
 * attempts without one pass.
 */
export const BROKEN_AFTER = 10;

/**
 * A test's name as an issue title holds it: no mention pings anybody, no backtick ends a code span,
 * and at most 180 characters (scripts/ci-watch.ts names its issues the same way).
 */
export function identity(name: string): string {
  return name.replaceAll("@", "@​").replaceAll("`", "'").slice(0, 180);
}

// ---------------------------------------------------------------------------------------------
// What bun said.

export type BunStatus = "pass" | "fail" | "skip" | "todo";
export type BunTest = {
  file: string;
  name: string;
  status: BunStatus;
  /** 1 on the first go; 2 when it took the retry. */
  attempt: number;
  /** A failure bun tied to no test, which it said was a hook that ran out of time. */
  hookTimedOut?: boolean;
};
export type BunRun = {
  tests: BunTest[];
  /** Bun's closing counts: `N pass`, `N fail`, `N error`. Missing when bun never got that far. */
  counts: Partial<Record<"pass" | "fail" | "skip" | "todo" | "error", number>>;
};

const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");
const FILE_HEADER = /^([^\s()][^\s]*\.[cm]?[jt]sx?):$/;
const RESULT =
  /^\((pass|fail|skip|todo)\) (.+?)(?: \(attempt (\d+)\))?(?: \[[\d.]+m?s\])?$/;
const COUNT = /^(\d+) (pass|fail|skip|todo|errors?)$/;
/** Bun's name for a failure it ties to no test, such as a file's afterAll. */
export const UNNAMED = "(unnamed)";
/** What bun says under such a failure when it was a hook that ran out of time. */
const HOOK_TIMED_OUT = /^\^ a beforeEach\/afterEach hook timed out/;
/** The header of bun's closing list of the tests that failed, were skipped or are to do. */
const RECAP = /^\d+ tests? (?:failed|skipped|todo|marked todo):?$/;

/**
 * The tests bun's console reporter names, and its closing counts. Each file's results follow a line
 * naming the file (on GitHub Actions, as a log group); `root` is put in front of those names, so a
 * run inside desktop/ names desktop/src/... . Bun names a passing test only when it is not talking
 * to a coding agent (CLAUDECODE, AI_AGENT or AGENT in its environment); CI has none of those.
 */
export function parseBunOutput(text: string, root = ""): BunRun {
  const prefix = root ? `${root.replace(/\/+$/, "")}/` : "";
  const tests: BunTest[] = [];
  const counts: BunRun["counts"] = {};
  let file = "";
  // After a run of several files bun lists its failed and skipped tests again at the end ("1 tests
  // failed:", "21 tests skipped:"), each once more as it already printed it. Those lines repeat
  // results; they are not more of them (CI run 48646095832: one failing test named twice, against
  // bun's count of one).
  let recap = false;
  for (const raw of text.split("\n")) {
    const line = raw
      .replace(ANSI, "")
      .replace(/^(::group::|##\[group\])/, "")
      .trim();
    const header = FILE_HEADER.exec(line);
    if (header?.[1]) {
      file = `${prefix}${header[1].replace(/^\.\//, "")}`;
      recap = false;
      continue;
    }
    if (RECAP.test(line)) {
      recap = true;
      continue;
    }
    const result = RESULT.exec(line);
    if (result && recap) continue;
    if (result) {
      tests.push({
        file,
        name: result[2] ?? "",
        status: result[1] as BunStatus,
        attempt: Number(result[3] ?? 1),
      });
      continue;
    }
    const last = tests.at(-1);
    if (
      last?.status === "fail" &&
      last.name === UNNAMED &&
      HOOK_TIMED_OUT.test(line)
    ) {
      last.hookTimedOut = true;
      continue;
    }
    const count = COUNT.exec(line);
    if (count) {
      const kind = count[2]?.startsWith("error")
        ? "error"
        : (count[2] as BunStatus);
      counts[kind] = Number(count[1]);
    }
  }
  return { tests, counts };
}

// ---------------------------------------------------------------------------------------------
// What a runner that writes JUnit said: cargo-nextest and pytest.

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

function decode(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (whole, code: string) => {
    if (code[0] === "#") {
      const n =
        code[1]?.toLowerCase() === "x"
          ? Number.parseInt(code.slice(2), 16)
          : Number(code.slice(1));
      return Number.isFinite(n) ? String.fromCodePoint(n) : whole;
    }
    return ENTITIES[code] ?? whole;
  });
}

function attributes(text: string): Record<string, string> {
  const found: Record<string, string> = {};
  for (const match of text.matchAll(/([\w:-]+)="([^"]*)"/g)) {
    found[match[1] ?? ""] = decode(match[2] ?? "");
  }
  return found;
}

/**
 * The tests a JUnit report names, as BunRun, so judge() decides them as it does bun's. Read with no
 * library: this file runs before any install (.github/actions/flaky-tests-watch runs it with no install).
 *
 * - cargo-nextest (https://nexte.st/docs/machine-readable/junit/) writes one <testcase> a test. A
 *   test that failed and then passed on its retry holds a <flakyFailure> for each failed go and no
 *   <failure>; one that failed every go holds a <failure> and a <rerunFailure> for each earlier go.
 *   Its name is the test's path (`tests::name`), as cargo prints it.
 * - pytest with pytest-rerunfailures (`--reruns 1`) writes one <testcase> a go: a test that ran
 *   again appears twice, and the last says how it ended. With `-o junit_family=xunit1` each names
 *   its file, and the test is named as pytest names it (`file.py::Class::name`).
 *
 * A <failure> or <error> fails the test. `root` stands in for the file of a test that names none.
 */
export function parseJUnit(xml: string, root = ""): BunRun {
  const byName = new Map<string, BunTest>();
  const cases =
    /<testcase\b((?:[^>"]|"[^"]*")*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g;
  for (const match of xml.matchAll(cases)) {
    const attrs = attributes(match[1] ?? "");
    const body = match[2] ?? "";
    const file = attrs.file ?? "";
    let name = attrs.name ?? "";
    if (file) {
      const module = file.replace(/\.py$/, "").replaceAll("/", ".");
      const classname = attrs.classname ?? "";
      const inClass = classname.startsWith(`${module}.`)
        ? classname.slice(module.length + 1).replaceAll(".", "::")
        : "";
      name = `${file}::${inClass ? `${inClass}::` : ""}${name}`;
    }
    const earlier = (
      body.match(/<(flakyFailure|flakyError|rerunFailure|rerunError)[\s>/]/g) ??
      []
    ).length;
    const status: BunStatus = /<(failure|error)[\s>/]/.test(body)
      ? "fail"
      : /<skipped[\s>/]/.test(body)
        ? "skip"
        : "pass";
    const seen = byName.get(name);
    byName.set(name, {
      file: file || root,
      name,
      status,
      attempt: (seen?.attempt ?? 0) + 1 + earlier,
    });
  }
  const tests = [...byName.values()];
  const counts: BunRun["counts"] = {
    pass: tests.filter((t) => t.status === "pass").length,
    fail: tests.filter((t) => t.status === "fail").length,
    skip: tests.filter((t) => t.status === "skip").length,
  };
  return { tests, counts };
}

// ---------------------------------------------------------------------------------------------
// Runners with no retry of their own: cargo test (libtest) and go test. Only the tests that failed
// run once more, by name, in the same harness: cargo test's `-- --exact <names>` runs them in the
// same test binary, with the same in-process locks as the first go; go test's `-run` likewise.

/** One go's results: each test's name and how it ended, and whether the runner said anything else failed. */
export type Go = { results: Map<string, BunStatus>; broken: boolean };

/**
 * libtest's own lines (`test <path> ... ok|FAILED|ignored`), as `cargo test` prints them, and
 * whether a test binary failed without naming a test (a crash, a build error).
 */
export function parseLibtest(text: string): Go {
  const results = new Map<string, BunStatus>();
  let failedBinaries = 0;
  for (const raw of text.split("\n")) {
    const line = raw
      .replace(ANSI, "")
      .replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z\s/, "")
      .trim();
    const result = /^test (\S+) \.\.\. (ok|FAILED|ignored)\b/.exec(line);
    if (result?.[1]) {
      results.set(
        result[1],
        result[2] === "ok" ? "pass" : result[2] === "FAILED" ? "fail" : "skip",
      );
    }
    if (/^test result: FAILED\./.test(line)) failedBinaries += 1;
  }
  const named = [...results.values()].some((s) => s === "fail");
  return { results, broken: failedBinaries > 0 && !named };
}

/**
 * `go test -json`'s events (Go's test2json format): each test's last `pass`, `fail` or `skip`, named
 * `<package> <test>`, and whether a package failed with no failing test (a build error).
 */
export function parseGoJson(text: string): Go {
  const results = new Map<string, BunStatus>();
  const failedPackages = new Set<string>();
  const packagesWithFailedTests = new Set<string>();
  for (const line of text.split("\n")) {
    if (!line.startsWith("{")) continue;
    let event: { Action?: string; Package?: string; Test?: string };
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    const status =
      event.Action === "pass"
        ? "pass"
        : event.Action === "fail"
          ? "fail"
          : event.Action === "skip"
            ? "skip"
            : undefined;
    if (!status || !event.Package) continue;
    if (event.Test) {
      results.set(`${event.Package} ${event.Test}`, status);
      if (status === "fail") packagesWithFailedTests.add(event.Package);
    } else if (status === "fail") {
      failedPackages.add(event.Package);
    }
  }
  const broken = [...failedPackages].some(
    (pkg) => !packagesWithFailedTests.has(pkg),
  );
  return { results, broken };
}

/** cargo test's command with only `names` selected: `-- --exact <names>`, after any libtest args. */
export function cargoRerun(command: string[], names: string[]): string[] {
  const split = command.indexOf("--");
  const before = split >= 0 ? command.slice(0, split) : command;
  const after = split >= 0 ? command.slice(split + 1) : [];
  return [
    ...before,
    "--",
    ...after.filter((arg) => arg !== "--exact"),
    "--exact",
    ...names,
  ];
}

/** Flags of go test that take a value as the next argument. */
const GO_VALUE_FLAGS = new Set([
  "-run",
  "-skip",
  "-count",
  "-tags",
  "-timeout",
  "-p",
  "-parallel",
  "-cpu",
  "-bench",
  "-benchtime",
  "-coverprofile",
  "-o",
  "-exec",
  "-ldflags",
  "-gcflags",
  "-covermode",
  "-coverpkg",
]);

/**
 * go test's commands that run only the failed tests once more: one a package, `-run` naming each
 * failed test's top-level test exactly (a subtest runs again with its parent), with `-json`, and
 * the first run's other flags.
 */
export function goReruns(command: string[], failed: string[]): string[][] {
  const at = command.indexOf("test");
  const head = command.slice(0, at + 1);
  const flags: string[] = [];
  const rest = command.slice(at + 1);
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i] ?? "";
    if (!arg.startsWith("-")) continue;
    const name = arg.split("=")[0] ?? arg;
    const takesValue = !arg.includes("=") && GO_VALUE_FLAGS.has(name);
    if (name === "-run" || name === "-skip" || name === "-json") {
      if (takesValue) i += 1;
      continue;
    }
    flags.push(arg);
    if (takesValue && rest[i + 1] !== undefined) {
      flags.push(rest[i + 1] ?? "");
      i += 1;
    }
  }
  const byPackage = new Map<string, Set<string>>();
  for (const name of failed) {
    const [pkg, test] = name.split(" ");
    if (!pkg || !test) continue;
    const top = test.split("/")[0] ?? test;
    const tests = byPackage.get(pkg) ?? new Set<string>();
    tests.add(top.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    byPackage.set(pkg, tests);
  }
  return [...byPackage].map(([pkg, tests]) => [
    ...head,
    "-json",
    ...flags,
    "-run",
    `^(${[...tests].join("|")})$`,
    pkg,
  ]);
}

/** The two goes, as judge() reads a run: a test that failed and then passed took two attempts. */
export function combineGoes(
  first: Go,
  second: Go | undefined,
  root = "",
): BunRun {
  const tests: BunTest[] = [];
  for (const [name, status] of first.results) {
    if (status === "fail" && second) {
      // A subtest's parent ran again whole: its own result, else the subtest's.
      const again = second.results.get(name) ?? "fail";
      tests.push({ file: root, name, status: again, attempt: 2 });
    } else {
      tests.push({ file: root, name, status, attempt: 1 });
    }
  }
  const failed = tests.filter((t) => t.status === "fail").length;
  return {
    tests,
    counts: {
      pass: tests.filter((t) => t.status === "pass").length,
      fail: failed,
      ...(first.broken || second?.broken ? { error: 1 } : {}),
    },
  };
}

/** Runs `command`, passing its output through, and returns its exit code and its stdout. */
async function runCapturingStdout(
  command: string[],
): Promise<{ exitCode: number; stdout: string }> {
  const proc = Bun.spawn(command, {
    env: process.env,
    stdin: "inherit",
    stdout: "pipe",
    stderr: "inherit",
  });
  const chunks: string[] = [];
  const decoder = new TextDecoder();
  for await (const chunk of proc.stdout) {
    process.stdout.write(chunk);
    chunks.push(decoder.decode(chunk, { stream: true }));
  }
  chunks.push(decoder.decode());
  return { exitCode: await proc.exited, stdout: chunks.join("") };
}

/**
 * Runs cargo test or go test (`kind`), then only its failed tests once more, and judges both goes
 * as one run. A go test command is run with `-json` (added here when it is missing), whose events
 * are what is read.
 */
export async function runWithRerun(
  kind: "cargo" | "go",
  command: string[],
  quarantine: Map<string, QuarantineEntry>,
  root = "",
): Promise<{ verdict: Verdict; exitCode: number }> {
  const parse = kind === "cargo" ? parseLibtest : parseGoJson;
  const firstCommand =
    kind === "go" && !command.includes("-json")
      ? [
          ...command.slice(0, command.indexOf("test") + 1),
          "-json",
          ...command.slice(command.indexOf("test") + 1),
        ]
      : command;
  const firstRun = await runCapturingStdout(firstCommand);
  const first = parse(firstRun.stdout);
  const failed = [...first.results]
    .filter(([, status]) => status === "fail")
    .map(([name]) => name);
  let second: Go | undefined;
  let exitCode = firstRun.exitCode;
  if (failed.length && !first.broken) {
    process.stdout.write(
      `\nFlaky tests: ${failed.length} test(s) failed; running them once more.\n`,
    );
    const reruns =
      kind === "cargo"
        ? [cargoRerun(command, failed)]
        : goReruns(command, failed);
    const results = new Map<string, BunStatus>();
    let broken = false;
    exitCode = 0;
    for (const rerun of reruns) {
      const again = await runCapturingStdout(rerun);
      const parsed = parse(again.stdout);
      for (const [name, status] of parsed.results) results.set(name, status);
      broken ||= parsed.broken;
      if (again.exitCode !== 0) exitCode = again.exitCode;
    }
    second = { results, broken };
    // The step's exit code is the second go's when only the failed tests ran again; a test that
    // failed again keeps it non-zero, and judge() decides whether that fails the step.
    if (
      exitCode === 0 &&
      failed.some((name) => (results.get(name) ?? "fail") === "fail")
    ) {
      exitCode = 1;
    }
  }
  const run = combineGoes(first, second, root);
  return { verdict: judge(run, exitCode, quarantine), exitCode };
}

/**
 * The environment for a child `bun test` whose output is read: without the variables that make bun
 * leave passing tests out of its output for a coding agent, or a flaky test would go unseen.
 */
export function readableBunEnv(
  env: Record<string, string | undefined> = process.env,
): Record<string, string | undefined> {
  const copy = { ...env };
  for (const name of ["CLAUDECODE", "AI_AGENT", "AGENT", "REPL_ID"]) {
    delete copy[name];
  }
  return copy;
}

// ---------------------------------------------------------------------------------------------
// The quarantine.

export type QuarantineEntry = {
  number: number;
  url: string;
  /** The test's file, as its issue's state names it: what a name every file shares is held to. */
  file?: string;
  /**
   * Runs in a row, up to the last one its issue counted, in which the test passed no attempt.
   * Missing when its issue cannot say (a state from before this was kept whose last run failed
   * every attempt): then nothing vouches that it passes, and it excuses nothing.
   */
  dry?: number;
};
export type Quarantine = {
  /** By identity(test name). */
  tests: Map<string, QuarantineEntry>;
  /** Why nothing could be read, when nothing could. */
  error?: string;
  /**
   * Why this run's read failed when the tests are the last good read's instead (a rate limit, an
   * outage): a spent API quota never drops the quarantine.
   */
  stale?: string;
  /** Tests whose issue is open but that passed no attempt in BROKEN_AFTER runs: left off. */
  broken?: string[];
};

/** A name every file can give a failure, so it is held to its file (bun's hook and file errors). */
export function sharedName(name: string): boolean {
  return (
    name === UNNAMED ||
    name.endsWith(` > ${UNNAMED}`) ||
    name === "(an error no test owns)"
  );
}

/** Whether the list's entry is this test's: by name, and by file for a name every file shares. */
export function holds(
  entry: QuarantineEntry | undefined,
  test: { name: string; file: string },
): boolean {
  if (!entry) return false;
  return !sharedName(test.name) || (!!entry.file && entry.file === test.file);
}

/**
 * Whether the list's entry excuses this test's failure, in a run where it passed no attempt: the
 * entry is the test's, and it passed an attempt within BROKEN_AFTER runs, counting this one.
 */
export function excuses(
  entry: QuarantineEntry | undefined,
  test: { name: string; file: string },
): boolean {
  if (!entry || !holds(entry, test)) return false;
  return typeof entry.dry === "number" && entry.dry + 1 < BROKEN_AFTER;
}

/**
 * The test's file and its runs without a pass, from its issue's state block. A state that keeps
 * `dry` gives it; one from before that shows a pass by a run in a row passed first time (`streak`),
 * or a last failure that passed on its retry; with neither, its last run is the one known without a
 * pass, so `dry` is 1 (the watch counts on from there, scripts/flaky-tests-watch.ts).
 */
export function recordOf(
  body: string | null | undefined,
): Pick<QuarantineEntry, "file" | "dry"> {
  const json = new RegExp(`<!-- ${STATE_MARK} (\\{.*?\\}) -->`, "s").exec(
    body ?? "",
  )?.[1];
  let state: {
    file?: string;
    dry?: number;
    streak?: number;
    last?: { outcome?: string };
  } = {};
  try {
    state = json ? JSON.parse(json) : {};
  } catch {
    state = {};
  }
  const file = typeof state.file === "string" ? { file: state.file } : {};
  if (typeof state.dry === "number") return { ...file, dry: state.dry };
  if ((state.streak ?? 0) > 0) return { ...file, dry: 0 };
  if (state.last?.outcome !== "quarantined-failed") return { ...file, dry: 0 };
  return { ...file, dry: 1 };
}

/** The next page's address from GitHub's `Link` header (docs.github.com, "Using pagination"). */
export function nextPage(link: string | null): string | undefined {
  for (const part of (link ?? "").split(",")) {
    const match = /<([^>]+)>\s*;\s*rel="next"/.exec(part);
    if (match) return match[1];
  }
  return undefined;
}

/** The most pages of 100 open flaky-test issues the list reads before it says it cannot. */
export const MOST_PAGES = 30;

/**
 * What marks an issue scripts/flaky-tests-watch.ts opened, reopened or took on from a recorded
 * fail-then-pass: the state block it keeps in the body. Only such an issue sets its test aside.
 */
export const STATE_MARK = "flaky-test-state";

/** Whether an issue's body carries the watch's state block. */
export function marked(body: string | null | undefined): boolean {
  return (body ?? "").includes(`<!-- ${STATE_MARK} `);
}

type IssueListing = {
  number: number;
  title: string;
  html_url: string;
  body?: string | null;
  pull_request?: unknown;
};

/**
 * The environment variable that names the file the list of tests set aside is read from. Unset, it
 * is the file the job's flaky-tests-quarantine step writes: flaky-tests-quarantine.json in the
 * runner's temporary folder.
 */
export const QUARANTINE_FILE = "FLAKY_TESTS_QUARANTINE";

/** Where the list is read from, or nothing outside a job that wrote one. */
export function quarantinePath(
  env: Record<string, string | undefined> = process.env,
): string | undefined {
  if (env[QUARANTINE_FILE]) return env[QUARANTINE_FILE];
  if (!env.RUNNER_TEMP) return undefined;
  const path = join(env.RUNNER_TEMP, "flaky-tests-quarantine.json");
  return existsSync(path) ? path : undefined;
}

type QuarantineFile = {
  tests: Record<string, QuarantineEntry>;
  error?: string;
  stale?: string;
  broken?: string[];
};

/**
 * The tests set aside, as the job's `flaky-tests-quarantine` step wrote them
 * (.github/actions/flaky-tests-quarantine, `bun scripts/flaky-tests.ts quarantine <file>`), from
 * quarantinePath(). A test runner never asks GitHub itself: no step that runs tests holds a token,
 * and the tests it runs, which inherit its environment, never reach the network for it. No file, or
 * one that cannot be read, sets nothing aside, and every failure counts.
 */
export function readQuarantine(
  env: Record<string, string | undefined> = process.env,
): Quarantine {
  const path = quarantinePath(env);
  if (!path) {
    return {
      tests: new Map(),
      error:
        "no list of them was written (the job has no flaky-tests-quarantine step)",
    };
  }
  try {
    const file = JSON.parse(readFileSync(path, "utf8")) as QuarantineFile;
    return {
      tests: new Map(Object.entries(file.tests ?? {})),
      ...(file.error ? { error: file.error } : {}),
      ...(file.stale ? { stale: file.stale } : {}),
      ...(file.broken?.length ? { broken: file.broken } : {}),
    };
  } catch (error) {
    return {
      tests: new Map(),
      error: `the list at ${path} could not be read: ${(error as Error).message}`,
    };
  }
}

/**
 * The open `flaky-test` issues named "Flaky test: <name>" that the watch opened, reopened or took
 * on (marked()), read from GitHub with GH_TOKEN (issues: read): every page of them, following
 * GitHub's `Link` header (docs.github.com, "Using pagination in the REST API"), a request a page.
 * Reading only the first hundred let new issues push marked ones off it, and the list shrank with
 * no word said. CI makes it once a run (ci.yml's `changes`). An issue without the mark (ci-watch.ts's,
 * or one from before the watch) sets nothing aside until a run records its test failing and then
 * passing; a marked one whose test passed no attempt in BROKEN_AFTER runs is left off (`broken`).
 * Any failure to read a page (a rate limit, an error, no answer within 10 seconds) is said, never
 * thrown, and never leaves a shorter list: nothing is set aside, and every failure counts.
 */
export async function fetchQuarantine(
  env: Record<string, string | undefined> = process.env,
): Promise<Quarantine> {
  const repository = env.GITHUB_REPOSITORY;
  const token = env.GH_TOKEN || env.GITHUB_TOKEN;
  const api = (env.GITHUB_API_URL || "https://api.github.com").replace(
    /\/+$/,
    "",
  );
  const tests = new Map<string, QuarantineEntry>();
  if (!repository || !token) {
    return {
      tests,
      error: "GITHUB_REPOSITORY or GH_TOKEN is not set",
    };
  }
  try {
    let url: string | undefined =
      `${api}/repos/${repository}/issues?labels=${LABEL}&state=open&per_page=100`;
    for (let page = 1; url; page++) {
      if (page > MOST_PAGES)
        return {
          tests: new Map(),
          error: `the open ${LABEL} issues run past ${MOST_PAGES} pages of 100, more than this reads`,
        };
      const response = await fetchWithRetry(
        url,
        {
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: "application/vnd.github+json",
          },
        },
        // A rate limit is said at once, never waited out: the job that reads this has minutes.
        { timeoutMs: 10_000, maxRateLimitWaitMs: 0 },
      );
      if (!response.ok) {
        // Never the pages read so far alone: a shorter list would count tests set aside.
        return {
          tests: new Map(),
          error: `GitHub answered HTTP ${response.status}${(await rateLimited(response)) ? " (rate limit)" : ""} for page ${page} of the open ${LABEL} issues`,
        };
      }
      url = nextPage(response.headers.get("link"));
      const issues = (await response.json()) as IssueListing[];
      for (const issue of issues) {
        if (
          issue.pull_request ||
          !issue.title.startsWith(TITLE_PREFIX) ||
          !marked(issue.body)
        ) {
          continue;
        }
        const name = issue.title.slice(TITLE_PREFIX.length);
        const seen = tests.get(name);
        // Two issues of one title: the oldest is the one every run writes to.
        if (!seen || issue.number < seen.number) {
          tests.set(name, {
            number: issue.number,
            url: issue.html_url,
            ...recordOf(issue.body),
          });
        }
      }
    }
  } catch (error) {
    return { tests: new Map(), error: (error as Error).message };
  }
  // A test that passed no attempt in BROKEN_AFTER runs is broken, not flaky: left off the list.
  const broken: string[] = [];
  for (const [name, entry] of tests)
    if ((entry.dry ?? 0) >= BROKEN_AFTER) {
      tests.delete(name);
      broken.push(name);
    }
  return { tests, ...(broken.length ? { broken } : {}) };
}

// ---------------------------------------------------------------------------------------------
// The verdict.

export type Outcome =
  | "flaky"
  | "quarantined-failed"
  | "quarantined-passed"
  | "teardown";
export type Observation = { outcome: Outcome; name: string; file: string };
export type Verdict = {
  /** Whether the step fails. */
  blocking: boolean;
  /** The tests to name in the step's notes. */
  observations: Observation[];
  /** The failures that count, by name. */
  failures: string[];
  /** Why a failed run still fails although every test it names is set aside. */
  reason?: string;
};

/**
 * Whether a finished `bun test` fails its step, and what it says about flaky and set-aside tests.
 *
 * It passes when bun did, and when bun failed only because tests set aside failed: every failure
 * bun counted is a test it named, each of those is set aside, and bun counted no error outside a
 * test. Anything bun could not tie to a test (a file that failed to load, an error between tests, a
 * run that never reached its counts) still fails, as Trunk's quarantine does for a failure that is
 * not a test's.
 *
 * But for one: a file's teardown that ran out of time after every test in it passed (bun's
 * "(unnamed)" failure, "a beforeEach/afterEach hook timed out", in a file with passing tests and no
 * failing one). Nothing it tested failed; closing a browser on a loaded runner took longer than the
 * hook's time (CI run 48636293759, move-to-cloud-settings.test.tsx in WebKit). It is named as a
 * flaky teardown, which the watcher tracks as it does a flaky test, and does not fail the step. A
 * hook that ran out of time before its file's tests ran (a beforeAll) leaves no passing test there,
 * and still fails.
 */
export function judge(
  run: BunRun,
  exitCode: number,
  quarantine: Map<string, QuarantineEntry>,
): Verdict {
  const observations: Observation[] = [];
  const failed: BunTest[] = [];
  const named = (file: string, status: BunStatus) =>
    run.tests.some(
      (test) =>
        test.file === file && test.name !== UNNAMED && test.status === status,
    );
  let excused = 0;
  for (const test of run.tests) {
    if (
      test.status === "fail" &&
      test.name === UNNAMED &&
      test.hookTimedOut &&
      test.file &&
      named(test.file, "pass") &&
      !named(test.file, "fail")
    ) {
      excused += 1;
      observations.push({
        outcome: "teardown",
        name: identity(`teardown of ${test.file}`),
        file: test.file,
      });
      continue;
    }
    const id = identity(test.name);
    const setAside = holds(quarantine.get(id), test);
    if (test.status === "pass" && test.attempt > 1) {
      observations.push({ outcome: "flaky", name: id, file: test.file });
    } else if (test.status === "pass" && setAside) {
      observations.push({
        outcome: "quarantined-passed",
        name: id,
        file: test.file,
      });
    } else if (test.status === "fail") {
      failed.push(test);
      if (setAside) {
        observations.push({
          outcome: "quarantined-failed",
          name: id,
          file: test.file,
        });
      }
    }
  }
  const entryOf = (test: BunTest) => quarantine.get(identity(test.name));
  const counting = failed.filter((test) => !excuses(entryOf(test), test));
  // Set aside, but with no pass in BROKEN_AFTER runs counting this one, or none on record: broken.
  const broken = counting.filter((test) => holds(entryOf(test), test));
  const failures = counting.map((test) => test.name);
  if (exitCode === 0) {
    return { blocking: false, observations, failures };
  }
  let reason: string | undefined;
  if (run.counts.fail === undefined) {
    reason = "bun did not reach its closing counts";
  } else if ((run.counts.error ?? 0) > 0) {
    reason = `bun counted ${run.counts.error} error(s) outside a test`;
  } else if (run.counts.fail !== failed.length + excused) {
    reason = `bun counted ${run.counts.fail} failure(s) and named ${failed.length + excused}`;
  } else if (failed.length === 0 && excused === 0) {
    reason = `bun exited with ${exitCode} and named no failing test`;
  } else if (broken.length > 0) {
    reason = `${broken.length} test(s) set aside passed no attempt in ${BROKEN_AFTER} runs in a row, or have no pass on record: broken, not flaky, so they count (${broken.map((test) => test.name).join("; ")})${counting.length > broken.length ? `, and ${counting.length - broken.length} more failing test(s) are not set aside` : ""}`;
  } else if (counting.length > 0) {
    reason = `${counting.length} failing test(s) are not set aside`;
  }
  return { blocking: reason !== undefined, observations, failures, reason };
}

// ---------------------------------------------------------------------------------------------
// The notes.

const SAID: Record<Outcome, string> = {
  flaky: "Failed, then passed on its retry",
  "quarantined-failed": "Set aside, failed (not counted)",
  "quarantined-passed": "Set aside, passed",
  teardown: "Its teardown ran out of time after every test passed",
};

/** One line of the notice: what happened, the test, and its file. */
export function noteLine(observation: Observation): string {
  return `${SAID[observation.outcome]}: ${observation.name} (in ${observation.file || "an unnamed file"})`;
}

/** The observations in a "Flaky tests" notice's message, as noteLine wrote them. */
export function parseNote(message: string): Observation[] {
  const outcomes = Object.entries(SAID) as [Outcome, string][];
  const found: Observation[] = [];
  for (const line of message.split("\n")) {
    const match = /^(.+?): (.+) \(in ([^()]+)\)$/.exec(line.trim());
    const outcome = outcomes.find(([, said]) => said === match?.[1])?.[0];
    if (match && outcome) {
      found.push({
        outcome,
        name: match[2] ?? "",
        file: match[3] === "an unnamed file" ? "" : (match[3] ?? ""),
      });
    }
  }
  return found;
}

/** Workflow-command escaping for a message (https://github.com/actions/toolkit, command.ts). */
function escapeData(text: string): string {
  return text
    .replaceAll("%", "%25")
    .replaceAll("\r", "%0D")
    .replaceAll("\n", "%0A");
}

/**
 * The `::notice` commands that leave the notes on the run: one notice, or a few when there are many
 * lines, each well under GitHub's size for an annotation's message.
 */
export function notices(observations: Observation[]): string[] {
  const lines = observations.map(noteLine);
  const chunks: string[][] = [];
  let size = 0;
  for (const line of lines) {
    const last = chunks.at(-1);
    if (!last || size + line.length > 30_000) {
      chunks.push([line]);
      size = line.length;
    } else {
      last.push(line);
      size += line.length + 1;
    }
  }
  return chunks.map(
    (chunk) => `::notice title=${NOTE_TITLE}::${escapeData(chunk.join("\n"))}`,
  );
}

/** What the step says in the run's summary: what happened here, and every test set aside. */
export function summary(
  verdict: Verdict,
  quarantine: Quarantine,
  repository = process.env.GITHUB_REPOSITORY ?? "",
): string {
  const lines = ["### Flaky tests", ""];
  if (verdict.observations.length) {
    for (const observation of verdict.observations) {
      const entry = quarantine.tests.get(observation.name);
      lines.push(
        `- ${SAID[observation.outcome]}: ${observation.name} (\`${observation.file}\`)${entry ? ` [#${entry.number}](${entry.url})` : ""}`,
      );
    }
  } else {
    lines.push("- No test failed and then passed here.");
  }
  if (verdict.blocking && verdict.reason) {
    lines.push(`- Fails: ${verdict.reason}.`);
  }
  lines.push("");
  if (quarantine.error) {
    lines.push(
      `Could not read the tests set aside (${quarantine.error}), so every failure counts here.`,
    );
  } else {
    const list = repository
      ? `[open \`${LABEL}\` issues](https://github.com/${repository}/issues?q=is%3Aissue+is%3Aopen+label%3A${LABEL})`
      : `open \`${LABEL}\` issues`;
    lines.push(
      `<details><summary>${quarantine.tests.size} tests set aside (${list}): they run, and their failures do not fail CI</summary>`,
      "",
      ...[...quarantine.tests.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([name, entry]) => `- [#${entry.number}](${entry.url}) ${name}`),
      "",
      "</details>",
    );
  }
  return `${lines.join("\n")}\n`;
}

/** What a step prints, in its log, as notices, and in the run's summary. */
export function report(verdict: Verdict, quarantine: Quarantine): string {
  const out: string[] = [];
  if (quarantine.error) {
    out.push(
      `Flaky tests: could not read the tests set aside (${quarantine.error}); every failure counts.`,
    );
  } else {
    out.push(
      `Flaky tests: ${quarantine.tests.size} set aside (open ${LABEL} issues${quarantine.stale ? `, as the last good read had them: this run's read failed, ${quarantine.stale}` : ""}).`,
    );
    if (quarantine.broken?.length)
      out.push(
        `Flaky tests: ${quarantine.broken.length} more have open issues but passed no attempt in ${BROKEN_AFTER} runs: broken, not flaky, so not set aside (${quarantine.broken.join("; ")}).`,
      );
  }
  for (const observation of verdict.observations) {
    out.push(`Flaky tests: ${noteLine(observation)}`);
  }
  if (verdict.blocking && verdict.reason) {
    out.push(`Flaky tests: the run fails: ${verdict.reason}.`);
  } else if (
    verdict.observations.some((o) => o.outcome === "quarantined-failed")
  ) {
    out.push(
      "Flaky tests: every test that failed is set aside, so the run passes.",
    );
  }
  out.push(...notices(verdict.observations));
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      summary(verdict, quarantine),
    );
  }
  return `${out.join("\n")}\n`;
}

// ---------------------------------------------------------------------------------------------

/** Runs `command`, passing its output through, and returns its exit code and what it wrote to stderr. */
async function runPassingThrough(
  command: string[],
): Promise<{ exitCode: number; stderr: string }> {
  const proc = Bun.spawn(command, {
    env: readableBunEnv(),
    stdin: "inherit",
    stdout: "inherit",
    stderr: "pipe",
  });
  const chunks: string[] = [];
  const decoder = new TextDecoder();
  for await (const chunk of proc.stderr) {
    process.stderr.write(chunk);
    chunks.push(decoder.decode(chunk, { stream: true }));
  }
  chunks.push(decoder.decode());
  return { exitCode: await proc.exited, stderr: chunks.join("") };
}

/** The last good read kept at `last`, or nothing when there is none to use. */
function lastGood(last: string | undefined): Quarantine | undefined {
  if (!last || !existsSync(last)) return undefined;
  try {
    const file = JSON.parse(readFileSync(last, "utf8")) as QuarantineFile;
    if (file.error || !file.tests) return undefined;
    return { tests: new Map(Object.entries(file.tests)) };
  } catch {
    return undefined;
  }
}

/**
 * Writes the list fetchQuarantine() read to `path`, as readQuarantine() reads it. With `last` (a
 * file the workflow keeps between runs: .github/actions/flaky-tests-list keeps it in the Actions
 * cache, which spends none of the token's API requests), a good read is kept there too, and a read
 * that fails (a rate limit, an outage) sets aside what the last good read did, never nothing: a
 * spent quota must not make every known flaky test fail the run.
 */
export async function writeQuarantine(
  path: string,
  env: Record<string, string | undefined> = process.env,
  last?: string,
): Promise<Quarantine> {
  let quarantine = await fetchQuarantine(env);
  const kept = quarantine.error ? lastGood(last) : undefined;
  if (kept) quarantine = { ...kept, stale: quarantine.error };
  const file: QuarantineFile = {
    tests: Object.fromEntries(quarantine.tests),
    ...(quarantine.error ? { error: quarantine.error } : {}),
    ...(quarantine.stale ? { stale: quarantine.stale } : {}),
    ...(quarantine.broken?.length ? { broken: quarantine.broken } : {}),
  };
  // One line: CI hands it on as a job output.
  writeFileSync(path, `${JSON.stringify(file)}\n`);
  if (last && !quarantine.error && !quarantine.stale)
    writeFileSync(last, `${JSON.stringify(file)}\n`);
  return quarantine;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args[0] === "quarantine" && args[1]) {
    // Never fails its step: a list that cannot be read sets aside the last good read's (--last), or
    // nothing, with a warning.
    const at = args.indexOf("--last");
    const last = at > 0 ? args[at + 1] : undefined;
    try {
      const quarantine = await writeQuarantine(args[1], process.env, last);
      console.log(
        quarantine.error
          ? `::warning title=Tests set aside::Could not read the tests set aside (${quarantine.error}); nothing is set aside in this run, and every failure counts.`
          : quarantine.stale
            ? `::warning title=Tests set aside::Could not read the tests set aside (${quarantine.stale}); the last good read's ${quarantine.tests.size} are set aside instead.`
            : `Flaky tests: ${quarantine.tests.size} set aside (open ${LABEL} issues the watch marked).`,
      );
    } catch (error) {
      writeFileSync(
        args[1],
        `${JSON.stringify({ tests: {}, error: (error as Error).message })}\n`,
      );
      console.log(
        `::warning title=Tests set aside::Could not read the tests set aside (${(error as Error).message}); nothing is set aside in this run.`,
      );
    }
    process.exit(0);
  }
  const split = args.indexOf("--");
  const own = split >= 0 ? args.slice(0, split) : args;
  const command = split >= 0 ? args.slice(split + 1) : [];
  if (own[0] !== "run" || command.length === 0) {
    console.error(
      "Usage: bun scripts/flaky-tests.ts quarantine <file>\n       bun scripts/flaky-tests.ts run [--root <dir>] [--junit <report> | --rerun cargo|go] -- <command...>",
    );
    process.exit(2);
  }
  const rootAt = own.indexOf("--root");
  const root = rootAt >= 0 ? (own[rootAt + 1] ?? "") : "";
  const junitAt = own.indexOf("--junit");
  const junit = junitAt >= 0 ? own[junitAt + 1] : undefined;
  const rerunAt = own.indexOf("--rerun");
  const rerunKind = rerunAt >= 0 ? own[rerunAt + 1] : undefined;
  const quarantine = readQuarantine();
  let verdict: Verdict;
  let exitCode: number;
  if (rerunKind === "cargo" || rerunKind === "go") {
    ({ verdict, exitCode } = await runWithRerun(
      rerunKind,
      command,
      quarantine.tests,
      root,
    ));
  } else if (rerunKind !== undefined) {
    console.error(`--rerun takes cargo or go, not ${rerunKind}`);
    process.exit(2);
  } else if (junit) {
    // A runner that writes JUnit (pytest --reruns 1): its output passes straight through, and
    // the report it leaves is what is judged. One left from an earlier run is removed first.
    rmSync(junit, { force: true });
    const proc = Bun.spawn(command, {
      env: process.env,
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
    });
    exitCode = await proc.exited;
    if (existsSync(junit)) {
      verdict = judge(
        parseJUnit(readFileSync(junit, "utf8"), root),
        exitCode,
        quarantine.tests,
      );
    } else {
      verdict = {
        blocking: exitCode !== 0,
        observations: [],
        failures: [],
        ...(exitCode !== 0
          ? {
              reason: `it exited with ${exitCode} and wrote no JUnit report at ${junit}`,
            }
          : {}),
      };
    }
  } else {
    const run = await runPassingThrough(command);
    exitCode = run.exitCode;
    verdict = judge(
      parseBunOutput(run.stderr, root),
      exitCode,
      quarantine.tests,
    );
  }
  process.stdout.write(report(verdict, quarantine));
  await exitWritten(exitCode !== 0 && !verdict.blocking ? 0 : exitCode);
}
