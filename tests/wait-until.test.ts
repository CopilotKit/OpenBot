// tests/wait-until.test.ts
/**
 * The shared wait (tests/support/wait-until.ts) has no clock of its own: the test's own limit ends
 * it, and when that limit ends the test first, nothing escapes into the next test. On 11 Dec 2026 a
 * wait with a 5 s deadline of its own, inside a test whose limit was also 5 s, threw after its test
 * had timed out, and the run reported an "Unhandled error between tests" that belonged to no test.
 *
 * Each half is proved on the real runner, in a child `bun test` of a file planted on disk, beside the
 * old shape of wait as the control. scripts/real-clock-bounds.ts (DEADLINE) keeps the old shape out.
 */
import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { waitUntil } from "./support/wait-until";

// Each check below starts a child `bun test`.
setDefaultTimeout(30_000);

const SHARED = join(import.meta.dir, "support", "wait-until.ts");

/** The shape each copy kept before: poll, and throw once the real clock passes a deadline of its own. */
const OLD_WAIT = `
async function waitUntil(check: () => boolean, what: string, timeoutMs = 300): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(\`timed out waiting for \${what}\`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}`;

/**
 * A test whose wait never holds meets its own limit, with the wait's deadline past it (the
 * 11 Dec shape: the test's limit came first); the next test runs on, and passes.
 */
const planted = (wait: string) => `
import { expect, test } from "bun:test";
${wait}
let kept = 0;
test("the click is kept", async () => {
  await waitUntil(() => kept === 1, "the click kept");
}, 100);
test("the next test", async () => {
  await new Promise((resolve) => setTimeout(resolve, 600));
  expect(kept).toBe(0);
});
`;

async function runPlanted(wait: string) {
  const dir = mkdtempSync(join(tmpdir(), "wait-until-"));
  try {
    writeFileSync(join(dir, "planted.test.ts"), planted(wait));
    const child = Bun.spawn(["bun", "test", "./planted.test.ts"], {
      cwd: dir,
      stdout: "pipe",
      stderr: "pipe",
    });
    const [out, err] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    return { output: out + err, status: await child.exited };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("a wait that outlives its test ends with it: its test fails, says what it waited for, and nothing escapes between tests", async () => {
  const shared = await runPlanted(
    `import { waitUntil } from ${JSON.stringify(SHARED)};`,
  );
  expect(shared.output).toContain("(fail) the click is kept");
  expect(shared.output).toContain(
    "waitUntil: the test ended while waiting for the click kept",
  );
  expect(shared.output).not.toContain("Unhandled error between tests");
  expect(shared.output).toMatch(/\b1 pass\b/);
  expect(shared.output).toMatch(/\b1 fail\b/);
  expect(shared.output).not.toMatch(/\b1 error\b/);

  // The control: the old shape, on the same file, throws between tests, into a test that passed.
  const old = await runPlanted(OLD_WAIT);
  expect(old.output).toContain("Unhandled error between tests");
  expect(old.output).toMatch(/\b1 error\b/);
});

test("a wait hands back what it found, as soon as it holds", async () => {
  const seen: number[] = [];
  setTimeout(() => seen.push(7), 20);
  expect(await waitUntil(() => seen[0], "a number", { every: 5 })).toBe(7);
});

test("an error the check throws while the test runs fails the wait", async () => {
  await expect(
    waitUntil(() => {
      throw new Error("the page is gone");
    }, "a frame"),
  ).rejects.toThrow("the page is gone");
});
