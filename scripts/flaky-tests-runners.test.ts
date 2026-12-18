import {
  afterAll,
  beforeAll,
  describe,
  expect,
  test,
  setDefaultTimeout,
} from "bun:test";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compareGoVersions, goDirective } from "./go-pins";
import {
  cargoRerun,
  goReruns,
  parseGoJson,
  parseLibtest,
  parseNote,
  readableBunEnv,
} from "./flaky-tests";
import { plan } from "./flaky-tests-watch";

// It starts real processes (scripts/test-timeouts.ts): 5x its slowest test (29 ms on a laptop), at least 15 s, not bun's default 5 s.
setDefaultTimeout(15_000);

/**
 * The runners with no bun under them, through scripts/flaky-tests.ts as CI runs them:
 *
 * - cargo test (`--rerun cargo`, desktop-build.yml and desktop.yml) and go test (`--rerun go`, the
 *   1Password helper): the tests that failed, and only they, run once more by name;
 * - pytest with `--reruns 1` (pytest-rerunfailures, `--junit`, the python harnesses).
 *
 * For each: a test that fails and then passes passes the step and is noted as flaky; a test set
 * aside that fails does not fail the step; any other failure does; and the watch opens one issue
 * for the flaky test.
 *
 * Real runs of the fixtures in scripts/flaky-tests.fixtures where the runner is installed (cargo is
 * on GitHub's runner images; go is the pinned Go each job installs, scripts/go-pins.test.ts, never
 * the image's; FLAKY_TESTS_PYTHON or python3 with pytest-rerunfailures).
 * pytest falls back to the reports real runs wrote (scripts/flaky-tests.fixtures/junit). Where
 * FLAKY_TESTS_REQUIRE names a runner (desktop-build.yml's macOS job names go), its absence fails.
 */

const ROOT = join(import.meta.dir, "..");
const FIXTURES = join(ROOT, "scripts/flaky-tests.fixtures");
const PYTEST_FILE = "scripts/flaky-tests.fixtures/pytest/test_flaky_fixture.py";
const REQUIRED = (process.env.FLAKY_TESTS_REQUIRE ?? "").split(",");

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "flaky-tests-runners-"));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function has(command: string[]): boolean {
  try {
    return (
      Bun.spawnSync(command, { stdout: "ignore", stderr: "ignore" })
        .exitCode === 0
    );
  } catch {
    return false;
  }
}
const python = process.env.FLAKY_TESTS_PYTHON || "python3";

/**
 * Go runs the fixture with GOTOOLCHAIN=local: the Go on the PATH, or nothing. With Go's default
 * (auto), a Go older than the fixture's `go` line downloads the newer toolchain from Go's module
 * proxy on every run (https://go.dev/doc/toolchain), and on 17 Dec 2026 that download failed the
 * guards check on pull request after pull request, with exit code 1 and nothing said. A job pins its
 * Go instead (scripts/go-pins.test.ts), and a Go older than the fixture asks for fails by name.
 */
const GO_ENV = { GOTOOLCHAIN: "local" };
const GO_FIXTURE_MOD = "scripts/flaky-tests.fixtures/gotest/go.mod";
const goWants = goDirective(readFileSync(join(ROOT, GO_FIXTURE_MOD), "utf8"));
const goHere = localGoVersion();
/** Why the Go here cannot run the fixture, or null when it can (or there is none). */
const goGap =
  goHere && goWants && compareGoVersions(goHere, goWants) < 0
    ? `go ${goHere} on the PATH is older than the go ${goWants} that ${GO_FIXTURE_MOD} asks for, and with GOTOOLCHAIN=local it fetches no newer one: install the pinned Go in this job (.github/actions/cached-tool, name go; scripts/go-pins.test.ts)`
    : null;

/** The version of the Go on the PATH, as itself, without switching to another toolchain. */
function localGoVersion(): string | null {
  try {
    const run = Bun.spawnSync(["go", "env", "GOVERSION"], {
      cwd: tmpdir(),
      env: { ...process.env, ...GO_ENV },
      stdout: "pipe",
      stderr: "ignore",
    });
    if (run.exitCode !== 0) return null;
    return run.stdout.toString().trim().replace(/^go/, "") || null;
  } catch {
    return null;
  }
}

const HERE = {
  cargo: has(["cargo", "--version"]),
  // A Go too old for the fixture is not one that can run it: it fails by name where the job needs
  // go (FLAKY_TESTS_REQUIRE), and is passed over elsewhere, as a missing one is.
  go: goHere !== null && goGap === null,
  pytest: has([python, "-c", "import pytest_rerunfailures"]),
};

type Prepared = { cwd: string; args: string[] };
type Runner = {
  name: "cargo" | "go" | "pytest";
  /** How it runs here: for real, from a real run's report, or not at all. */
  how: "real" | "recorded" | "absent";
  flaky: string;
  broken: string;
  /** The wrapper's arguments and the command, for `flaky` or `flaky,broken`. */
  prepare: (which: string) => Prepared;
};

const RUNNERS: Runner[] = [
  {
    name: "cargo",
    how: HERE.cargo ? "real" : "absent",
    flaky: "tests::fails_once_then_passes",
    broken: "tests::always_fails",
    prepare: () => {
      const crate = join(dir, `crate-${crypto.randomUUID()}`);
      cpSync(join(FIXTURES, "cargo"), crate, { recursive: true });
      return {
        cwd: crate,
        args: [
          "--root",
          "scripts/flaky-tests.fixtures/cargo",
          "--rerun",
          "cargo",
          "--",
          "cargo",
          "test",
          "--offline",
          "--no-fail-fast",
          "--lib",
        ],
      };
    },
  },
  {
    name: "go",
    how: HERE.go ? "real" : "absent",
    flaky: "example.com/flakytestsfixture TestFailsOnceThenPasses",
    broken: "example.com/flakytestsfixture TestAlwaysFails",
    prepare: () => {
      const module = join(dir, `module-${crypto.randomUUID()}`);
      cpSync(join(FIXTURES, "gotest"), module, { recursive: true });
      return {
        cwd: module,
        args: [
          "--root",
          "scripts/flaky-tests.fixtures/gotest",
          "--rerun",
          "go",
          "--",
          "go",
          "test",
          "-count=1",
          "./...",
        ],
      };
    },
  },
  {
    name: "pytest",
    how: HERE.pytest ? "real" : "recorded",
    flaky: `${PYTEST_FILE}::test_fails_once_then_passes`,
    broken: `${PYTEST_FILE}::test_always_fails`,
    prepare: (which) => {
      const junit = join(dir, `pytest-${crypto.randomUUID()}.xml`);
      if (!HERE.pytest) {
        const report = join(
          FIXTURES,
          "junit",
          `pytest-${which.replace(",", "-")}.xml`,
        );
        return {
          cwd: ROOT,
          args: [
            "--junit",
            junit,
            "--",
            "sh",
            "-c",
            `cp '${report}' '${junit}'; exit ${which.includes("broken") ? 1 : 0}`,
          ],
        };
      }
      return {
        cwd: ROOT,
        args: [
          "--junit",
          junit,
          "--",
          python,
          "-m",
          "pytest",
          "scripts/flaky-tests.fixtures/pytest",
          "-q",
          "-p",
          "no:cacheprovider",
          "-k",
          which.includes("broken") ? "fails" : "not always_fails",
          "--reruns",
          "1",
          "-o",
          "junit_family=xunit1",
          "--junitxml",
          junit,
        ],
      };
    },
  },
];

async function wrapped(runner: Runner, which: string, setAside: string[] = []) {
  const { cwd, args } = runner.prepare(which);
  const mark = join(dir, `mark-${crypto.randomUUID()}`);
  mkdirSync(mark);
  const list = join(dir, `list-${crypto.randomUUID()}.json`);
  writeFileSync(
    list,
    JSON.stringify({
      tests: Object.fromEntries(
        setAside.map((name, i) => [
          name,
          // As the quarantine step writes a test that also passes: no run without a pass yet.
          {
            number: 100 + i,
            url: `https://github.com/o/r/issues/${100 + i}`,
            dry: 0,
          },
        ]),
      ),
    }),
  );
  const env: Record<string, string | undefined> = {
    ...readableBunEnv(),
    ...(runner.name === "go" ? GO_ENV : {}),
    FIXTURE_CASE: which,
    FLAKY_FIXTURE_DIR: mark,
    FLAKY_TESTS_QUARANTINE: list,
  };
  delete env.GITHUB_STEP_SUMMARY;
  const proc = Bun.spawn(
    ["bun", join(ROOT, "scripts/flaky-tests.ts"), "run", ...args],
    { cwd, env, stdout: "pipe", stderr: "pipe" },
  );
  const [stdout, stderr] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  const exitCode = await proc.exited;
  const notes = stdout
    .split("\n")
    .filter((line) => line.startsWith("::notice title=Flaky tests::"))
    .flatMap((line) =>
      parseNote(
        decodeURIComponent(line.slice("::notice title=Flaky tests::".length)),
      ),
    )
    .map(({ outcome, name }) => ({ outcome, name }));
  // Every case here runs the fixture's flaky test, so a run that failed with no note ran no test:
  // the runner itself died (a toolchain it could not get, a build that broke). Say what it said,
  // rather than a bare exit code 1.
  if (exitCode !== 0 && notes.length === 0) {
    const said = `${stderr}\n${stdout}`
      .trim()
      .split("\n")
      .slice(-30)
      .join("\n");
    throw new Error(
      `${runner.name} ran no test under scripts/flaky-tests.ts (exit code ${exitCode}). It said:\n${said}`,
    );
  }
  return { exitCode, notes, stdout };
}

const byName = (a: { name: string }, b: { name: string }) =>
  a.name.localeCompare(b.name);

for (const runner of RUNNERS) {
  test(`${runner.name} is here when this job needs it`, () => {
    const needed = REQUIRED.includes(runner.name);
    expect({
      runner: runner.name,
      absent: runner.how === "absent" && needed,
      // A runner that is here but too old for its fixture, by name and version.
      tooOld: needed && runner.name === "go" ? goGap : null,
    }).toEqual({ runner: runner.name, absent: false, tooOld: null });
  });

  describe.skipIf(runner.how === "absent")(
    `${runner.name} under scripts/flaky-tests.ts (${runner.how === "real" ? "a real run" : "a real run's report"})`,
    () => {
      test("a test that fails and then passes on its rerun passes the step, noted as flaky", async () => {
        const run = await wrapped(runner, "flaky");
        expect({ exitCode: run.exitCode, notes: run.notes }).toEqual({
          exitCode: 0,
          notes: [{ outcome: "flaky", name: runner.flaky }],
        });
      }, 300_000);

      test("a test that fails on both goes fails the step", async () => {
        const run = await wrapped(runner, "flaky,broken");
        expect(run.exitCode).not.toBe(0);
        expect(run.stdout).toContain("1 failing test(s) are not set aside");
        expect(run.notes).toContainEqual({
          outcome: "flaky",
          name: runner.flaky,
        });
      }, 300_000);

      test("a test set aside that fails does not fail the step, and is noted", async () => {
        const run = await wrapped(runner, "flaky,broken", [runner.broken]);
        expect({
          exitCode: run.exitCode,
          notes: [...run.notes].sort(byName),
        }).toEqual({
          exitCode: 0,
          notes: [
            { outcome: "quarantined-failed" as const, name: runner.broken },
            { outcome: "flaky" as const, name: runner.flaky },
          ].sort(byName),
        });
      }, 300_000);

      test("the watch opens exactly one issue, for the flaky test", async () => {
        const run = await wrapped(runner, "flaky");
        const actions = plan(
          [],
          [
            {
              id: 1,
              url: "https://github.com/o/r/actions/runs/1",
              observations: run.notes.map((note) => ({ ...note, file: "" })),
            },
          ],
          new Map(),
          new Date("2026-12-10T00:00:00Z"),
        );
        expect(actions.map((a) => [a.kind, a.title])).toEqual([
          ["open", `Flaky test: ${runner.flaky}`],
        ]);
      }, 300_000);
    },
  );
}

describe("a rerun runs only the failed tests, in the same harness", () => {
  test("cargo test: by exact name, after the first run's own libtest arguments", () => {
    expect(
      cargoRerun(
        [
          "cargo",
          "test",
          "--locked",
          "--lib",
          "window_e2e",
          "--",
          "--ignored",
          "--nocapture",
        ],
        ["connected::window_e2e_tests::signs_in"],
      ),
    ).toEqual([
      "cargo",
      "test",
      "--locked",
      "--lib",
      "window_e2e",
      "--",
      "--ignored",
      "--nocapture",
      "--exact",
      "connected::window_e2e_tests::signs_in",
    ]);
  });

  test("go test: a package at a time, each failed test's top-level test exactly, the other flags kept", () => {
    expect(
      goReruns(
        ["go", "test", "-count", "1", "-run", "X", "./..."],
        [
          "example.com/a TestOne/sub",
          "example.com/a TestTwo",
          "example.com/b TestThree",
        ],
      ),
    ).toEqual([
      [
        "go",
        "test",
        "-json",
        "-count",
        "1",
        "-run",
        "^(TestOne|TestTwo)$",
        "example.com/a",
      ],
      [
        "go",
        "test",
        "-json",
        "-count",
        "1",
        "-run",
        "^(TestThree)$",
        "example.com/b",
      ],
    ]);
  });

  test("a binary or package that fails without naming a test is not a test's failure", () => {
    expect(
      parseLibtest(
        "test result: FAILED. 0 passed; 0 failed; 0 ignored\nerror: test failed, to rerun pass `--lib`\n",
      ).broken,
    ).toBe(true);
    expect(
      parseGoJson('{"Action":"fail","Package":"example.com/a","Elapsed":0.1}\n')
        .broken,
    ).toBe(true);
  });
});

test("a runner that writes no JUnit report (a build that does not compile) fails the step", async () => {
  const junit = join(dir, "never-written.xml");
  const proc = Bun.spawn(
    [
      "bun",
      join(ROOT, "scripts/flaky-tests.ts"),
      "run",
      "--junit",
      junit,
      "--",
      "sh",
      "-c",
      "exit 101",
    ],
    { cwd: ROOT, env: readableBunEnv(), stdout: "pipe", stderr: "pipe" },
  );
  const said = await new Response(proc.stdout).text();
  expect(await proc.exited).toBe(101);
  expect(said).toContain("wrote no JUnit report");
});
