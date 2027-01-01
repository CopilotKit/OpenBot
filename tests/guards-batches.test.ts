/**
 * How the guards' bun processes run and end (scripts/guards-on-tip.ts run, under
 * scripts/flaky-tests.ts, as guards.yml runs it), in a repository of its own with real bun processes.
 *
 * FOUND ON 28 Dec 2026: a quarter of the guards shared one bun process, which kept what every file
 * left in memory; a failed batch's output could be cut at the runner's exit, so the wrapper found no
 * closing counts and a failure that is set aside failed the check; and a batch killed part way
 * passed when the only failure bun named was set aside.
 */
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FILES_A_PROCESS } from "../scripts/guards-on-tip";

// Each test starts a run of the guards, and a bun process for each batch in it.
setDefaultTimeout(60_000);

const ROOT = join(import.meta.dir, "..");
const made: string[] = [];
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

/** A repository whose guards are these tests, in scripts/, where every test is one. */
function repository(tests: Record<string, string>): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "guards-batches-")));
  made.push(dir);
  mkdirSync(join(dir, "scripts"));
  mkdirSync(join(dir, "tests"));
  for (const name of [
    "guards-on-tip",
    "ci-of-ci",
    "exit-written",
    "gh",
    "installed-tools",
    "processes-at-once",
  ])
    if (existsSync(join(ROOT, `scripts/${name}.ts`)))
      cpSync(join(ROOT, `scripts/${name}.ts`), join(dir, `scripts/${name}.ts`));
  writeFileSync(join(dir, "package.json"), '{ "name": "guards" }');
  for (const [name, body] of Object.entries(tests))
    writeFileSync(
      join(dir, "scripts", `${name}.test.ts`),
      `import { expect, test } from "bun:test";
import { appendFileSync, existsSync, writeFileSync } from "node:fs";
${body}`,
    );
  for (const args of [
    ["init", "-q"],
    ["add", "."],
  ])
    expect(Bun.spawnSync(["git", ...args], { cwd: dir }).exitCode).toBe(0);
  return dir;
}

/** The test the quarantine list below sets aside: it fails, and its retry fails too. */
const SET_ASIDE = `test("set aside", () => {
  expect(1).toBe(2);
});`;

/** guards.yml's step, in that repository: the guards under the flaky-test rules. */
function guards(dir: string) {
  const list = join(dir, "flaky-tests-quarantine.json");
  writeFileSync(
    list,
    JSON.stringify({
      tests: {
        "set aside": { number: 1, url: "https://example.com/1", dry: 0 },
      },
    }),
  );
  const { GITHUB_STEP_SUMMARY: _summary, ...env } = process.env;
  const done = Bun.spawnSync(
    [
      "bun",
      join(ROOT, "scripts/flaky-tests.ts"),
      "run",
      "--",
      "bun",
      join(dir, "scripts/guards-on-tip.ts"),
      "run",
      "--retry=1",
    ],
    {
      cwd: dir,
      env: { ...env, PARALLEL: "2", FLAKY_TESTS_QUARANTINE: list },
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  return {
    exitCode: done.exitCode,
    said: `${done.stdout.toString()}${done.stderr.toString()}`,
  };
}

describe("the guards' bun processes", () => {
  test("one runs a few files at most, so what a file leaves in memory goes with it", () => {
    const files = FILES_A_PROCESS * 2 + 3;
    const dir = repository(
      Object.fromEntries(
        Array.from({ length: files }, (_, i) => [
          `g${i}`,
          `test("g${i}", () => appendFileSync("ran-" + process.pid, "g${i}\\n"));`,
        ]),
      ),
    );
    const run = guards(dir);
    expect(run.said).toContain(`${files} pass`);
    expect(run.exitCode).toBe(0);
    const ran = readdirSync(dir)
      .filter((name) => name.startsWith("ran-"))
      .map((name) => readFileSync(join(dir, name), "utf8").trim().split("\n"));
    expect(ran.flat()).toHaveLength(files);
    expect(Math.max(...ran.map((names) => names.length))).toBeLessThanOrEqual(
      FILES_A_PROCESS,
    );
  });

  test("a failed batch that printed a lot is read to its end, so a test set aside does not fail it", () => {
    const dir = repository({
      a: `test("loud", () => {
  for (let i = 0; i < 20_000; i++) console.error("x".repeat(99));
});`,
      b: SET_ASIDE,
    });
    const run = guards(dir);
    expect(run.said).not.toContain("did not reach its closing counts");
    expect(run.said).toContain("1 fail");
    expect(run.exitCode).toBe(0);
  });

  test("one killed before its closing counts runs its files again, in a new process", () => {
    const dir = repository({
      a: `test("killed once", () => {
  if (existsSync("a-ran")) return;
  writeFileSync("a-ran", "");
  process.kill(process.pid, "SIGKILL");
});`,
      b: `test("beside it", () => appendFileSync("b-ran", "b\\n"));`,
    });
    const run = guards(dir);
    expect(run.said).toContain("::warning title=Guards run again::");
    expect(run.said).toContain("2 pass");
    expect(readFileSync(join(dir, "b-ran"), "utf8")).toBe("b\n");
    expect(run.exitCode).toBe(0);
  });

  test("one killed every time fails the run by name, though another batch's failure is set aside", () => {
    const quiet = Object.fromEntries(
      Array.from({ length: FILES_A_PROCESS }, (_, i) => [
        `g${i}`,
        `test("g${i}", () => {});`,
      ]),
    );
    const dir = repository({
      ...quiet,
      // In the other batch than z's.
      g1: SET_ASIDE,
      z: `test("killed", () => process.kill(process.pid, "SIGKILL"));`,
    });
    const run = guards(dir);
    expect(run.said).toMatch(
      /::error title=Guards stopped on main's tip::bun ended by SIGKILL before its closing counts .*scripts\/z\.test\.ts/,
    );
    expect(run.exitCode).not.toBe(0);
  });
});

describe("a script that passes on a test run's output, then exits", () => {
  // The reader starts once the run is over, so the pipe is full, with most of the output still to be
  // taken, when the script comes to exit: what process.exit() would drop.
  for (const script of ["flaky-tests.ts", "date-bomb.ts"])
    test(`${script} loses none of it`, () => {
      const dir = realpathSync(mkdtempSync(join(tmpdir(), "guards-written-")));
      made.push(dir);
      const loud = join(dir, "loud.ts");
      writeFileSync(
        loud,
        `import { openSync, writeSync } from "node:fs";
for (let i = 0; i < 20_000; i++) writeSync(2, "x".repeat(99) + "\\n");
writeSync(2, "the end of the run\\n");
writeSync(openSync("over", "w"), "");
process.exitCode = 3;`,
      );
      const library = join(dir, "empty.so");
      writeFileSync(library, "");
      const run =
        script === "date-bomb.ts" ? ["--days", "0", "--label", "loud"] : [];
      const done = Bun.spawnSync(
        [
          "bash",
          "-o",
          "pipefail",
          "-c",
          '"$@" 2>&1 | { until [ -e over ]; do sleep 0.1; done; cat; }',
          "bash",
          "bun",
          join(ROOT, "scripts", script),
          "run",
          ...run,
          "--",
          "bun",
          loud,
        ],
        {
          cwd: dir,
          // A date-bomb leg finds its clock library built, and an empty one moves no clock.
          env: { ...process.env, DATE_BOMB_LIB: library },
          stdout: "pipe",
          stderr: "pipe",
        },
      );
      expect(done.stdout.toString()).toContain("the end of the run");
      expect(done.exitCode).toBe(3);
    });
});
