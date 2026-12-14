// tests/wait-until.test.ts
/**
 * The shared wait (tests/support/wait-until.ts) gives up on its own, well inside its test's limit,
 * saying what it never saw; and when the test's limit ends the test first, nothing escapes into the
 * next test.
 *
 * On 14 Dec 2026 a browser test's wait for a replay to end never held, and with no deadline of its
 * own it took the test's whole 300 s limit, twice with the retry, saying only that the test had
 * ended. On 11 Dec 2026 a wait with a 5 s deadline of its own, inside a test whose limit was also
 * 5 s, threw after its test had timed out, and the run reported an "Unhandled error between tests"
 * that belonged to no test.
 *
 * Each is proved on the real runner, in a child `bun test` of a file planted on disk, beside the old
 * shape of wait as the control. scripts/real-clock-bounds.ts (DEADLINE) keeps hand-made deadline
 * loops out, so every wait is this one.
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

const runPlanted = (wait: string) => runPlantedSource(planted(wait));

async function runPlantedSource(source: string) {
  const dir = mkdtempSync(join(tmpdir(), "wait-until-"));
  try {
    writeFileSync(join(dir, "planted.test.ts"), source);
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

/**
 * The same, in tests that run concurrently, where bun runs no hook of a test's own: the block ends
 * its waits once all its tests are over, before its own teardown takes away what they read.
 */
const plantedConcurrent = (ends: boolean) => `
import { afterAll, describe, expect, test } from "bun:test";
import { endWaitsAfterAll, waitUntil } from ${JSON.stringify(SHARED)};
describe.concurrent("a page", () => {
  ${ends ? "endWaitsAfterAll();" : ""}
  let page: { kept: number } | null = { kept: 0 };
  afterAll(async () => {
    page = null;
    await new Promise((resolve) => setTimeout(resolve, 200));
  });
  test("the click is kept", async () => {
    await waitUntil(() => {
      if (!page) throw new Error("the page is closed");
      return page.kept === 1;
    }, "the click kept");
  }, 100);
  test("the next test", async () => {
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(page).not.toBeNull();
  });
});
`;

test("in concurrent tests, the block ends its waits before its teardown, and a block that does not is told at once", async () => {
  const ended = await runPlantedSource(plantedConcurrent(true));
  expect(ended.output).toContain("(fail) a page > the click is kept");
  expect(ended.output).toContain(
    "waitUntil: the test ended while waiting for the click kept",
  );
  expect(ended.output).not.toContain("Unhandled error between tests");
  expect(ended.output).toMatch(/\b1 pass\b/);
  expect(ended.output).toMatch(/\b1 fail\b/);

  const unended = await runPlantedSource(plantedConcurrent(false));
  expect(unended.output).toContain("needs endWaitsAfterAll()");
  expect(unended.output).not.toContain("Unhandled error between tests");
});

/**
 * A wait that never holds, in a test of a long limit (the browser tests' 300 s, here 20 s): it fails
 * the test at its own deadline, long before the test's limit, saying what it never saw and where
 * things stood; and so does a wait whose check never returns (a read of a page that stopped
 * answering). The control, a wait given no deadline, meets the test's limit and says only that.
 */
const plantedStuck = (within: string) => `
import { expect, test } from "bun:test";
import { waitUntil } from ${JSON.stringify(SHARED)};
let sent = 4567;
test("the replay is over", async () => {
  await waitUntil(() => false, () => \`the replay over (\${sent} of 12042 sent)\`, { within: ${within} });
}, 20_000);
test("a read that never answers", async () => {
  await waitUntil(() => new Promise<boolean>(() => {}), "the page to answer", { within: ${within} });
}, 20_000);
`;

test("a wait that never holds fails its test at its own deadline, well inside the test's limit, saying what it never saw", async () => {
  const stuck = await runPlantedSource(plantedStuck("300"));
  expect(stuck.output).toContain(
    "waitUntil: never saw the replay over (4567 of 12042 sent) within",
  );
  expect(stuck.output).toContain(
    "waitUntil: never saw the page to answer within",
  );
  expect(stuck.output).not.toContain("timed out after");
  expect(stuck.output).toMatch(/\b2 fail\b/);
  expect(stuck.output).not.toContain("Unhandled error between tests");

  // The control: a wait with no deadline of its own meets the test's limit (shortened to 1 s here).
  const unbounded = await runPlantedSource(
    plantedStuck("Number.POSITIVE_INFINITY").replaceAll("20_000", "1_000"),
  );
  expect(unbounded.output).toContain("timed out after 1000ms");
  expect(unbounded.output).toContain(
    "waitUntil: the test ended while waiting for the replay over",
  );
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
