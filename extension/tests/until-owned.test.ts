// extension/tests/until-owned.test.ts
/**
 * The extension's tests wait one way (support/until.ts): re-checked when something happens, limited
 * only by the test's own timeout, and ended with the test that started it. On 11 Dec 2026 main went
 * red on an "Unhandled error between tests" from offscreen-index.test.ts: its own copy of the wait
 * kept polling after its test had timed out and been torn down, then threw at a clock deadline of its
 * own, failing a shard whose tests all passed.
 *
 * Each half is proved on the real runner, in a child `bun test` of a file planted on disk, beside the
 * old copy as the control; and no test file here keeps a clock deadline of its own again.
 */
import { expect, setDefaultTimeout, test } from "bun:test";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { changed, until } from "./support/until";

// Each check below starts a child `bun test`, and the scan reads this directory.
setDefaultTimeout(30_000);

const HERE = import.meta.dir;
const SHARED = join(HERE, "support", "until.ts");

/** The wait each test file kept before, as offscreen-index.test.ts had it, with a deadline short enough to see. */
const OLD_WAIT = `
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
async function until(condition: () => boolean, what: string, timeoutMs = 300): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error(\`Timed out waiting for \${what}\`);
    await sleep(5);
  }
}`;

/** A test whose wait never holds meets its timeout; its teardown replaces what the wait reads, as offscreen-index's
 * afterEach swaps IndexedDB; the next test runs on. */
const planted = (wait: string) => `
import { afterEach, expect, test } from "bun:test";
${wait}
let state: { kept: number } | null = { kept: 0 };
afterEach(async () => {
  state = null;
  await new Promise((resolve) => setTimeout(resolve, 50));
  state = { kept: 0 };
});
test("the click is kept", async () => {
  await until(() => {
    if (!state) throw new Error("read during the teardown");
    return state.kept === 1;
  }, "the click kept in the outbox");
}, 100);
test("the next test", async () => {
  await new Promise((resolve) => setTimeout(resolve, 600));
  expect(state).not.toBeNull();
});
`;

async function runPlanted(wait: string) {
  const dir = mkdtempSync(join(tmpdir(), "until-owned-"));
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

test("a wait that outlives its test ends with it: its test fails, and nothing escapes between tests", async () => {
  const shared = await runPlanted(
    `import { until } from ${JSON.stringify(SHARED)};`,
  );
  expect(shared.output).toContain("(fail) the click is kept");
  expect(shared.output).toContain(
    "The test ended while it still waited for the click kept in the outbox.",
  );
  expect(shared.output).not.toContain("Unhandled error between tests");
  expect(shared.output).toMatch(/\b1 pass\b/);
  expect(shared.output).toMatch(/\b1 fail\b/);
  expect(shared.output).not.toMatch(/\b1 error\b/);

  // The control: the old copy, on the same file, throws between tests, into a test that passed.
  const old = await runPlanted(OLD_WAIT);
  expect(old.output).toContain("Unhandled error between tests");
  expect(old.output).toMatch(/\b1 error\b/);
});

test("a wait re-checks when the harness says something changed, not on its next tick", async () => {
  let kept = false;
  setTimeout(() => {
    kept = true;
    changed();
  }, 10);
  // Its tick is a minute, past this test's timeout: only the change can end the wait in time.
  await until(() => kept, "the change", { every: 60_000 });
  expect(kept).toBe(true);
});

/** The fake services' own clocks, which play the real thing's and are no test's wait. */
const NOT_A_WAIT = new Set([
  // The fake Intelligence's join tokens expire, and a refused route stays refused for its window.
  "support/fake-gateway.ts",
  // The fake OpenBot's long poll holds a request for the seconds it asked for, as the real route does.
  "own-browser.browser.test.ts",
]);

// ci-reads: extension/tests/**
function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? entry.name === "node_modules"
        ? []
        : files(join(dir, entry.name))
      : /\.tsx?$/.test(entry.name)
        ? [join(dir, entry.name)]
        : [],
  );
}

test("no extension test keeps a clock deadline of its own", () => {
  const CLOCK = /(?:Date|performance)\.now\(\)/;
  // A deadline made off the clock, or the clock compared against a limit.
  const DEADLINE = new RegExp(
    String.raw`\b\w*(?:deadline|until|Deadline|Until)\w*\s*=\s*${CLOCK.source}\s*\+|${CLOCK.source}\s*[<>]=?\s*\w|\w\s*[<>]=?\s*${CLOCK.source}`,
  );
  const found: string[] = [];
  for (const file of files(HERE)) {
    const rel = relative(HERE, file);
    if (rel === "until-owned.test.ts" || NOT_A_WAIT.has(rel)) continue;
    readFileSync(file, "utf8")
      .split("\n")
      .forEach((line, index) => {
        if (DEADLINE.test(line))
          found.push(`${rel}:${index + 1}: ${line.trim()}`);
      });
  }
  expect(found).toEqual([]);
});
