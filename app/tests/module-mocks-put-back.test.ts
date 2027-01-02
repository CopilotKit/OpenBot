import { expect, test } from "bun:test";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import {
  linesOf,
  type Offence,
  offenceList,
} from "../../tests/support/offences";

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
 * two files in one process and checks the second finds the modules as the first found them. The
 * desktop's tests do the same through their own copy, desktop/src/moduleMock.ts (its release jobs
 * install only desktop/), proved in one process by desktop/src/moduleMock.test.ts; the first test
 * here reads them too.
 */

const TESTS = import.meta.dir;
const ROOT = join(TESTS, "..", "..");

/**
 * The folders whose tests a plain `bun test` walks into one process: the app's, and the desktop's
 * (its tests run from the root too, and from desktop/ with its own helper, desktop/src/moduleMock.ts).
 */
const TEST_FOLDERS = ["app/tests", "desktop/src", "desktop/workbench"];

/** The helpers themselves, from the repository root. */
const HELPERS = new Set([
  "app/tests/module-mock.ts",
  "desktop/src/moduleMock.ts",
]);

/** Where `mock.module` itself may be called, and why, from the repository root. */
const MAY_CALL_MOCK_MODULE: Record<string, string> = {
  "app/tests/preload.ts":
    "the stand-ins every file gets, put in place once for the whole process on purpose",
  "app/tests/module-mock.ts": "the helper itself",
  "desktop/src/moduleMock.ts": "the desktop's copy of the helper",
  "app/tests/code-highlighting-lazy.probe.tsx":
    "run alone in a process of its own by code-highlighting-lazy.test.ts, to count a module's loads",
};

async function sourceFiles(dir: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules") continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...(await sourceFiles(path)));
    else if (/\.(ts|tsx)$/.test(entry.name)) found.push(path);
  }
  return found;
}

/**
 * The file's code without its comments, so a comment that names `mock.module` is not a call. A
 * comment's line breaks stay, so a line found in what is left is the file's own line.
 */
function withoutComments(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ""))
    .replace(/^\s*\/\/.*$/gm, "");
}

/**
 * Every file that breaks either rule, with the line, both rules in one list: a file that breaks the
 * second is named in the same run as one that breaks the first.
 */
function replacements(files: { name: string; text: string }[]): Offence[] {
  const found: Offence[] = [];
  for (const { name, text } of files) {
    const code = withoutComments(text);
    if (!(name in MAY_CALL_MOCK_MODULE))
      for (const line of linesOf(code, /\bmock\.module\(/g))
        found.push({
          file: name,
          line,
          rule: "calls mock.module, which stays for every file after it: use mockModuleForThisFile from ./module-mock",
        });
    // A fixture or helper that replaces a module when it is imported does it for the first file
    // that imports it only: a module is evaluated once per process.
    const isTestFile = /\.(test|probe)\.tsx?$/.test(name);
    if (!isTestFile && !HELPERS.has(name))
      for (const line of linesOf(code, /^await mockModuleForThisFile\(/gm))
        found.push({
          file: name,
          line,
          rule: "replaces a module when it is imported, so only for the first file that imports it: call mockModuleForThisFile from the test file itself",
        });
  }
  return found;
}

test("no app or desktop test file replaces a module except through mockModuleForThisFile, called from the test file itself", async () => {
  const files = (
    await Promise.all(
      TEST_FOLDERS.map((folder) => sourceFiles(join(ROOT, folder))),
    )
  ).flat();
  // It read the folders at all.
  expect(files.length).toBeGreaterThan(100);
  const read = await Promise.all(
    files.map(async (path) => ({
      name: relative(ROOT, path),
      text: await readFile(path, "utf8"),
    })),
  );
  expect(offenceList(replacements(read))).toEqual([]);
}, 15_000);

test("it names every file that breaks either rule, not only the first", () => {
  // Put together, so this file's own text holds neither call for the rule above to find.
  const call = ["mock", "module"].join(".");
  const replaces = `import { mock } from "bun:test";\n${call}("a", () => ({}));\n`;
  // A comment over two lines above it: the line named is still the file's own.
  const onImport = `/* a\nfixture */\nawait mockModuleForThisFile("a", () => ({}));\n`;
  expect(
    offenceList(
      replacements([
        { name: "app/tests/z-second.test.ts", text: replaces },
        { name: "app/tests/a-first.test.ts", text: replaces },
        { name: "app/tests/helper-b.ts", text: onImport },
        { name: "app/tests/helper-a.ts", text: onImport },
      ]),
    ).map((offence) => offence.split(": ")[0]),
  ).toEqual([
    "app/tests/a-first.test.ts:2",
    "app/tests/helper-a.ts:3",
    "app/tests/helper-b.ts:3",
    "app/tests/z-second.test.ts:2",
  ]);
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
