import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseBunOutput, readableBunEnv } from "./flaky-tests";
import { testFiles } from "./test-timeouts";
import { runLimit, waitProblems } from "./test-waits";

// It starts bun and git, and parses every test file (scripts/test-timeouts.ts).
setDefaultTimeout(120_000);

const ROOT = join(import.meta.dir, "..");
const folder = mkdtempSync(join(tmpdir(), "test-waits-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

function file(name: string, text: string): string {
  const path = join(folder, name);
  writeFileSync(path, text);
  return path;
}

describe("a wait as long as its test's limit", () => {
  test("is named by file and line, whichever limit the test runs under", () => {
    const path = file(
      "waits.probe.tsx",
      `import { beforeEach, test } from "bun:test";
import { screen, waitFor } from "@testing-library/react";
const LONG = 3 * 5_000;
async function drawn() {
  await screen.findByText("a", {}, { timeout: LONG });
}
beforeEach(async () => {
  await waitFor(() => {}, { timeout: 2_000 });
}, 2_000);
test("the run's limit, in a helper", async () => {
  await drawn();
});
test("its own limit", async () => {
  await waitFor(() => {}, { timeout: 3000 });
}, 3000);
test("its own limit, as an option", async () => {
  await waitFor(() => {}, { timeout: 3000 });
}, { timeout: 2000 });
test("shorter than its limit", async () => {
  await waitFor(() => {}, { timeout: 14_999 });
});
test("long enough a limit", async () => {
  await drawn();
}, 30_000);
`,
    );
    const at = waitProblems(path, 15_000).map((problem) =>
      Number(/waits\.probe\.tsx:(\d+): /.exec(problem)?.[1]),
    );
    expect(at).toEqual([8, 5, 14, 17]);
  });

  test("is measured against its file's setDefaultTimeout", () => {
    const wait = `test("a", async () => { await waitFor(() => {}, { timeout: 5_000 }); });`;
    const five = `import { setDefaultTimeout, test } from "bun:test";\nsetDefaultTimeout(5_000);\n${wait}\n`;
    expect(waitProblems(file("five.probe.tsx", five), 15_000)).toHaveLength(1);
    expect(
      waitProblems(
        file("ten.probe.tsx", five.replace("(5_000)", "(10_000)")),
        5_000,
      ),
    ).toEqual([]);
  });

  test("is nowhere in this repository", () => {
    const limit = runLimit();
    expect(testFiles().flatMap((path) => waitProblems(path, limit))).toEqual(
      [],
    );
  });
});

describe("the limit of a unit or page test", () => {
  test("is set in package.json's test script, which the shards, the changed tests and a laptop run", () => {
    expect(runLimit()).toBe(15_000);
    for (const script of ["test-ci.ts", "ci-run-tests.ts"]) {
      const text = readFileSync(join(ROOT, "scripts", script), "utf8");
      expect(text).toMatch(/"bun",\s*"run",\s*"test"/);
    }
  });
});

test("a page test cut off in a wait leaves its retry, and the tests after it, alone", async () => {
  const from = (specifier: string) =>
    JSON.stringify(Bun.resolveSync(specifier, join(ROOT, "app")));
  const path = file(
    "cut-off.probe.tsx",
    `import { afterAll, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from ${from("@happy-dom/global-registrator")};
import { waitFor } from ${from("@testing-library/react")};
beforeAll(() => GlobalRegistrator.register());
afterAll(() => GlobalRegistrator.unregister());
let goes = 0;
test("cut off once", async () => {
  const go = ++goes;
  // The first go is cut off at 1 s. Its wait gives up at 1.5 s, in the middle of the second.
  if (go === 1)
    await waitFor(() => { throw new Error("the first go's wait"); }, { timeout: 1_500 });
  await Bun.sleep(800);
}, 1_000);
// Cut off on both goes: the second's wait gives up during the next test.
test("cut off twice", async () => {
  await waitFor(() => { throw new Error("a wait of a test that is over"); }, { timeout: 1_500 });
}, 1_000);
test("the next", async () => {
  await Bun.sleep(900);
  expect(goes).toBe(2);
});
`,
  );
  const proc = Bun.spawn(["bun", "test", "--retry=1", path], {
    cwd: ROOT,
    env: readableBunEnv(),
    stdout: "ignore",
    stderr: "pipe",
  });
  const said = await new Response(proc.stderr).text();
  const run = parseBunOutput(said);
  expect(
    run.tests.map(({ name, status, attempt }) => ({ name, status, attempt })),
  ).toEqual([
    { name: "cut off once", status: "pass", attempt: 2 },
    { name: "cut off twice", status: "fail", attempt: 2 },
    { name: "the next", status: "pass", attempt: 1 },
  ]);
  // Nothing landed between tests, and the failure says what it was: the test's time.
  expect(run.counts.error).toBeUndefined();
  expect(said).toContain("timed out after 1000ms");
});
