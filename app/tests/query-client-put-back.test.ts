import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

setDefaultTimeout(60_000);

/**
 * WHAT ONE FILE DOES TO THE APP'S QUERY CLIENT IS GONE BY THE NEXT FILE.
 *
 * The app has one query client, and a plain `bun test` runs every file in one process. A file that
 * replaced its settings with `{ queries: { retry: false } }` took the app's `queryKeyHashFn` from
 * every file after it, and organizations.test.tsx ("every cached answer is kept under the
 * organization it was asked in") failed after memory-paging.test.tsx or memory-prompt-import.test.tsx
 * while passing alone. CI's shards give each file a process of its own (scripts/test-ci.ts), so only
 * a run in one process shows it, which is what this is: three files, in this order, as a plain
 * `bun test` runs them.
 *
 * - The first changes the client in a test and leaves it so.
 * - The second changes it in `beforeAll`, where the preload's put-back would take it away before
 *   its tests: its test fails, naming the rule, instead of running without what it meant to set.
 * - The third finds the client as the app makes it.
 *
 * The put-back is the preload's (app/tests/preload.ts, with ./query-client-settings.ts).
 */
test("a query client setting one file changed is the app's own again in the next file, and a change made in beforeAll fails loudly", async () => {
  const dir = await mkdtemp(join(tmpdir(), "query-client-put-back-"));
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
        "./tests/query-client-first.probe.ts",
        "./tests/query-client-file-level.probe.ts",
        "./tests/query-client-second.probe.ts",
      ],
      cwd: join(import.meta.dir, ".."),
      env,
      stdout: "ignore",
      // Bun writes a test run's results to stderr.
      stderr: Bun.file(log),
    });
    await probe.exited;
    const output = await readFile(log, "utf8");
    const failed = output
      .split("\n")
      .filter((line) => line.startsWith("(fail)"));
    expect(failed).toHaveLength(1);
    expect(failed[0]).toContain("a change made in beforeAll reaches no test");
    expect(output).toContain("was changed outside a test");
    expect(output).toContain("3 pass");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
