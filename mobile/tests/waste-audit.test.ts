/**
 * The 1.2.7 waste audit's fixes, proven against stand-in servers that record what reaches them: what each screen asks
 * for (./isolated/audit-reads.check.ts) and where push registers (./isolated/push-everywhere.check.ts).
 *
 * Each runs in a `bun test` of its own. Bun keeps one module registry for every test file it runs together, and those
 * files stand in for the phone's sign-in, secure store and push library in ways other files here stand them in too, so
 * run alongside them, whichever loaded last would decide what the others see.
 */
import { describe, expect, test } from "bun:test";
import { join } from "node:path";

const MOBILE = join(import.meta.dir, "..");

describe.each([
  ["what each screen asks the server for", "audit-reads.check.ts"],
  ["where push registers", "push-everywhere.check.ts"],
])("%s", (_name, file) => {
  test(`passes (tests/isolated/${file})`, () => {
    const run = Bun.spawnSync(
      [process.execPath, "test", `./tests/isolated/${file}`],
      { cwd: MOBILE, env: { ...process.env, FORCE_COLOR: "0" } },
    );
    const report = `${run.stdout.toString()}${run.stderr.toString()}`;
    expect({
      exit: run.exitCode,
      failures: report.match(/\(fail\).*/g) ?? [],
    }).toEqual({ exit: 0, failures: [] });
    expect(report).toMatch(/ 0 fail/);
  }, 60_000);
});
