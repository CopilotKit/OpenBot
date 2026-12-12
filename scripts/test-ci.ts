import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  judge,
  parseBunOutput,
  readableBunEnv,
  readQuarantine,
  report,
  type Verdict,
} from "./flaky-tests";
import { laneSchedule, planLanes, suiteIgnores } from "./test-ci-lanes";
import {
  belowFloor,
  MINIMUM_TESTS,
  parseShard,
  type Shard,
  type ShardCount,
  shardCountFile,
  shardTimingsFile,
  TEST_TIMINGS,
  testsRan,
} from "./test-floor";

/**
 * The test run, with a floor under how much of it must actually execute (see scripts/test-floor.ts).
 *
 * Run whole, `bun run test:ci` checks the floor itself. Run as one shard of several, the way CI runs
 * it, the floor belongs to the suite and not to the shard, so this checks what a shard can check (its
 * tests passed and its count can be read) and writes the count for `scripts/test-ci-aggregate.ts`,
 * which adds the shards up in the `tests` check.
 *
 * The shard comes from `--shard=<index>/<count>` or from TEST_SHARD, and is passed through to
 * `bun test --shard`, balanced by the per-file durations in scripts/test-timings.json. With
 * TEST_COUNT_DIR set, the shard's count, and how long each of its files took, are written there,
 * one file each per shard.
 */

type Lane = "parallel" | "serial";

async function writeStderr(text: string) {
  if (!text) return;
  if (process.stderr.write(text)) return;
  await new Promise<void>((resolve) => process.stderr.once("drain", resolve));
}

const shardArgument = process.argv
  .slice(2)
  .find((argument) => argument.startsWith("--shard="))
  ?.slice("--shard=".length);
const shardValue = shardArgument ?? process.env.TEST_SHARD?.trim();

let shard: Shard | undefined;
if (shardValue) {
  try {
    shard = parseShard(shardValue);
  } catch (error) {
    await writeStderr(`${(error as Error).message}\n`);
    process.exit(1);
  }
}

// The order. Unset, as on every pull request and push, the files and tests run in their written
// order. Given, from `--seed=<n>` or TEST_SEED, both lanes pass it to `bun test --seed`, which runs
// them in the random order that seed picks, the same order every time: the nightly shuffled run
// (.github/workflows/shuffled-tests.yml) finds a test that passes only after, or only without,
// another. Every shard of a run takes the same seed, so the shards still split the suite between them.
const seedValue = (
  process.argv
    .slice(2)
    .find((argument) => argument.startsWith("--seed="))
    ?.slice("--seed=".length) ?? process.env.TEST_SEED
)?.trim();
if (
  seedValue &&
  (!/^[1-9]\d{0,9}$/.test(seedValue) || Number(seedValue) > 2_147_483_647)
) {
  await writeStderr(
    `The seed must be a whole number from 1 to 2147483647, not "${seedValue}".\n`,
  );
  process.exit(1);
}
const seed = seedValue || undefined;

const countDirectory = process.env.TEST_COUNT_DIR?.trim();

// Shards are cut by time rather than by file count when there is a record of how long each file
// takes, because a few files take a minute each and dealt round-robin they land on the same runner.
// Bun reads every --timings file as one table and writes --update-timings to the first, so with a
// count directory the shard also records how long its own files took, for refreshing the record.
// Each lane (below) writes its own, `timings-serial-…` for the serial one: two runs writing one file
// would lose one's. The aggregate reads every `timings-*.json`.
async function timingsFor(lane: Lane): Promise<string[]> {
  const timings: string[] = [];
  if (!shard) return timings;
  const name = shardTimingsFile(shard);
  const measured = countDirectory
    ? join(
        countDirectory,
        lane === "serial" ? name.replace(/^timings-/, "timings-serial-") : name,
      )
    : undefined;
  if (measured) {
    await mkdir(countDirectory as string, { recursive: true });
    timings.push(`--timings=${measured}`);
  }
  if (existsSync(TEST_TIMINGS)) timings.push(`--timings=${TEST_TIMINGS}`);
  if (measured) timings.push("--update-timings");
  return timings;
}

// The tests set aside (open flaky-test issues, scripts/flaky-tests.ts): they run, and their failures
// do not fail the shard.
const quarantine = readQuarantine();

// The shard's files run in two lanes at once (scripts/test-ci-lanes.ts). The parallel lane runs them
// side by side, one worker process per core, each file in a fresh global, as --isolate does; with
// the timings above, each worker starts its slowest file first. A test that needs a port, a
// directory or a database takes its own (port 0, mkdtemp, BUN_TEST_WORKER_ID), since a worker runs
// beside fifteen others. The serial lane runs, one at a time in a plain `bun test`, the files whose
// tests share a child process.
// test-child: shared-child files never run in the parallel lane, which kills a top-level child too.
// In a Date bomb time-of-day leg, one test process at a time instead (laneSchedule).
const lanes = planLanes(process.cwd(), suiteIgnores(process.cwd()));
const schedule = laneSchedule(process.env);

type LaneRun = { lane: Lane; stderr: string; status: number };

// `bun run test` rather than `bun test`, so the pretest hook fires and the generated application
// config exists before route imports need it. A failed test runs once more, and one that then
// passes is flaky: it passes the shard, and is named in the run's notes (scripts/flaky-tests.ts).
async function runLane(lane: Lane): Promise<LaneRun | undefined> {
  if (lane === "serial" && lanes.serial.length === 0) return undefined;
  const proc = Bun.spawn(
    [
      "bun",
      "run",
      "test",
      ...(lane === "parallel" ? [schedule.parallel] : schedule.serial),
      "--retry=1",
      ...(shard ? [`--shard=${shard.index}/${shard.count}`] : []),
      ...(seed ? [`--seed=${seed}`] : []),
      ...(await timingsFor(lane)),
      ...(lane === "parallel" ? lanes.parallel : lanes.serial),
    ],
    {
      env: readableBunEnv(),
      stdout: "inherit",
      stderr: "pipe",
    },
  );
  // Bun writes its summary to stderr, so it is captured and echoed rather than inherited, each lane
  // whole when it ends, so the two never interleave.
  const stderr = await new Response(proc.stderr).text();
  await writeStderr(
    lane === "serial"
      ? `\nThe serial lane: ${lanes.serial.length} file${lanes.serial.length === 1 ? "" : "s"} whose tests share a child process, one at a time (scripts/test-ci-lanes.ts).\n${stderr}`
      : stderr,
  );
  return { lane, stderr, status: await proc.exited };
}

const ran = (
  schedule.together
    ? await Promise.all([runLane("parallel"), runLane("serial")])
    : [await runLane("parallel"), await runLane("serial")]
).filter((one): one is LaneRun => one !== undefined);

const verdicts = ran.map((one) =>
  judge(parseBunOutput(one.stderr), one.status, quarantine.tests),
);
const verdict: Verdict = {
  blocking: verdicts.some((one) => one.blocking),
  observations: verdicts.flatMap((one) => one.observations),
  failures: verdicts.flatMap((one) => one.failures),
  reason: verdicts.find((one) => one.blocking)?.reason,
};
process.stdout.write(report(verdict, quarantine));
// Failed only because tests set aside failed: the lane passes.
const exitStatus =
  ran
    .map((one, index) =>
      one.status !== 0 && !verdicts[index]?.blocking ? 0 : one.status,
    )
    .find((status) => status !== 0) ?? 0;
if (exitStatus !== 0) {
  process.exitCode = exitStatus;
} else {
  const counts = ran.map((one) => testsRan(one.stderr));
  const count = counts.includes(undefined)
    ? undefined
    : counts.reduce<number>((sum, one) => sum + (one ?? 0), 0);

  if (count === undefined) {
    await writeStderr(
      "\nCould not read how many tests ran from bun's output. Refusing to report a pass on a run that cannot be counted.\n",
    );
    process.exitCode = 1;
  } else if (shard) {
    if (countDirectory) {
      const record: ShardCount = {
        shard: shard.index,
        of: shard.count,
        tests: count,
      };
      await mkdir(countDirectory, { recursive: true });
      await writeFile(
        join(countDirectory, shardCountFile(shard)),
        `${JSON.stringify(record)}\n`,
      );
    }
    await writeStderr(
      `\n${count} tests ran in shard ${shard.index}/${shard.count}. The floor of ${MINIMUM_TESTS} is ` +
        "checked on all the shards together.\n",
    );
  } else if (count < MINIMUM_TESTS) {
    await writeStderr(`\n${belowFloor(count)}`);
    process.exitCode = 1;
  } else {
    await writeStderr(`\n${count} tests ran (floor ${MINIMUM_TESTS}).\n`);
  }
}
