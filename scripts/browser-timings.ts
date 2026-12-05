/**
 * The cross-browser list's recorded durations, one record per engine
 * (scripts/browser-timings/<engine>.json), which ci.yml's `app-browser-webkit` shards are cut by
 * (`bun test --shard --timings`), so they take about as long as each other.
 *
 * Every shard writes what its own files took over its engine's record (`--update-timings`) and
 * uploads it as `browser-timings-<engine>-<shard>`. To refresh the records from a run:
 *
 *   bun scripts/browser-timings.ts <run id>
 *
 * A file a record does not name counts as the record's median, so a new file needs no entry first;
 * refresh when a run's shards drift apart.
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
import { mergeTimings } from "./test-floor";

/** The engines the cross-browser list runs in, as OPENBOT_APP_ENGINES names them. */
export const ENGINES = ["chromium", "webkit"] as const;
export type Engine = (typeof ENGINES)[number];

/** Where an engine's record is, from the repository root. */
export function browserTimingsFile(engine: Engine): string {
  return `scripts/browser-timings/${engine}.json`;
}

/**
 * An engine's new record, from its shards' artifacts as `gh run download` leaves them: a folder per
 * artifact. Every shard's, or none: one missing would leave its files out of the record.
 */
export function engineRecord(folder: string, engine: Engine): string {
  const shards = readdirSync(folder)
    .filter((name) => name.startsWith(`browser-timings-${engine}-`))
    .sort();
  const expected = Array.from(
    { length: WEBKIT_SHARDS },
    (_, index) => `browser-timings-${engine}-${index + 1}`,
  );
  if (JSON.stringify(shards) !== JSON.stringify(expected)) {
    throw new Error(
      `The run has ${shards.join(", ") || "no"} timings for ${engine}, not one from each of its ${WEBKIT_SHARDS} shards.`,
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
  if (!/^\d+$/.test(run)) {
    console.error("Usage: bun scripts/browser-timings.ts <run id>");
    process.exit(2);
  }
  const folder = mkdtempSync(join(tmpdir(), "browser-timings-"));
  try {
    const download = Bun.spawnSync(
      [
        "gh",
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
      (engine) => [engine, engineRecord(folder, engine)] as const,
    );
    for (const [engine, record] of records) {
      writeFileSync(browserTimingsFile(engine), record);
      console.log(`${browserTimingsFile(engine)}: from run ${run}.`);
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
