/**
 * The cross-browser list's recorded durations, one record per engine
 * (scripts/browser-timings/<engine>.json), which ci.yml's `app-browser-webkit` shards are cut by
 * (`bun test --shard --timings`), so they take about as long as each other.
 *
 * Every shard writes what its own files took over its engine's record (`--update-timings`) and
 * uploads it as `browser-timings-<engine>-<shard>`; the suite's `tests` job uploads its record as
 * `test-timings`. To refresh the records (both engines', and the suite's) from a run:
 *
 *   bun scripts/browser-timings.ts <run id | latest> [its shards per engine, if not WEBKIT_SHARDS]
 *
 * `latest` takes main's newest passing push that ran every shard. .github/workflows/timings-refresh.yml
 * runs it every day and opens (or updates) one pull request with what changed. Refreshed by hand
 * only, the records fell behind: on 12 December cards-fit-the-chat, new the day before and 4.5
 * minutes long, had no entry in either, so Bun counted it as the median, dealt it a full shard's
 * share beside it, and the second shard of each engine ran 4.2 to 4.9 minutes (run 48925409621).
 *
 * A file a record does not name counts as the record's median, so a new file needs no entry first.
 * But a record that misses many files cuts the shards by guesses: on 10 December it named 143 of
 * the list's 242 files, and Chromium's shards ran 9 to 10 minutes against the 8 a job is held to.
 * scripts/browser-timings.test.ts fails once a record misses more than a tenth of the list, and
 * when a shard's share of the record would run past the budget.
 */
import {
  existsSync,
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
  // ci-reads: none (the folder of artifacts a run downloaded)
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

/** The suite's record, which `tests` writes from its shards and uploads as `test-timings`. */
export const SUITE_TIMINGS = "scripts/test-timings.json";

/**
 * Writes every timing record from one CI run's artifacts: each engine's, from all of its shards, and
 * the suite's when the run uploaded it. Throws, writing nothing, when any engine's shard is missing.
 */
export function refreshFromRun(run: string, count = WEBKIT_SHARDS): string[] {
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
        "--pattern",
        "test-timings",
        "--dir",
        folder,
      ],
      { stdout: "inherit", stderr: "inherit" },
    );
    if (download.exitCode !== 0)
      throw new Error(`Could not download run ${run}'s timings.`);
    // Every record read before any is written, so a run missing a shard changes nothing. A file no
    // shard ran keeps its entry while it is in the tree: one long by design runs in a job of its own
    // (LONG_BY_DESIGN), which records nothing, and its entry is what says it is still long.
    const records: [string, string][] = ENGINES.map((engine) => {
      const fresh = engineRecord(folder, engine, count);
      const reported = (JSON.parse(fresh) as { files: Record<string, number> })
        .files;
      const kept = Object.fromEntries(
        [...recordMinutes(engine)]
          .filter(([file]) => !(file in reported) && existsSync(file))
          .map(([file, minutes]) => [file, Math.round(minutes * 60000)]),
      );
      return [
        browserTimingsFile(engine),
        mergeTimings([JSON.stringify({ files: kept }), fresh]),
      ];
    });
    const suite = join(folder, "test-timings", "test-timings.json");
    try {
      records.push([SUITE_TIMINGS, readFileSync(suite, "utf8")]);
    } catch {
      // The suite did not run whole in that run: its record stays as it is.
    }
    for (const [path, record] of records) {
      writeFileSync(path, record);
      console.log(`${path}: from run ${run}.`);
    }
    return records.map(([path]) => path);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/**
 * Main's newest passing CI runs on a push, newest first: the runs the daily refresh
 * (.github/workflows/timings-refresh.yml) takes the records from, the first that ran every shard.
 */
function mainRuns(): string[] {
  const list = Bun.spawnSync([
    ...GH,
    "run",
    "list",
    "--workflow",
    "ci.yml",
    "--branch",
    "main",
    "--event",
    "push",
    "--status",
    "success",
    "--limit",
    "10",
    "--json",
    "databaseId",
    "--jq",
    ".[].databaseId",
  ]);
  if (list.exitCode !== 0)
    throw new Error(`Could not list main's runs: ${list.stderr.toString()}`);
  return list.stdout.toString().split("\n").filter(Boolean);
}

if (import.meta.main) {
  const run = process.argv[2] ?? "";
  // A run from before the shard count last changed names its own count.
  const count = Number(process.argv[3] ?? WEBKIT_SHARDS);
  if (
    !(run === "latest" || /^\d+$/.test(run)) ||
    !Number.isInteger(count) ||
    count < 1
  ) {
    console.error(
      "Usage: bun scripts/browser-timings.ts <run id | latest> [its shards per engine]",
    );
    process.exit(2);
  }
  if (run !== "latest") refreshFromRun(run, count);
  else {
    // A push whose browser jobs had nothing new to run skips them, and uploads no timings.
    const errors: string[] = [];
    let done = false;
    for (const candidate of mainRuns()) {
      try {
        refreshFromRun(candidate, count);
        done = true;
        break;
      } catch (error) {
        errors.push(`${candidate}: ${String(error)}`);
      }
    }
    if (!done) {
      console.error(
        `No recent passing run on main has every shard's timings:\n${errors.join("\n")}`,
      );
      process.exit(1);
    }
  }
}
