import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// It starts real processes (scripts/test-timeouts.ts): 5x its slowest test (213 ms on a laptop), at least 15 s, not bun's default 5 s.
setDefaultTimeout(15_000);

const createdDirectories: string[] = [];
const expectedTail =
  "SYNTHETIC_EXPECTED_TAIL: preserve the child failure details";

async function createProjectWithFailingTest() {
  const directory = await mkdtemp(join(tmpdir(), "openbot-test-ci-"));
  createdDirectories.push(directory);
  await writeFile(
    join(directory, "package.json"),
    JSON.stringify({ scripts: { test: "bun synthetic-child.ts" } }),
  );
  await writeFile(
    join(directory, "synthetic-child.ts"),
    String.raw`
export {};

const stderr = [
  "start of child stderr",
  ...Array.from(
    { length: 5000 },
    (_, index) => "filler-" + String(index).padStart(5, "0") + ": " + "x".repeat(200),
  ),
  "SYNTHETIC_EXPECTED_TAIL: preserve the child failure details",
].join("\n") + "\n";

if (!process.stderr.write(stderr)) {
  await new Promise<void>((resolve) => process.stderr.once("drain", resolve));
}
process.exitCode = 7;
`,
  );
  return directory;
}

async function runBun(directory: string, script: string, args: string[] = []) {
  const env: Record<string, string | undefined> = { ...process.env };
  delete env.TEST_SHARD;
  delete env.TEST_COUNT_DIR;
  // The run CI makes, even inside a Date bomb time-of-day leg, which runs one test process at a time
  // (scripts/test-ci-lanes.ts, laneSchedule), and on a machine a run shares, which runs one worker.
  delete env.DATE_BOMB_AT;
  delete env.TEST_WORKERS;
  env.CI = "true";
  const proc = Bun.spawn(["bun", script, ...args], {
    cwd: directory,
    env,
    stdout: "pipe",
    stderr: "pipe",
  });

  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);

  return { exitCode, stderr, stdout };
}

async function runBunThroughLogPipe(directory: string, script: string) {
  // Without the shard CI hands the outer run, so this nested run is the whole synthetic project.
  const env: Record<string, string | undefined> = { ...process.env };
  delete env.TEST_SHARD;
  delete env.TEST_COUNT_DIR;
  const proc = Bun.spawn(
    ["bash", "-o", "pipefail", "-c", 'bun "$1" 2>&1 | cat', "bash", script],
    {
      cwd: directory,
      env,
      stdout: "pipe",
      stderr: "pipe",
    },
  );

  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);

  return { exitCode, stderr, stdout };
}

afterEach(async () => {
  await Promise.all(
    createdDirectories
      .splice(0)
      .map((directory) => rm(directory, { force: true, recursive: true })),
  );
});

test("preserves the child stderr tail before returning the child status", async () => {
  const directory = await createProjectWithFailingTest();

  const child = await runBun(directory, "synthetic-child.ts");
  expect(child.exitCode).toBe(7);
  expect(child.stdout).toBe("");
  expect(child.stderr).toContain(expectedTail);

  const fixedWrapper = await runBunThroughLogPipe(
    directory,
    join(import.meta.dir, "test-ci.ts"),
  );
  expect(fixedWrapper.exitCode).toBe(7);
  expect(fixedWrapper.stderr).toBe("");
  expect(fixedWrapper.stdout).toContain(expectedTail);
  expect(fixedWrapper.stdout).toContain(
    'error: script "test" exited with code 7',
  );
});

test("CI runs the suite's files side by side, each in a worker process of its own", async () => {
  const directory = await mkdtemp(join(tmpdir(), "openbot-test-ci-parallel-"));
  createdDirectories.push(directory);
  await writeFile(
    join(directory, "package.json"),
    JSON.stringify({ scripts: { test: "bun test" } }),
  );
  await mkdir(join(directory, "ran"));
  // Each file waits until the other has started, so the run passes only if both are running at once.
  for (const name of ["first", "second"]) {
    const other = name === "first" ? "second" : "first";
    await writeFile(
      join(directory, `${name}.test.ts`),
      `import {expect,test} from "bun:test";
import {existsSync,writeFileSync} from "node:fs";
test("${name} runs beside ${other}", async () => {
  writeFileSync("ran/${name}", JSON.stringify({pid: process.pid, worker: process.env.BUN_TEST_WORKER_ID ?? null}));
  const deadline = Date.now() + 10_000;
  while (!existsSync("ran/${other}") && Date.now() < deadline) await Bun.sleep(20);
  expect(existsSync("ran/${other}")).toBe(true);
});`,
    );
  }
  const result = await runBun(directory, join(import.meta.dir, "test-ci.ts"), [
    "--shard=1/1",
  ]);
  expect(result.exitCode).toBe(0);
  expect(result.stderr).toContain("2 tests ran in shard 1/1");
  const ran = await Promise.all(
    ["first", "second"].map(async (name) =>
      JSON.parse(await readFile(join(directory, "ran", name), "utf8")),
    ),
  );
  expect(ran[0].pid).not.toBe(ran[1].pid);
  expect(ran[0].worker).not.toBeNull();
  expect(ran[1].worker).not.toBeNull();
  expect(ran[0].worker).not.toBe(ran[1].worker);
});

// Under `bun test --parallel`, a test's timeout makes Bun 1.4.3 kill every child process the file
// started, one started at its top level for all its tests too (oven-sh/bun#46373): one slow test
// takes the browser or server every later test of the file needs. scripts/test-ci-lanes.ts finds
// such a file from its code and runs it in a serial lane of plain `bun test`, beside the parallel one.
test("a file whose tests share a child process runs in the serial lane, where a timeout leaves the child running", async () => {
  const directory = await mkdtemp(join(tmpdir(), "openbot-test-ci-lanes-"));
  createdDirectories.push(directory);
  await writeFile(
    join(directory, "package.json"),
    JSON.stringify({ scripts: { test: "bun test" } }),
  );
  await mkdir(join(directory, "ran"));
  await writeFile(
    join(directory, "shared.test.ts"),
    `import {afterAll,expect,test} from "bun:test";
import {existsSync,writeFileSync} from "node:fs";
const server = Bun.spawn(["sleep", "30"]);
afterAll(() => server.kill());
test("records where it runs, while the parallel lane runs", async () => {
  writeFileSync("ran/shared", JSON.stringify({worker: process.env.BUN_TEST_WORKER_ID ?? null}));
  const deadline = Date.now() + 10_000;
  while (!existsSync("ran/plain") && Date.now() < deadline) await Bun.sleep(20);
  expect(existsSync("ran/plain")).toBe(true);
});
test("an unrelated test runs past its timeout", async () => { await Bun.sleep(1_000); }, 50);
test("the child the file's tests share is still running", () => {
  const state = server.signalCode ?? (server.exitCode === null ? "running" : "exited");
  writeFileSync("ran/shared-child", state);
  expect(state).toBe("running");
});`,
  );
  await writeFile(
    join(directory, "plain.test.ts"),
    `import {expect,test} from "bun:test";
import {writeFileSync} from "node:fs";
test("runs in a worker", () => {
  writeFileSync("ran/plain", JSON.stringify({worker: process.env.BUN_TEST_WORKER_ID ?? null}));
  expect(1).toBe(1);
});`,
  );
  // The timeout is the situation under test, not a failure of the run: set aside as an open
  // flaky-test issue would set it aside.
  await writeFile(
    join(directory, "quarantine.json"),
    JSON.stringify({
      tests: {
        "an unrelated test runs past its timeout": {
          number: 0,
          url: "https://example.invalid/set-aside-by-this-test",
          // As the quarantine step writes a test that also passes.
          dry: 0,
        },
      },
    }),
  );
  const env: Record<string, string | undefined> = {
    ...process.env,
    FLAKY_TESTS_QUARANTINE: join(directory, "quarantine.json"),
  };
  for (const name of [
    "TEST_SHARD",
    "TEST_COUNT_DIR",
    "BUN_TEST_WORKER_ID",
    "GITHUB_STEP_SUMMARY",
    // The lanes CI runs, even inside a Date bomb time-of-day leg (laneSchedule).
    "DATE_BOMB_AT",
    "TEST_WORKERS",
  ])
    delete env[name];
  env.CI = "true";
  const proc = Bun.spawn(
    ["bun", join(import.meta.dir, "test-ci.ts"), "--shard=1/1"],
    { cwd: directory, env, stdout: "pipe", stderr: "pipe" },
  );
  const [, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  expect({ exitCode, stderr: exitCode === 0 ? "" : stderr }).toEqual({
    exitCode: 0,
    stderr: "",
  });
  expect(await readFile(join(directory, "ran", "shared-child"), "utf8")).toBe(
    "running",
  );
  const where = async (name: string) =>
    JSON.parse(await readFile(join(directory, "ran", name), "utf8")).worker;
  expect(await where("shared")).toBeNull();
  expect(await where("plain")).not.toBeNull();
});

test("CI discovery runs production tests without importing Workbench or fake-native tests", async () => {
  const directory = await mkdtemp(join(tmpdir(), "openbot-test-ci-discovery-"));
  createdDirectories.push(directory);
  await writeFile(
    join(directory, "package.json"),
    JSON.stringify({
      scripts: {
        pretest:
          'bun -e \'require("node:fs").writeFileSync("pretest-ran", "yes")\'',
        test: "bun test",
      },
    }),
  );
  await writeFile(
    join(directory, "bunfig.toml"),
    '[test]\npathIgnorePatterns = ["agent-langgraph-ts/**"]\n',
  );
  await mkdir(join(directory, "src"));
  await writeFile(
    join(directory, "src/production.test.ts"),
    `import {expect,test} from "bun:test";
import {readFileSync,writeFileSync} from "node:fs";
test("production test really executes",()=>{expect(readFileSync("pretest-ran","utf8")).toBe("yes");writeFileSync("production-ran","yes")});`,
  );
  const forbidden = [
    "workbench",
    "app/workbench/nested",
    "fakeNative",
    "desktop/src/fakeNative",
    "agent-langgraph-ts",
  ];
  for (const path of forbidden) {
    await mkdir(join(directory, path), { recursive: true });
    await writeFile(
      join(directory, path, "must-not-import.test.ts"),
      `throw new Error("CI imported ${path}");`,
    );
  }
  // One shard bypasses only the aggregate floor, so this small project exercises real discovery
  // and the pretest hook without changing the production suite's minimum count.
  const result = await runBun(directory, join(import.meta.dir, "test-ci.ts"), [
    "--shard=1/1",
  ]);
  expect(result.stderr).not.toContain("CI imported");
  expect(result.exitCode).toBe(0);
  expect(result.stderr).toContain("1 tests ran in shard 1/1");
  expect(await readFile(join(directory, "production-ran"), "utf8")).toBe("yes");
});
