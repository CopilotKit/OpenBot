import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// It starts real processes (scripts/test-timeouts.ts): 5x its slowest test (about 700 ms on a laptop), at least 15 s, not bun's default 5 s.
setDefaultTimeout(15_000);

/**
 * THE NIGHTLY SHUFFLE (.github/workflows/shuffled-tests.yml). A test that passes only because of the
 * order it runs in stays hidden while every run keeps the written order. Every night the suite runs
 * as CI's shards run it, in the random order of one seed (`bun test --seed`, which implies
 * `--randomize` and repeats its order: https://bun.com/docs/cli/test, read 2026-12-11), and names
 * the seed wherever the run is read, so a red night can be replayed. Pull requests and pushes keep
 * the written order.
 */

const ROOT = join(import.meta.dir, "..");
const WORKFLOWS = join(ROOT, ".github", "workflows");
const SHUFFLED = "shuffled-tests.yml";

type Step = {
  name?: string;
  uses?: string;
  run?: string;
  env?: Record<string, string>;
};
type Job = {
  name?: string;
  needs?: string | string[];
  outputs?: Record<string, string>;
  steps?: Step[];
};
type Workflow = { on: Record<string, unknown>; jobs: Record<string, Job> };

/** A workflow expression, as written in the YAML. */
const expression = (inner: string) => `\${{ ${inner} }}`;
const SEED = expression("needs.seed.outputs.seed");

const read = (file: string) =>
  Bun.YAML.parse(readFileSync(join(WORKFLOWS, file), "utf8")) as Workflow;

describe("the nightly shuffled run", () => {
  const workflow = read(SHUFFLED);
  const tests = workflow.jobs.tests as Job;
  const steps = tests.steps ?? [];
  const suite = steps.findIndex(
    (step) => step.run?.trim() === "bun run test:ci",
  );

  test("runs on a schedule and by hand only, never on a pull request or a push", () => {
    expect(Object.keys(workflow.on).sort()).toEqual([
      "schedule",
      "workflow_dispatch",
    ]);
  });

  test("picks one seed before the shards, and every shard runs the suite with it", () => {
    expect(workflow.jobs.seed?.outputs?.seed).toBe(
      expression("steps.pick.outputs.seed"),
    );
    expect(tests.needs).toBe("seed");
    expect(suite).toBeGreaterThan(-1);
    expect(steps[suite]?.env?.TEST_SEED).toBe(SEED);
  });

  test("names the seed where a red night is read: the job, a notice with the replay, the summary", () => {
    // The main-red issue (scripts/main-red.ts) names a scheduled run's failed jobs, so the seed in
    // the job's name reaches it.
    expect(tests.name).toContain(`seed ${SEED}`);
    // Said before the suite, so a red or hung shard still names it.
    const say = steps.findIndex((step) =>
      (step.run ?? "").includes("::notice title=Tests shuffled::"),
    );
    expect(say).toBeGreaterThan(-1);
    expect(say).toBeLessThan(suite);
    const said = steps[say] as Step;
    expect(said.env?.SEED).toBe(SEED);
    expect(said.run).toContain(
      "TEST_SEED=$SEED TEST_SHARD=$SHARD/3 bun run test:ci",
    );
    expect(said.run).toContain("$GITHUB_STEP_SUMMARY");
    // The failed files alone, and where a fixed red night's order is kept and replayed on every
    // pull request (tests/shuffled-replays.test.ts, which must exist).
    expect(said.run).toContain("bun test --seed=$SEED");
    expect(said.run).toContain("tests/shuffled-replays.test.ts");
    expect(
      existsSync(join(ROOT, "tests", "shuffled-replays.test.ts")),
    ).toBeTrue();
  });
});

test("every other workflow, and every bunfig, keeps the written order", () => {
  const shuffles = /TEST_SEED|--seed\b|--randomize\b|^\s*(randomize|seed)\s*=/m;
  const offenders: string[] = [];
  for (const file of readdirSync(WORKFLOWS))
    if (file !== SHUFFLED && /\.ya?ml$/.test(file))
      if (shuffles.test(readFileSync(join(WORKFLOWS, file), "utf8")))
        offenders.push(`.github/workflows/${file}`);
  // The root's and each top-level package's: where `bun test` reads its [test] settings.
  const packages = readdirSync(ROOT, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
    .map((entry) => entry.name);
  for (const dir of ["", ...packages]) {
    const bunfig = join(ROOT, dir, "bunfig.toml");
    if (existsSync(bunfig) && shuffles.test(readFileSync(bunfig, "utf8")))
      offenders.push(join(dir, "bunfig.toml"));
  }
  expect(offenders).toEqual([]);
});

describe("scripts/test-ci.ts with a seed", () => {
  const directories: string[] = [];
  afterAll(async () => {
    for (const directory of directories)
      await rm(directory, { recursive: true, force: true });
  });

  const NAMES = Array.from(
    { length: 12 },
    (_, i) => `t${String(i + 1).padStart(2, "0")}`,
  );

  /** A project whose one test file records the order its tests ran in. */
  async function project() {
    const directory = await mkdtemp(join(tmpdir(), "openbot-shuffled-"));
    directories.push(directory);
    await writeFile(
      join(directory, "package.json"),
      JSON.stringify({ scripts: { test: "bun test" } }),
    );
    await writeFile(
      join(directory, "order.test.ts"),
      `import {test} from "bun:test";
import {appendFileSync} from "node:fs";
${NAMES.map((name) => `test("${name}", () => { appendFileSync("order", "${name}\\n"); });`).join("\n")}
`,
    );
    return directory;
  }

  async function run(seed?: string) {
    const directory = await project();
    const env: Record<string, string | undefined> = { ...process.env };
    for (const name of [
      "TEST_SHARD",
      "TEST_COUNT_DIR",
      "TEST_SEED",
      "BUN_TEST_WORKER_ID",
      "GITHUB_STEP_SUMMARY",
    ])
      delete env[name];
    if (seed) env.TEST_SEED = seed;
    const proc = Bun.spawn(
      ["bun", join(import.meta.dir, "test-ci.ts"), "--shard=1/1"],
      { cwd: directory, env, stdout: "pipe", stderr: "pipe" },
    );
    const [, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    const order = (await readFile(join(directory, "order"), "utf8"))
      .trim()
      .split("\n");
    return { exitCode, stderr, order };
  }

  test("without one, as on pull requests and pushes, the tests run in their written order", async () => {
    const fixed = await run();
    expect(fixed.exitCode).toBe(0);
    expect(fixed.order).toEqual(NAMES);
    expect(fixed.stderr).not.toContain("--seed=");
  });

  test("with one, they run shuffled, the seed is printed, and the same seed gives the same order", async () => {
    const first = await run("424242");
    const again = await run("424242");
    expect(first.exitCode).toBe(0);
    expect([...first.order].sort()).toEqual(NAMES);
    expect(first.order).not.toEqual(NAMES);
    expect(again.order).toEqual(first.order);
    expect(first.stderr).toContain("--seed=424242");
  });

  test("a seed that is not a whole number in bun's range is refused before anything runs", async () => {
    const directory = await project();
    const proc = Bun.spawn(
      ["bun", join(import.meta.dir, "test-ci.ts"), "--shard=1/1"],
      {
        cwd: directory,
        env: { ...process.env, TEST_SEED: "2147483648", TEST_SHARD: "" },
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    expect(await proc.exited).toBe(1);
    expect(existsSync(join(directory, "order"))).toBe(false);
  });
});
