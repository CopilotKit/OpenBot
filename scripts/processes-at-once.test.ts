/**
 * How many test or check processes each runner starts at once (scripts/processes-at-once.ts): one on
 * a machine a run shares, the runner's own count in CI, and a count given by name wins anywhere.
 *
 * FOUND ON 1 Jan 2027: `bun scripts/guards-on-tip.ts run`, started in one slot of a shared machine's
 * test queue, started four `bun test` batches at once, and the suite's runner a worker per core: one
 * slot used most of an 18-core machine that many runs shared. Each runner picked its own count for a
 * CI runner that has its machine to itself, and nothing asked where it ran.
 *
 * ci-reads: scripts/*.ts, app/scripts/*.ts
 */
import { expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { browserParallel, suiteParallel } from "./ci-run-tests";
import { guardsAtOnce } from "./guards-on-tip";
import { LOCAL_AT_ONCE, processesAtOnce } from "./processes-at-once";
import { laneSchedule } from "./test-ci-lanes";

// It reads a directory tree and imports modules that start processes (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

const ROOT = join(import.meta.dir, "..");
const CI = { CI: "true" };

test("the rule: a count given by name, else the runner's own in CI, else one", () => {
  expect(LOCAL_AT_ONCE).toBe(1);
  expect(processesAtOnce({}, ["PARALLEL"], 4)).toBe(1);
  expect(processesAtOnce({ CI: "false" }, ["PARALLEL"], 4)).toBe(1);
  expect(processesAtOnce({ CI: "0" }, ["PARALLEL"], 4)).toBe(1);
  expect(processesAtOnce({ CI: "" }, ["PARALLEL"], 4)).toBe(1);
  expect(processesAtOnce(CI, ["PARALLEL"], 4)).toBe(4);
  expect(processesAtOnce({ CI: "1" }, ["PARALLEL"], 4)).toBe(4);
  expect(processesAtOnce({ PARALLEL: "3" }, ["PARALLEL"], 4)).toBe(3);
  expect(processesAtOnce({ ...CI, PARALLEL: "2" }, ["PARALLEL"], 4)).toBe(2);
  // A count that is no count is not given.
  expect(processesAtOnce({ PARALLEL: "0" }, ["PARALLEL"], 4)).toBe(1);
  expect(processesAtOnce({ PARALLEL: "many" }, ["PARALLEL"], 4)).toBe(1);
});

test("the guards run one batch at a time locally, four in CI, PARALLEL when given", () => {
  expect(guardsAtOnce({})).toBe(1);
  expect(guardsAtOnce(CI)).toBe(4);
  expect(guardsAtOnce({ PARALLEL: "2" })).toBe(2);
  expect(guardsAtOnce({ ...CI, PARALLEL: "2" })).toBe(2);
});

test("the suite's parallel lane runs one worker locally, a worker per core in CI, TEST_WORKERS when given", () => {
  expect(laneSchedule({})).toEqual({
    together: true,
    parallel: "--parallel=1",
  });
  expect(laneSchedule(CI)).toEqual({ together: true, parallel: "--parallel" });
  expect(laneSchedule({ TEST_WORKERS: "3" }).parallel).toBe("--parallel=3");
  expect(laneSchedule({ ...CI, TEST_WORKERS: "3" }).parallel).toBe(
    "--parallel=3",
  );
  // A Date bomb time-of-day leg keeps its one process, wherever it runs.
  expect(laneSchedule({ ...CI, DATE_BOMB_AT: "23:58:30" })).toEqual({
    together: false,
    parallel: "--parallel=1",
  });
});

test("the changed-files runner runs one worker and one browser test locally, its counts in CI, PARALLEL when given", () => {
  expect(suiteParallel({})).toEqual(["--parallel=1"]);
  expect(suiteParallel(CI)).toEqual(["--parallel"]);
  expect(suiteParallel({ PARALLEL: "2" })).toEqual(["--parallel=2"]);
  expect(browserParallel(18, {})).toEqual([
    "--parallel=1",
    "--max-concurrency=1",
  ]);
  expect(browserParallel(16, CI)).toEqual([
    "--parallel=8",
    "--max-concurrency=4",
  ]);
  expect(browserParallel(18, { PARALLEL: "2" })).toEqual([
    "--parallel=2",
    "--max-concurrency=1",
  ]);
});

/** Source with its comments blanked: what it runs, not what it says. */
const code = (source: string) =>
  source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`])\/\/[^\n]*/g, "$1");

/**
 * A count a runner picks for itself: the machine's cores, a PARALLEL it reads, or Bun's bare
 * `--parallel` (a worker per core).
 */
const PICKS_A_COUNT =
  /\bavailableParallelism\s*\(|\bcpus\s*\(\s*\)|\benv\.PARALLEL\b|\benv\[\s*["']PARALLEL["']\s*\]|["'`]--parallel["'`]/;

test("every runner that picks how many processes to start asks scripts/processes-at-once.ts", () => {
  const picking: string[] = [];
  for (const dir of ["scripts", "app/scripts"])
    for (const name of readdirSync(join(ROOT, dir))) {
      if (!name.endsWith(".ts") || name.endsWith(".test.ts")) continue;
      if (name === "processes-at-once.ts") continue;
      const source = readFileSync(join(ROOT, dir, name), "utf8");
      if (
        PICKS_A_COUNT.test(code(source)) &&
        !/from\s+["'][./]*(?:scripts\/)?processes-at-once["']/.test(source)
      )
        picking.push(`${dir}/${name}`);
    }
  expect(picking).toEqual([]);
  // The marks find the runners this rule came from.
  for (const runner of ["scripts/ci-run-tests.ts", "scripts/test-ci-lanes.ts"])
    expect(
      PICKS_A_COUNT.test(code(readFileSync(join(ROOT, runner), "utf8"))),
    ).toBe(true);
});
