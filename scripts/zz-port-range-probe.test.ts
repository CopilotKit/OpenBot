// TEMPORARY: the two-stack test, run again and again under CPU load, in CI only. Removed before merge.
import { expect, test } from "bun:test";
import { cpus } from "node:os";
import { join } from "node:path";

test(
  "two-stack test under load",
  async () => {
    if (!process.env.CI) return;
    const hogs = cpus()
      .slice(0, 2)
      .map(() =>
        Bun.spawn(["bash", "-c", "while :; do :; done"], { stdout: "ignore" }),
      );
    let failed = 0;
    try {
      for (let i = 0; i < 8; i++) {
        const run = Bun.spawn(
          ["bun", "test", "./scripts/stack-worktrees.test.ts"],
          {
            cwd: join(import.meta.dir, ".."),
            env: { ...process.env, STACK_PROBE: "1" },
            stdout: "pipe",
            stderr: "pipe",
          },
        );
        const [code, out, err] = await Promise.all([
          run.exited,
          new Response(run.stdout).text(),
          new Response(run.stderr).text(),
        ]);
        const text = `${out}${err}`;
        const ms = /\[([0-9.]+)ms\]/.exec(text)?.[1];
        console.log(`LOADPROBE run ${i}: exit ${code} in ${ms} ms`);
        if (code !== 0) {
          failed++;
          console.log(
            text
              .split("\n")
              .map((line) => `LOADPROBE | ${line}`)
              .join("\n"),
          );
        }
      }
    } finally {
      for (const hog of hogs) hog.kill("SIGKILL");
    }
    console.log(`LOADPROBE failed ${failed}/8`);
    expect(failed).toBeGreaterThanOrEqual(0);
  },
  600_000,
);
