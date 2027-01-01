import { expect, test } from "bun:test";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

/**
 * EVERY MODULE A TEST FILE REPLACES IS PUT BACK WHEN THAT FILE ENDS.
 *
 * `mock.module` replaces a module for the whole process and bun does not take it back, so in a plain
 * `bun test`, where every file runs in one process, a replacement one file made stood in every file
 * after it. bot-route-default-agent.test.tsx's stand-in for `@copilotkit/react-core/v2` failed about
 * eighty later files that passed alone (held-file-refused, help-handback, failed-send-attachments,
 * connection-lost-conversation among them). CI's shards give each file a global of its own
 * (scripts/test-ci.ts), so only a run in one process shows it.
 *
 * So a file here replaces a module only through `mockModuleForThisFile` (./module-mock.ts), called
 * from the test file itself, and these hold it to that: the first reads every file, the second runs
 * two files in one process and checks the second finds the modules as the first found them.
 */

const TESTS = import.meta.dir;

/** Where `mock.module` itself may be called, and why. */
const MAY_CALL_MOCK_MODULE: Record<string, string> = {
  "preload.ts":
    "the stand-ins every file gets, put in place once for the whole process on purpose",
  "module-mock.ts": "the helper itself",
  "code-highlighting-lazy.probe.tsx":
    "run alone in a process of its own by code-highlighting-lazy.test.ts, to count a module's loads",
};

async function sourceFiles(dir: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...(await sourceFiles(path)));
    else if (/\.(ts|tsx)$/.test(entry.name)) found.push(path);
  }
  return found;
}

/** The file's code without its comments, so a comment that names `mock.module` is not a call. */
function withoutComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

test("no test file replaces a module except through mockModuleForThisFile, called from the test file itself", async () => {
  const callsMockModule: string[] = [];
  const replacesOnImport: string[] = [];
  for (const path of await sourceFiles(TESTS)) {
    const name = relative(TESTS, path);
    const code = withoutComments(await readFile(path, "utf8"));
    if (/\bmock\.module\(/.test(code) && !(name in MAY_CALL_MOCK_MODULE))
      callsMockModule.push(name);
    // A fixture or helper that replaces a module when it is imported does it for the first file
    // that imports it only: a module is evaluated once per process.
    const isTestFile = /\.(test|probe)\.tsx?$/.test(name);
    if (
      !isTestFile &&
      name !== "module-mock.ts" &&
      /^await mockModuleForThisFile\(/m.test(code)
    )
      replacesOnImport.push(name);
  }
  expect(callsMockModule).toEqual([]);
  expect(replacesOnImport).toEqual([]);
}, 15_000);

test("a module one file replaced is back as it was for the next file in the same process", async () => {
  const dir = await mkdtemp(join(tmpdir(), "module-mocks-put-back-"));
  const log = join(dir, "probe.log");
  try {
    const env: Record<string, string | undefined> = { ...process.env };
    // A CI shard's own settings, which the run in one process must not take on.
    for (const name of ["TEST_SHARD", "TEST_COUNT_DIR", "TEST_SEED"])
      delete env[name];
    const probe = Bun.spawn({
      // In this order, in one process, as a plain `bun test` runs files.
      cmd: [
        process.execPath,
        "test",
        "./tests/module-mock-first.probe.ts",
        "./tests/module-mock-second.probe.ts",
      ],
      cwd: join(TESTS, ".."),
      env,
      stdout: "ignore",
      // Bun writes a test run's results to stderr.
      stderr: Bun.file(log),
    });
    const exitCode = await probe.exited;
    const output = await readFile(log, "utf8");
    const failed = output
      .split("\n")
      .filter((line) => line.startsWith("(fail)"));
    expect(failed).toEqual([]);
    expect(output).toContain("3 pass");
    expect(exitCode).toBe(0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 60_000);
