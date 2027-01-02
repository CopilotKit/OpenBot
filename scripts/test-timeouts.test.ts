/**
 * Every test file that starts real processes says how long its tests may take
 * (scripts/test-timeouts.ts): bun's default of 5 seconds a test is sized for work in one process,
 * and a busy runner tipped scripts/ci-fast-path.test.ts over it at 5,003 ms.
 */
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { allTimeoutProblems, timeoutProblems } from "./test-timeouts";

// It runs git and parses every test file in the tree (3.6 s on a laptop): its own rule applies.
setDefaultTimeout(30_000);

const dir = mkdtempSync(join(tmpdir(), "openbot-test-timeouts-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let n = 0;
/** A test file with this text, checked as the tree's are. */
const check = (text: string, helper?: string) => {
  n += 1;
  if (helper) writeFileSync(join(dir, `helper-${n}.ts`), helper);
  const path = join(dir, `case-${n}.test.ts`);
  writeFileSync(path, text.replaceAll("./helper", `./helper-${n}`));
  const problems = timeoutProblems(path);
  return problems.length ? problems.join("\n") : undefined;
};

describe("a test file that starts processes sets its tests' time", () => {
  test("this repository's test files all do", () => {
    expect(allTimeoutProblems()).toEqual([]);
  }, 60_000);

  // Another repository imports this file from its pinned OpenBot submodule and hands it its own test
  // files (scripts/test-timeouts.ts, at the top): a file outside this tree is checked, and named.
  test("another repository's test files, handed to it by path, are checked as this tree's are", () => {
    const other = mkdtempSync(join(tmpdir(), "openbot-test-timeouts-other-"));
    try {
      const bad = join(other, "slow.test.ts");
      writeFileSync(
        bad,
        `import { expect, test } from "bun:test";
test("lists", () => {
  expect(Bun.spawnSync(["git", "ls-files"]).exitCode).toBe(0);
});`,
      );
      const good = join(other, "plain.test.ts");
      writeFileSync(
        good,
        `import { expect, test } from "bun:test";
test("adds", () => expect(1 + 1).toBe(2));`,
      );
      const problems = allTimeoutProblems([bad, good]);
      expect(problems).toHaveLength(1);
      expect(problems[0]).toContain("slow.test.ts:");
      expect(problems[0]).toContain("1 test(s) (line 2)");
    } finally {
      rmSync(other, { recursive: true, force: true });
    }
  });

  test("one that runs git on the 5-second default fails, and names its tests", () => {
    const why = check(`import { expect, test } from "bun:test";
test("lists", () => {
  expect(Bun.spawnSync(["git", "ls-files"]).exitCode).toBe(0);
});`);
    expect(why).toContain("1 test(s) (line 2)");
    // It says exactly what to add.
    expect(why).toContain("setDefaultTimeout(15_000);");
    expect(why).toContain('import from "bun:test"');
  });

  test("setDefaultTimeout at its top, or a timeout on every test, passes", () => {
    expect(
      check(`import { execFileSync } from "node:child_process";
import { setDefaultTimeout, test } from "bun:test";
setDefaultTimeout(30_000);
test("runs", () => { execFileSync("git", ["status"]); });`),
    ).toBeUndefined();
    expect(
      check(`import { spawnSync } from "node:child_process";
import { test } from "bun:test";
test("runs", () => { spawnSync("git", ["status"]); }, 30_000);
test.each([1])("runs %d", () => { spawnSync("git", ["status"]); }, { timeout: 30_000 });`),
    ).toBeUndefined();
  });

  test("every untimed test is named, never the first five and '...', and every file, sorted", () => {
    const seven = Array.from(
      { length: 7 },
      (_, i) => `test("runs ${i}", () => { Bun.spawnSync(["true"]); });`,
    ).join("\n");
    const other = mkdtempSync(join(tmpdir(), "openbot-test-timeouts-every-"));
    try {
      const write = (name: string) => {
        const path = join(other, name);
        writeFileSync(path, `import { test } from "bun:test";\n${seven}`);
        return path;
      };
      // Handed in the wrong order: the list comes back sorted.
      const problems = allTimeoutProblems([
        write("z.test.ts"),
        write("a.test.ts"),
      ]);
      expect(problems).toHaveLength(2);
      expect(problems[0]).toContain("a.test.ts:");
      expect(problems[1]).toContain("z.test.ts:");
      for (const problem of problems)
        expect(problem).toContain("7 test(s) (lines 2, 3, 4, 5, 6, 7, 8)");
    } finally {
      rmSync(other, { recursive: true, force: true });
    }
  });

  test("one test without a timeout among timed ones still fails", () => {
    expect(
      check(`import * as cp from "node:child_process";
import { test } from "bun:test";
test("timed", () => { cp.execSync("git status"); }, 30_000);
test("not", () => { cp.execSync("git status"); });`),
    ).toContain("1 test(s) (line 4)");
  });

  test("a process started in a helper module the test imports counts", () => {
    expect(
      check(
        `import { test } from "bun:test";
import { run } from "./helper";
test("runs", () => { run(); });`,
        `import { $ } from "bun";
export const run = () => $\`git status\`;`,
      ),
    ).toContain("starts a process");
  });

  test("a test that launches a browser counts as starting a process", () => {
    expect(
      check(`import { test } from "bun:test";
import { chromium } from "playwright";
test("opens", async () => { const b = await chromium.launch(); await b.close(); });`),
    ).toContain("1 test(s)");
    expect(
      check(`import { beforeAll, setDefaultTimeout, test } from "bun:test";
import { chromium } from "playwright";
setDefaultTimeout(60_000);
test("opens", async () => { const b = await chromium.launch(); await b.close(); });`),
    ).toBeUndefined();
  });

  test("a test that launches a browser gets at least Playwright's 30 s, however it sets it", () => {
    const launches = `import { chromium } from "playwright";
test("opens", async () => { const b = await chromium.launch(); await b.close(); }`;
    expect(
      check(`import { setDefaultTimeout, test } from "bun:test";
setDefaultTimeout(15_000);
${launches});`),
    ).toContain("Change it to setDefaultTimeout(30_000);");
    expect(
      check(`import { test } from "bun:test";
const SHORT = 10 * 1000;
${launches}, SHORT);`),
    ).toContain("less than 30000");
    expect(
      check(`import { setDefaultTimeout, test } from "bun:test";
const MINUTE = 60_000;
setDefaultTimeout(MINUTE / 2 + 0);
${launches});`),
    ).toBeUndefined();
    // Through a helper the test imports, as a page-rendering helper would launch.
    expect(
      check(
        `import { setDefaultTimeout, test } from "bun:test";
import { open } from "./helper";
setDefaultTimeout(15_000);
test("renders", async () => { await open(); });`,
        `import { chromium } from "playwright-core";
export const open = () => chromium.launch();`,
      ),
    ).toContain("launches a browser");
  });

  test("a launch given less than Playwright's own 180 s to start fails, wherever it is", () => {
    expect(
      check(
        `import { beforeAll, setDefaultTimeout, test } from "bun:test";
import { open } from "./helper";
setDefaultTimeout(60_000);
test("renders", async () => { await open(); });`,
        `import { chromium } from "playwright";
export const open = () => chromium.launch({ headless: true, timeout: 5_000 });`,
      ),
    ).toContain("given 5000 ms to start");
    // Its advice is the one that works on bun 1.4.3: a shared browser at the file's top level,
    // never "launch once in beforeAll", where any test's timeout kills it (the test below).
    const advice = check(
      `import { setDefaultTimeout, test } from "bun:test";
import { chromium } from "playwright";
setDefaultTimeout(60_000);
test("opens", async () => { await chromium.launch({ timeout: 5_000 }); });`,
    );
    expect(advice).toContain("at the file's top level");
    expect(advice).not.toMatch(/launch once in beforeAll/i);
    expect(
      check(`import { setDefaultTimeout, test } from "bun:test";
import { chromium } from "playwright";
setDefaultTimeout(60_000);
test("opens", async () => { await chromium.launch({ timeout: 0 }); await chromium.launch({ timeout: 3 * 60_000 }); });`),
    ).toBeUndefined();
  });

  test("a regular expression's exec and a setTimeout's delay are neither a process nor a timeout", () => {
    expect(
      check(`import { expect, test } from "bun:test";
test("matches", () => { expect(/a/.exec("a")).toBeTruthy(); setTimeout(() => {}, 100); });`),
    ).toBeUndefined();
    expect(
      check(`import { test } from "bun:test";
test("runs", () => { setTimeout(() => {}, 100); Bun.spawnSync(["true"]); });`),
    ).toContain("1 test(s)");
  });

  // Two guards in another repository each read its ~1,850 server test files and went past 5 s once
  // its CI ran test files side by side (11 Dec 2026): reading a tree is held to the rule too.
  test("one that reads a directory tree on the 5-second default fails, and says what to add", () => {
    const why = check(`import { expect, test } from "bun:test";
import { readdirSync } from "node:fs";
test("walks", () => {
  expect(readdirSync(".", { recursive: true }).length).toBeGreaterThan(0);
});`);
    expect(why).toContain("reads a directory tree");
    expect(why).toContain("1 test(s) (line 3)");
    expect(why).toContain("setDefaultTimeout(15_000);");
    // Every way of reading one: a namespace, fs.promises, a glob from node:fs, and Bun's Glob.
    for (const reads of [
      `import * as fs from "node:fs";\ntest("walks", () => { fs.readdirSync("."); });`,
      `import fs from "fs";\ntest("walks", async () => { await fs.promises.readdir("."); });`,
      `import { opendir } from "node:fs/promises";\ntest("walks", async () => { await opendir("."); });`,
      `import { globSync } from "node:fs";\ntest("walks", () => { globSync("**/*.ts"); });`,
      `test("walks", () => { [...new Bun.Glob("**/*.ts").scanSync(".")]; });`,
      `import { Glob } from "bun";\ntest("walks", () => { [...new Glob("**/*.ts").scanSync(".")]; });`,
    ])
      expect(check(`import { test } from "bun:test";\n${reads}`)).toContain(
        "reads a directory tree",
      );
  });

  test("a tree read in a test helper counts, and setDefaultTimeout or a timeout on each test passes", () => {
    const helper = `import { readdirSync } from "node:fs";
export const every = (dir: string) => readdirSync(dir, { recursive: true });`;
    expect(
      check(
        `import { test } from "bun:test";
import { every } from "./helper";
test("walks", () => { every("."); });`,
        helper,
      ),
    ).toContain("reads a directory tree");
    expect(
      check(
        `import { setDefaultTimeout, test } from "bun:test";
import { every } from "./helper";
setDefaultTimeout(15_000);
test("walks", () => { every("."); });`,
        helper,
      ),
    ).toBeUndefined();
    expect(
      check(`import { test } from "bun:test";
import { readdirSync } from "node:fs";
test("walks", () => { readdirSync("."); }, 15_000);`),
    ).toBeUndefined();
  });

  test("product code under src that lists a folder at run time is not the test reading a tree", () => {
    // The product's own listing (a skills folder, a migrations folder) is what is under test, not
    // a read of the repository; a test importing it is held to the rule only if it starts a process.
    const product = join(dir, "src");
    mkdirSync(product, { recursive: true });
    writeFileSync(
      join(product, "skills.ts"),
      `import { readdirSync } from "node:fs";
export const skills = (dir: string) => readdirSync(dir);`,
    );
    expect(
      check(`import { expect, test } from "bun:test";
import { skills } from "./src/skills";
test("lists", () => { expect(skills(".")).toBeDefined(); });`),
    ).toBeUndefined();
  });

  test("skipped tests and another runner's tests are left alone", () => {
    expect(
      check(`import { test } from "bun:test";
test.skip("later", () => { Bun.spawnSync(["true"]); });`),
    ).toBeUndefined();
    expect(
      check(`import { test } from "vitest";
test("runs", () => { Bun.spawnSync(["true"]); });`),
    ).toBeUndefined();
  });
});

/*
 * What the rule says about a shared browser, checked against the bun that runs this file: a real
 * `bun test` on a file that starts a child each way, lets an unrelated test time out, and reports
 * which children still run. When bun stops killing beforeAll's children on another test's timeout
 * (https://github.com/oven-sh/bun/issues/46373), the beforeAll case here fails, and the rule's
 * advice to keep shared children out of beforeAll can be relaxed.
 */
describe("a child several tests share, when an unrelated test in the file times out", () => {
  const FIXTURE = `import { afterAll, beforeAll, test } from "bun:test";
import { spawn } from "node:child_process";
const state = (child) => child.signalCode ?? (child.exitCode === null ? "running" : "exited");
// At the file's top level: Bun.spawn, and node:child_process, which is how Playwright launches.
const topLevel = Bun.spawn(["sleep", "60"]);
const topLevelNode = spawn("sleep", ["60"]);
let inBeforeAll;
beforeAll(() => { inBeforeAll = Bun.spawn(["sleep", "60"]); });
afterAll(() => { for (const child of [topLevel, topLevelNode, inBeforeAll]) child?.kill(); });
test("an unrelated test runs past its timeout", async () => { await Bun.sleep(1_000); }, 50);
test("who still runs", async () => {
  await Bun.sleep(300);
  console.log("STATES " + JSON.stringify({ topLevel: state(topLevel), topLevelNode: state(topLevelNode), inBeforeAll: state(inBeforeAll) }));
});
`;
  let ran:
    | Promise<{ output: string; states: Record<string, string> }>
    | undefined;
  const run = () => {
    ran ??= (async () => {
      const at = mkdtempSync(join(dir, "reap-"));
      const file = join(at, "reap.test.ts");
      writeFileSync(file, FIXTURE);
      // Into files, not pipes: a child the fixture failed to stop would hold a pipe open.
      const out = join(at, "out.txt");
      const child = Bun.spawn([process.execPath, "test", file], {
        cwd: at,
        stdout: Bun.file(out),
        stderr: Bun.file(join(at, "err.txt")),
        env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: "0" },
      });
      await child.exited;
      const output =
        readFileSync(out, "utf8") + readFileSync(join(at, "err.txt"), "utf8");
      const line = output.split("\n").find((l) => l.startsWith("STATES "));
      return { output, states: JSON.parse(line?.slice(7) ?? "{}") };
    })();
    return ran;
  };

  test("started at the file's top level, it keeps running", async () => {
    const { output, states } = await run();
    // The timeout happened and bun's clean-up ran: this is the case, not a quiet run.
    expect(output).toContain("(fail) an unrelated test runs past its timeout");
    expect(output).toContain("dangling process");
    expect(states.topLevel).toBe("running");
    expect(states.topLevelNode).toBe("running");
  });

  test("started in beforeAll, it is killed with the timed-out test, on the bun CI runs", async () => {
    const { states } = await run();
    expect(states.inBeforeAll).toBe("SIGTERM");
  });
});
