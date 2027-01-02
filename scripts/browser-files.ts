/**
 * Which real-browser job runs each real-browser test file, found from the tree rather than written
 * out in ci.yml. A new browser test is picked up by the job its own markers choose, so adding one
 * changes no workflow: before, every new file meant a line in one of ci.yml's `files=(...)` lists,
 * and a change to ci.yml runs everything (.github/ci-run-everything.json), so a pull request that
 * only added a test ran every job whole. Test runners find their tests the same way: Playwright
 * runs every file under `testDir` that matches `testMatch` (https://playwright.dev/docs/test-configuration),
 * and `bun test` every `*.test.*` file under the root (https://bun.com/docs/test).
 *
 * The jobs, by id in ci.yml:
 *
 * - `app-browser-desktop`: the desktop's browser tests, run from desktop/ (so printed from there).
 * - `app-browser-webkit`: the cross-browser matrix, once per engine. An app test that chooses its
 *   engines (reads OPENBOT_APP_ENGINES, or launches through app/tests/browser-engines.ts) runs here,
 *   so a new one runs in WebKit as well as Chromium by default.
 * - `app-browser-soak`: a file long by design (scripts/browser-timings.ts, LONG_BY_DESIGN), on a
 *   runner of its own in Chromium, so it never sets a shard's length.
 * - `app-browser`: every other browser test, in Chromium.
 *
 * Usage, from the root of a checkout: `bun scripts/browser-files.ts <job id>` prints the job's
 * files one a line, sorted, and fails when there are none. ci.yml reads it with
 * `mapfile -t files < <(bun scripts/browser-files.ts <job id>)`, and scripts/ci-changes.ts trusts
 * exactly that line to prove what a running job covers, with browserJobOf below.
 *
 * `bun scripts/browser-files.ts every-app-list` prints every list's files but the desktop's, which
 * the nightly Date bomb runs in one engine: a list added to BROWSER_JOBS is in it from that day.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Offence } from "../tests/support/offences";
import { LONG_BY_DESIGN } from "./browser-timings";
import { isBrowserTest, isBunTest } from "./ci-changes";

export const BROWSER_JOBS = [
  "app-browser",
  "app-browser-webkit",
  "app-browser-soak",
  "app-browser-desktop",
] as const;
export type BrowserJob = (typeof BROWSER_JOBS)[number];

/** Every list but the desktop's, as one (the Date bomb's: .github/workflows/date-bomb.yml). */
export const EVERY_APP_LIST = "every-app-list";

/** The one line a job reads its files with, which scripts/ci-changes.ts recognises and nothing looser. */
export const discoveryLine = (job: BrowserJob | typeof EVERY_APP_LIST) =>
  `mapfile -t files < <(bun scripts/browser-files.ts ${job})`;

/**
 * App tests that can choose their engines but run in Chromium only, in `app-browser`, as they did
 * when the lists were written by hand: none has run in WebKit in CI, so moving one is a change of
 * its own (run it in WebKit, fix what fails, then take it off here). Never add to this: a new file
 * that chooses its engines runs in both.
 */
export const CHROMIUM_ONLY: ReadonlySet<string> = new Set([
  "app/tests/admin-people-remove-layout.test.tsx",
  "app/tests/admin-providers-connection.test.tsx",
  "app/tests/ai-connection-dialog.test.tsx",
  "app/tests/audit-approval-trace-layout.test.tsx",
  "app/tests/audit-bot-work-layout.test.tsx",
  "app/tests/audit-change-outcome-layout.test.tsx",
  "app/tests/audit-computer-limit-layout.test.tsx",
  "app/tests/boundaries-screens-layout.test.tsx",
  "app/tests/checkbox-contrast.test.tsx",
  "app/tests/compact-avatar-layout.test.tsx",
  "app/tests/composer-bot-switcher-layout.test.tsx",
  // Its sign-in code's copy is the one test of it WebKit runs (`-t`, in app-browser-webkit).
  "app/tests/connect-your-ai.test.tsx",
  "app/tests/consent-handoff.test.tsx",
  "app/tests/conversation-refusal-layout.test.tsx",
  "app/tests/generated-image-browser.test.tsx",
  "app/tests/maths-rendering.test.tsx",
  "app/tests/model-picker-phone-layout.test.tsx",
  "app/tests/needs-you-board-layout.test.tsx",
  "app/tests/playground-component-in-chat.test.tsx",
  "app/tests/status-fill-paint.test.tsx",
  "app/tests/task-report-chip.test.tsx",
  "app/tests/team-grants-screens-layout.test.tsx",
  "app/tests/team-models-screens-layout.test.tsx",
  "app/tests/teams-screens-layout.test.tsx",
  "app/tests/tool-line-reduced-motion.test.tsx",
]);

/**
 * Browser tests no job runs, each with why. A file here that a change touches still runs in
 * `tests (changed files)` (scripts/ci-changes.ts keeps it owed). Only shrinks.
 */
export const IN_NO_JOB: Readonly<Record<string, string>> = {};

/** An app test that opens only the engines its run selects (app/tests/browser-engines.ts). */
const choosesEngines = (source: string | undefined) =>
  /OPENBOT_APP_ENGINES|launchBrowserEngines|ownBrowsersAsked/.test(
    source ?? "",
  );

/** The job that runs `file` (a path from the repository root), or undefined when none does. */
export function browserJobOf(
  file: string,
  read: (path: string) => string | undefined,
): BrowserJob | undefined {
  if (!isBunTest(file) || !isBrowserTest(file, { read }) || file in IN_NO_JOB)
    return undefined;
  if (file.startsWith("desktop/")) return "app-browser-desktop";
  if (file in LONG_BY_DESIGN) return "app-browser-soak";
  if (
    file.startsWith("app/tests/") &&
    !CHROMIUM_ONLY.has(file) &&
    choosesEngines(read(file))
  )
    return "app-browser-webkit";
  return "app-browser";
}

/** `job`'s files among `tracked`, sorted, as the job names them (the desktop's from desktop/). */
export function browserFiles(
  job: BrowserJob,
  tracked: readonly string[],
  read: (path: string) => string | undefined,
): string[] {
  return tracked
    .filter((file) => browserJobOf(file, read) === job)
    .map((file) =>
      job === "app-browser-desktop" ? file.slice("desktop/".length) : file,
    )
    .sort();
}

/** `job`'s files in the checkout at `root`, from the test files git tracks there. */
export function browserFilesAt(job: BrowserJob, root = "."): string[] {
  // ci-reads: **/*.test.ts **/*.test.tsx
  const tracked = execFileSync(
    "git",
    ["ls-files", "-z", "--", "*.test.ts", "*.test.tsx"],
    { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  )
    .split("\0")
    .filter(Boolean);
  return browserFiles(job, tracked, (path) => {
    try {
      return readFileSync(join(root, path), "utf8");
    } catch {
      return undefined;
    }
  });
}

/*
 * The rules scripts/browser-files.test.ts holds every job's files to, each as a list of every file
 * that breaks it (tests/support/offences.ts), so one run names all of them, not only the first.
 */

/** The line an import from `from` starts on, or undefined when there is none. */
function importLine(source: string, from: RegExp): number | undefined {
  for (const match of source.matchAll(
    /^import\s*\{[^}]*\}\s*from\s*"([^"]+)";/gm,
  ))
    if (from.test(match[1] ?? ""))
      return source.slice(0, match.index).split("\n").length;
  return undefined;
}

/** The names a file imports from a module whose path matches `from`. */
function importedNames(source: string, from: RegExp): string[] {
  return [...source.matchAll(/^import\s*\{([^}]*)\}\s*from\s*"([^"]+)";/gm)]
    .filter(([, , path]) => from.test(path ?? ""))
    .flatMap(([, list]) => (list ?? "").split(","))
    .map((name) => name.trim().split(/\s+as\s+/)[0] ?? "")
    .filter(Boolean);
}

/**
 * The cross-browser list runs once per engine, so each of its files opens only the engine its run
 * selects, and takes `test` from renderer-crash.ts, which runs a test again when WebKit crashes its
 * own renderer under CI's load.
 */
export function crossBrowserOffences(
  files: readonly string[],
  read: (path: string) => string | undefined,
): Offence[] {
  return files.flatMap((file) => {
    const source = read(file) ?? "";
    const found: Offence[] = [];
    if (!choosesEngines(source))
      found.push({
        file,
        rule: "runs in both engines' lists but opens every engine: open only the ones its run selects (OPENBOT_APP_ENGINES, launchBrowserEngines)",
      });
    if (
      file !== "app/tests/renderer-crash.test.ts" &&
      !/^import\s*\{[^}]*\btest\b[^}]*\}\s*from\s*"\.\/renderer-crash";/m.test(
        source,
      )
    )
      found.push({
        file,
        rule: 'runs in WebKit but does not take `test` from "./renderer-crash", which runs a test again when WebKit crashes its renderer',
      });
    return found;
  });
}

/** The browser test harness: renderer-crash.ts in app/tests, tests/support/browser-test.ts elsewhere. */
const HARNESS = /(^|\/)(renderer-crash|tests\/support\/browser-test)$/;

/**
 * Every job's file runs its tests on the harness's clock: `test` from the harness, and neither
 * `test`, `it` nor `setDefaultTimeout` from bun:test, whose clock the harness cannot read.
 */
export function harnessClockOffences(
  files: readonly string[],
  read: (path: string) => string | undefined,
): Offence[] {
  return files.flatMap((file) => {
    const source = read(file) ?? "";
    const found: Offence[] = [];
    const fromBun = importedNames(source, /^bun:test$/).filter((name) =>
      ["test", "it", "setDefaultTimeout"].includes(name),
    );
    if (fromBun.length)
      found.push({
        file,
        line: importLine(source, /^bun:test$/),
        rule: `takes ${fromBun.join(", ")} from bun:test: take them from the browser test harness ("./renderer-crash" in app/tests, tests/support/browser-test.ts elsewhere), which keeps each test's time`,
      });
    if (!importedNames(source, HARNESS).includes("test"))
      found.push({
        file,
        rule: 'does not take `test` from the browser test harness ("./renderer-crash" in app/tests, tests/support/browser-test.ts elsewhere)',
      });
    return found;
  });
}

/**
 * CHROMIUM_ONLY holds only files that are here, run in `app-browser` and could choose their engines;
 * IN_NO_JOB only files no job runs.
 */
export function listedJobOffences(
  read: (path: string) => string | undefined,
  chromiumOnly: Iterable<string> = CHROMIUM_ONLY,
  inNoJob: Iterable<string> = Object.keys(IN_NO_JOB),
): Offence[] {
  const found: Offence[] = [];
  for (const file of chromiumOnly) {
    const job = browserJobOf(file, read);
    if (job !== "app-browser")
      found.push({
        file,
        rule: `is listed in CHROMIUM_ONLY but runs in ${job ?? "no job"}: take it off the list`,
      });
    if (!choosesEngines(read(file)))
      found.push({
        file,
        rule: "is listed in CHROMIUM_ONLY but cannot choose its engines: take it off the list",
      });
  }
  for (const file of inNoJob) {
    const job = browserJobOf(file, read);
    if (job !== undefined)
      found.push({
        file,
        rule: `is listed in IN_NO_JOB but runs in ${job}: take it off the list`,
      });
  }
  return found;
}

/** The files of every list run from the root: all of BROWSER_JOBS but the desktop's. */
export function everyAppFileAt(root = "."): string[] {
  return BROWSER_JOBS.filter((job) => job !== "app-browser-desktop")
    .flatMap((job) => browserFilesAt(job, root))
    .sort();
}

if (import.meta.main) {
  const job = process.argv[2] as BrowserJob | typeof EVERY_APP_LIST;
  if (job !== EVERY_APP_LIST && !BROWSER_JOBS.includes(job)) {
    console.error(
      `Usage: bun scripts/browser-files.ts ${[...BROWSER_JOBS, EVERY_APP_LIST].join("|")}`,
    );
    process.exit(2);
  }
  const files = job === EVERY_APP_LIST ? everyAppFileAt() : browserFilesAt(job);
  if (files.length === 0) {
    console.error(`No browser test files for ${job}.`);
    process.exit(1);
  }
  console.log(files.join("\n"));
}
