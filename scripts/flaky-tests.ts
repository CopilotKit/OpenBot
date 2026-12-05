#!/usr/bin/env bun
/**
 * Flaky tests, set aside automatically, so a test that flakes never fails a pull request or ejects
 * one from the merge queue.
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
 *   bun scripts/flaky-tests.ts run [--root <dir>] -- <command...>
 *
 * runs a `bun test` command (directly, or inside `docker run`) under these rules, with the list from
 * that file (scripts/test-ci.ts and scripts/ci-run-tests.ts apply them the same way). `--root` is
 * the folder bun ran in, from the repository's root, when it was not the root itself.
 */
import {
  appendFileSync,
  existsSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

export const LABEL = "flaky-test";
export const TITLE_PREFIX = "Flaky test: ";
/** The title of the notice each wrapped step leaves (scripts/flaky-tests-watch.ts reads it). */
export const NOTE_TITLE = "Flaky tests";
/** The runs in a row a test set aside has to pass, first time, to be released. */
export const RELEASE_AFTER = 60;
/** Days from setting a test aside to the date its owner is asked to look at it again. */
export const REVIEW_DAYS = 14;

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
  for (const raw of text.split("\n")) {
    const line = raw
      .replace(ANSI, "")
      .replace(/^(::group::|##\[group\])/, "")
      .trim();
    const header = FILE_HEADER.exec(line);
    if (header?.[1]) {
      file = `${prefix}${header[1].replace(/^\.\//, "")}`;
      continue;
    }
    const result = RESULT.exec(line);
    if (result) {
      tests.push({
        file,
        name: result[2] ?? "",
        status: result[1] as BunStatus,
        attempt: Number(result[3] ?? 1),
      });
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

export type QuarantineEntry = { number: number; url: string };
export type Quarantine = {
  /** By identity(test name). */
  tests: Map<string, QuarantineEntry>;
  /** Why nothing could be read, when nothing could. */
  error?: string;
};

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
 * on (marked()), read from GitHub with GH_TOKEN (issues: read) in ONE request: the first hundred,
 * newest first. CI makes it once a run (ci.yml's `changes`), so a run costs one request however
 * many jobs it has. An issue without the mark (ci-watch.ts's, or one from before the watch) sets
 * nothing aside until a run records its test failing and then passing. Any failure to read them (a
 * rate limit, an error, no answer within 10 seconds) is said, never thrown: nothing is set aside,
 * and every failure counts.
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
    {
      const response = await fetch(
        `${api}/repos/${repository}/issues?labels=${LABEL}&state=open&per_page=100`,
        {
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: "application/vnd.github+json",
          },
          signal: AbortSignal.timeout(10_000),
        },
      );
      if (!response.ok) {
        return {
          tests: new Map(),
          error: `GitHub answered HTTP ${response.status}${response.headers.get("x-ratelimit-remaining") === "0" ? " (rate limit)" : ""}`,
        };
      }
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
          tests.set(name, { number: issue.number, url: issue.html_url });
        }
      }
    }
  } catch (error) {
    return { tests: new Map(), error: (error as Error).message };
  }
  return { tests };
}

// ---------------------------------------------------------------------------------------------
// The verdict.

export type Outcome = "flaky" | "quarantined-failed" | "quarantined-passed";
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
 */
export function judge(
  run: BunRun,
  exitCode: number,
  quarantine: Map<string, unknown>,
): Verdict {
  const observations: Observation[] = [];
  const failed: BunTest[] = [];
  for (const test of run.tests) {
    const id = identity(test.name);
    const setAside = quarantine.has(id);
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
  const counting = failed.filter(
    (test) => !quarantine.has(identity(test.name)),
  );
  const failures = counting.map((test) => test.name);
  if (exitCode === 0) {
    return { blocking: false, observations, failures };
  }
  let reason: string | undefined;
  if (run.counts.fail === undefined) {
    reason = "bun did not reach its closing counts";
  } else if ((run.counts.error ?? 0) > 0) {
    reason = `bun counted ${run.counts.error} error(s) outside a test`;
  } else if (run.counts.fail !== failed.length) {
    reason = `bun counted ${run.counts.fail} failure(s) and named ${failed.length}`;
  } else if (failed.length === 0) {
    reason = `bun exited with ${exitCode} and named no failing test`;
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
      `Flaky tests: ${quarantine.tests.size} set aside (open ${LABEL} issues).`,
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

/** Writes the list fetchQuarantine() read to `path`, as readQuarantine() reads it. */
export async function writeQuarantine(
  path: string,
  env: Record<string, string | undefined> = process.env,
): Promise<Quarantine> {
  const quarantine = await fetchQuarantine(env);
  const file: QuarantineFile = {
    tests: Object.fromEntries(quarantine.tests),
    ...(quarantine.error ? { error: quarantine.error } : {}),
  };
  // One line: CI hands it on as a job output.
  writeFileSync(path, `${JSON.stringify(file)}\n`);
  return quarantine;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args[0] === "quarantine" && args[1]) {
    // Never fails its step: a list that cannot be read sets nothing aside, with a warning.
    try {
      const quarantine = await writeQuarantine(args[1]);
      console.log(
        quarantine.error
          ? `::warning title=Tests set aside::Could not read the tests set aside (${quarantine.error}); nothing is set aside in this run, and every failure counts.`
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
      "Usage: bun scripts/flaky-tests.ts quarantine <file>\n       bun scripts/flaky-tests.ts run [--root <dir>] -- <command...>",
    );
    process.exit(2);
  }
  const rootAt = own.indexOf("--root");
  const root = rootAt >= 0 ? (own[rootAt + 1] ?? "") : "";
  const quarantine = readQuarantine();
  const { exitCode, stderr } = await runPassingThrough(command);
  const verdict = judge(
    parseBunOutput(stderr, root),
    exitCode,
    quarantine.tests,
  );
  process.stdout.write(report(verdict, quarantine));
  process.exit(exitCode !== 0 && !verdict.blocking ? 0 : exitCode);
}
