/**
 * The cross-browser list's recorded durations, one record per engine
 * (scripts/browser-timings/<engine>.json), which ci.yml's `app-browser-webkit` shards are cut by
 * (`bun test --shard --timings`), so they take about as long as each other.
 *
 * Every shard writes what its own files took over its engine's record (`--update-timings`) and
 * uploads it as `browser-timings-<engine>-<shard>`. To refresh the records from a run:
 *
 *   bun scripts/browser-timings.ts <run id> [its shards per engine, if not WEBKIT_SHARDS]
 *
 * A file a record does not name counts as the record's median, so a new file needs no entry first.
 * But a record that misses many files cuts the shards by guesses: on 10 December it named 143 of
 * the list's 242 files, and Chromium's shards ran 9 to 10 minutes against the 8 a job is held to.
 * scripts/browser-timings.test.ts fails once a record misses more than a tenth of the list, and
 * when a shard's share of the record would run past the budget.
 */
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WEBKIT_SHARDS } from "./ci-changes";
import { GH } from "./gh";
import { mergeTimings } from "./test-floor";

/** The engines the cross-browser list runs in, as OPENBOT_APP_ENGINES names them. */
export const ENGINES = ["chromium", "webkit"] as const;
export type Engine = (typeof ENGINES)[number];

/** Where an engine's record is, from the repository root. */
export function browserTimingsFile(engine: Engine): string {
  return `scripts/browser-timings/${engine}.json`;
}

/**
 * The longest a cross-browser shard may take, start to end, queue excluded: its budget in
 * .github/ci-budgets.json.
 */
export const JOB_BUDGET_MINUTES = 4;

/**
 * What a shard spends outside its test step on the 16-core runners: set-up, checkout, installs,
 * pulling Playwright's image, the artifact upload and clean-up. Measured on CI's merge group runs
 * 48556891906, 48569718562 and 48589392177 (10 December): a shard's job ran 0.2 to 0.5 minutes
 * longer than its test step. The top of that and a little more, so a prediction errs long.
 */
export const SHARD_OVERHEAD_MINUTES = 0.6;

/**
 * How many of a shard's recorded file-minutes pass per minute of its test step. Eight workers run
 * at once, a file's recorded time is its own wall time with seven others beside it, and the
 * workers' chunks never end together: on the same three runs an engine's shards' test steps added
 * up to its record's total divided by 6.1 to 7.6. The lower end, so a prediction errs long.
 */
export const RECORDED_MINUTES_PER_MINUTE = 6;

/**
 * The longest one file may take, start to end, in either engine's record. A shard can end no sooner
 * than its longest file, however its others are dealt: on 11 December (main run 48844789141) every
 * shard's tests were done in under three minutes but for one or two files of three to four that ran
 * on alone over idle cores, and those set the run's length. A long file whose tests each have their
 * own page and server now runs them side by side (`describe.concurrent`, as Vitest's, and
 * Playwright's `describe.configure({ mode: 'parallel' })`), which brought those under this.
 * Playwright's guidance for files run whole is the same: keep them small and even
 * (https://playwright.dev/docs/test-sharding#balancing-shards). A file over it gives each test its
 * own state and marks its groups `describe.concurrent`, or is split. On 11 December (run
 * 48866454335) the longest of many tests took 2.3 minutes, inside the shards' 2.5-minute bulk.
 */
export const MAX_FILE_MINUTES = 2.5;

/**
 * Browser files that run one test at a time, each with why. With their tests side by side,
 * Playwright's own client threw outside any test, failing the run with every test passed: an event
 * for an object it held no record of ("Cannot find object to \"previewUpdated\"", "Object with guid
 * response@... was not bound in the connection"). It came four times on 11 December (runs
 * 48866454335, 48871449200, 48875327173 and main's 48889475918), only ever in these two files, of
 * the thirty-odd that run side by side, and never with their tests one at a time. A diagnostic run
 * showed the client had never been told of the object. Until that is found and fixed in
 * Playwright, these stay off `describe.concurrent`.
 */
export const ONE_TEST_AT_A_TIME: Record<string, string> = {
  "app/tests/plan-notices-layout.test.tsx":
    "Playwright's client lost objects with its tests side by side (two runs on 11 December)",
  // Split out of plan-notices-layout.test.tsx (one test at a time it ran 2.7 minutes, alone at
  // the end of its shard), with the same tests and the same reason.
  "app/tests/plan-notices-trial-layout.test.tsx":
    "Playwright's client lost objects with its tests side by side (two runs on 11 December)",
  "app/tests/free-runs-heads-up-layout.test.tsx":
    "Playwright's client lost objects with its tests side by side (two runs on 11 December)",
};

/**
 * Files longer than MAX_FILE_MINUTES by design, each with why: one test that can't be cut, and how
 * long it took. Each runs in a job of its own (ci.yml's `app-browser-soak`), beside the shards,
 * never in one: in a shard it set that shard's length on its own.
 */
export const LONG_BY_DESIGN: Record<string, string> = {
  "app/tests/live-turn-memory.test.tsx":
    "one soak test: a 31-run turn followed live, 3.9 minutes (run 48866454335); smaller with OPENBOT_LIVE_TURN_MEETINGS",
};

/** An engine's record as minutes per file. */
export function recordMinutes(engine: Engine, root = "."): Map<string, number> {
  const { files } = JSON.parse(
    readFileSync(join(root, browserTimingsFile(engine)), "utf8"),
  ) as { files: Record<string, number> };
  return new Map(Object.entries(files).map(([file, ms]) => [file, ms / 60000]));
}

/**
 * The longest any one of `shards` shards of `files` can take, start to end, by the engine's record.
 * `bun test --shard --timings` cuts the path-sorted list into runs of equal recorded time
 * (https://bun.com/docs/test/parallel), so no shard holds more than an equal share plus one file
 * (the one a cut falls inside), and never less than its longest file. A file the record does not
 * name counts as the record's median, as Bun counts it.
 */
export function longestShardMinutes(
  files: string[],
  record: Map<string, number>,
  shards: number,
): number {
  const known = [...record.values()].sort((a, b) => a - b);
  const median = known[Math.floor(known.length / 2)] ?? 0;
  const minutes = files.map((file) => record.get(file) ?? median);
  const total = minutes.reduce((sum, value) => sum + value, 0);
  const longestFile = Math.max(0, ...minutes);
  const share = total / shards + longestFile;
  return (
    SHARD_OVERHEAD_MINUTES +
    Math.max(longestFile, share / RECORDED_MINUTES_PER_MINUTE)
  );
}

/**
 * An engine's new record, from its shards' artifacts as `gh run download` leaves them: a folder per
 * artifact. Every shard's, or none: one missing would leave its files out of the record.
 */
export function engineRecord(
  folder: string,
  engine: Engine,
  count = WEBKIT_SHARDS,
): string {
  const shards = readdirSync(folder)
    .filter((name) => name.startsWith(`browser-timings-${engine}-`))
    .sort();
  const expected = Array.from(
    { length: count },
    (_, index) => `browser-timings-${engine}-${index + 1}`,
  ).sort();
  if (JSON.stringify(shards) !== JSON.stringify(expected)) {
    throw new Error(
      `The run has ${shards.join(", ") || "no"} timings for ${engine}, not one from each of its ${count} shards.`,
    );
  }
  return mergeTimings(
    shards.map((name) =>
      readFileSync(join(folder, name, `${engine}.json`), "utf8"),
    ),
  );
}

if (import.meta.main) {
  const run = process.argv[2] ?? "";
  // A run from before the shard count last changed names its own count.
  const count = Number(process.argv[3] ?? WEBKIT_SHARDS);
  if (!/^\d+$/.test(run) || !Number.isInteger(count) || count < 1) {
    console.error(
      "Usage: bun scripts/browser-timings.ts <run id> [its shards per engine]",
    );
    process.exit(2);
  }
  const folder = mkdtempSync(join(tmpdir(), "browser-timings-"));
  try {
    const download = Bun.spawnSync(
      [
        ...GH,
        "run",
        "download",
        run,
        "--pattern",
        "browser-timings-*",
        "--dir",
        folder,
      ],
      { stdout: "inherit", stderr: "inherit" },
    );
    if (download.exitCode !== 0)
      throw new Error(`Could not download run ${run}'s timings.`);
    // Both read before either is written, so a run missing a shard changes nothing.
    const records = ENGINES.map(
      (engine) => [engine, engineRecord(folder, engine, count)] as const,
    );
    for (const [engine, record] of records) {
      writeFileSync(browserTimingsFile(engine), record);
      console.log(`${browserTimingsFile(engine)}: from run ${run}.`);
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
