/**
 * EVERY ORDER THE NIGHTLY SHUFFLED RUN FOUND RED, REPLAYED ON EVERY PULL REQUEST.
 *
 * The shuffled run (.github/workflows/shuffled-tests.yml) runs the suite in a random order once a
 * night, so a test that passes only in its written order is found there and nowhere else: pull
 * requests and pushes keep the written order, and a fix that came back would stay hidden until a
 * night happened to pick a bad order again. So each red night's order is kept here, as its seed and
 * the test files that order put together, and replayed with `bun test --seed` in an ordinary CI
 * shard, from the repository root with its preloads, as the shuffled run has them.
 *
 * A fixed red night adds its line here, in the pull request that fixes it: the seed from the run's
 * notice or job name, and the files that failed. Only those files, not the shard, which would take
 * minutes on every pull request: bun keeps a file's own order for a seed whatever else runs beside
 * it, and the shuffled run, under `--parallel`, gives each file a global of its own
 * (bun.com/docs/test/parallel), so its tests met only each other. Check the line goes red at the
 * commit the night ran, before the fix.
 */
import { expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";

// Each replay is a `bun test` of its own, about a second on a laptop, more on a loaded runner.
setDefaultTimeout(60_000);

const REPO = join(import.meta.dir, "..");

type Replay = {
  /** The run's seed, from its notice or its jobs' names. */
  seed: number;
  /** The test files that failed in that order, from the repository root. */
  files: string[];
  /** The shuffled run that found it. */
  run: string;
  /** What leaked from one test to the next. */
  why: string;
};

const REPLAYS: Replay[] = [
  {
    seed: 215851512,
    files: ["app/tests/was-signed-in.test.ts"],
    run: "https://github.com/CopilotKit/OpenBot/actions/runs/49970206434",
    why: "a sign-in one test remembered, in the memory kept where there is no browser storage, was read by the next (tests/support/each-test-starts-clean.ts now empties it)",
  },
  {
    seed: 2053415845,
    files: ["desktop/src/PageError.test.tsx"],
    run: "https://github.com/CopilotKit/OpenBot/actions/runs/50723286476",
    why: "the file's one window, mounted once, kept every test's reports in one log and its notice open, and a test that ran first met it not yet drawn (each test now starts from it drawn, counts only its own reports and closes the notice)",
  },
];

/** The environment a CI shard's own run sets, which the replay must not take on. */
const SHARD_ONLY = [
  "TEST_SHARD",
  "TEST_COUNT_DIR",
  "TEST_SEED",
  "BUN_TEST_WORKER_ID",
  "GITHUB_STEP_SUMMARY",
];

for (const { seed, files, run } of REPLAYS)
  test(`seed ${seed}'s order passes: ${files.join(", ")} (${run})`, async () => {
    const env: Record<string, string | undefined> = { ...process.env };
    for (const name of SHARD_ONLY) delete env[name];
    const child = Bun.spawn(
      [
        process.execPath,
        "test",
        `--seed=${seed}`,
        ...files.map((f) => `./${f}`),
      ],
      { cwd: REPO, env, stdout: "pipe", stderr: "pipe" },
    );
    const [out, err, status] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    const said = out + err;
    // The failures, by name, when there are any: the rest of the output is in the child's log.
    const failed = said.split("\n").filter((line) => line.startsWith("(fail)"));
    expect(failed).toEqual([]);
    expect(status).toBe(0);
    // It ran the seed it was given, and ran the files at all.
    expect(said).toContain(`--seed=${seed}`);
    expect(said).toMatch(/\b[1-9]\d* pass\b/);
  });

test("every replay names files that exist", async () => {
  for (const { files } of REPLAYS)
    for (const file of files)
      expect(await Bun.file(join(REPO, file)).exists()).toBe(true);
});
