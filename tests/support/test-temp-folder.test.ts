import {
  afterEach,
  beforeEach,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { waitUntil } from "./wait-until";

/**
 * A `bun test` run leaves nothing in the temporary folder (tests/support/test-temp-folder.ts), however
 * it ends. Each test starts a real `bun test`, through a bunfig.toml of the suite's, on a
 * file that makes temporary folders and deletes none, and then reads what is left.
 */

// Each test starts `bun test` runs of its own (scripts/test-timeouts.ts).
setDefaultTimeout(120_000);

const repositoryRoot = join(import.meta.dir, "..", "..");
const FIXTURE = "./tests/support/fixtures/temp-folder.fixture.ts";
const OTHER_FIXTURE = "./tests/support/fixtures/temp-folder-other.fixture.ts";

let scratch: string;
/** The temporary folder the runs under test are given. */
let base: string;
/** Where the fixtures say how far they are. */
let signals: string;
let started: Bun.Subprocess[] = [];

beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), "temp-folder-"));
  base = join(scratch, "tmp");
  signals = join(scratch, "signals");
  mkdirSync(base);
  mkdirSync(signals);
});
afterEach(async () => {
  for (const run of started) run.kill("SIGKILL");
  await Promise.all(started.map((run) => run.exited));
  started = [];
  rmSync(scratch, { recursive: true, force: true });
});

function start(then: string, args: string[] = [FIXTURE]) {
  const env: Record<string, string | undefined> = {
    ...process.env,
    TMPDIR: base,
    TEMP: base,
    TMP: base,
    TEMP_FOLDER_FIXTURE: then,
    TEMP_FOLDER_FIXTURE_BASE: base,
    TEMP_FOLDER_FIXTURE_SIGNALS: signals,
  };
  // The runs are no worker of this one.
  delete env.BUN_TEST_WORKER_ID;
  const run = Bun.spawn([process.execPath, "test", ...args], {
    cwd: repositoryRoot,
    env,
    stdout: "ignore",
    stderr: "pipe",
  });
  started.push(run);
  return run;
}

async function ended(run: ReturnType<typeof start>) {
  const said = await new Response(run.stderr).text();
  return { exitCode: await run.exited, said };
}

/** The run has made its folders and is still going. */
async function made(run: ReturnType<typeof start>) {
  await waitUntil(async () => {
    if (run.exitCode !== null) throw new Error((await ended(run)).said);
    // ci-reads: none (the temporary folders of the runs it starts)
    return readdirSync(signals).includes(`made-${run.pid}`);
  }, "the run's folders made");
}

test("a run that passes leaves nothing", async () => {
  const { exitCode, said } = await ended(start("pass"));
  expect(said).toContain(" 1 pass");
  expect(exitCode).toBe(0);
  expect(readdirSync(base)).toEqual([]);
});

test("a run that fails still fails, and leaves nothing", async () => {
  const { exitCode, said } = await ended(start("fail"));
  expect(said).toContain(" 1 fail");
  expect(exitCode).toBe(1);
  expect(readdirSync(base)).toEqual([]);
});

test("a run whose test ends the process leaves nothing, and keeps its exit code", async () => {
  expect((await ended(start("exit"))).exitCode).toBe(3);
  expect(readdirSync(base)).toEqual([]);
});

test("with workers, a file that ends takes nothing from one still running, and nothing is left", async () => {
  const { exitCode, said } = await ended(
    start("outlast the other file", ["--parallel=2", FIXTURE, OTHER_FIXTURE]),
  );
  expect(said).toContain(" 2 pass");
  expect(exitCode).toBe(0);
  expect(readdirSync(base)).toEqual([]);
});

test("a run still going keeps its folder, and once killed the next run deletes it", async () => {
  const going = start("wait for the kill");
  await made(going);
  const its = readdirSync(base);
  expect(its).toHaveLength(1);

  expect((await ended(start("pass"))).exitCode).toBe(0);
  expect(readdirSync(base)).toEqual(its);

  going.kill("SIGKILL");
  await going.exited;
  expect(readdirSync(base)).toEqual(its);

  expect((await ended(start("pass"))).exitCode).toBe(0);
  expect(readdirSync(base)).toEqual([]);
});

// This process has the number of the run that made the folder, and started at another time.
test.skipIf(process.platform === "win32")(
  "a killed run's folder goes even when its process number is in use again",
  async () => {
    const folder = join(base, `ob_${process.pid}.1.0`);
    mkdirSync(folder);
    writeFileSync(join(folder, "file"), "left behind");
    expect((await ended(start("pass"))).exitCode).toBe(0);
    expect(readdirSync(base)).toEqual([]);
  },
);

test("a folder that doesn't say when its process started stays while the number is in use", async () => {
  // The start that couldn't be read, and the name before it held a start: a date, in seconds.
  const unsure = [`ob_${process.pid}.0.0`, `ob_${process.pid}.t3k2x1`];
  for (const name of unsure) mkdirSync(join(base, name));
  expect((await ended(start("pass"))).exitCode).toBe(0);
  expect(readdirSync(base).sort()).toEqual(unsure.sort());
});

test("what is not a run's folder is left alone", async () => {
  const others = ["ob_notes", "ob_12.txt.d", "obtain-Ab12Cd", "openbot-x"];
  for (const name of others) mkdirSync(join(base, name));
  expect((await ended(start("pass"))).exitCode).toBe(0);
  expect(readdirSync(base).sort()).toEqual(others.sort());
});
