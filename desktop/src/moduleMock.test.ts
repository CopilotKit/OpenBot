import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * A module one desktop test file replaced is back as it was for the next file in the same process
 * (./moduleMock.ts). Two probe files, in order, in one `bun test` from desktop/, as a plain run has
 * them. app/tests/module-mocks-put-back.test.ts holds every desktop test file to the helper.
 */
test("a module one file replaced is back as it was for the next file in the same process", async () => {
  const dir = await mkdtemp(join(tmpdir(), "desktop-module-mock-"));
  const log = join(dir, "probe.log");
  try {
    const env: Record<string, string | undefined> = { ...process.env };
    // A CI shard's own settings, which the run in one process must not take on.
    for (const name of ["TEST_SHARD", "TEST_COUNT_DIR", "TEST_SEED"])
      delete env[name];
    const probe = Bun.spawn({
      cmd: [
        process.execPath,
        "test",
        "./src/moduleMockFirst.probe.ts",
        "./src/moduleMockSecond.probe.ts",
      ],
      cwd: join(import.meta.dir, ".."),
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
    expect(output).toContain("2 pass");
    expect(exitCode).toBe(0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 60_000);
