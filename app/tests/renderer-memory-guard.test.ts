import { expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// It reads a directory tree, which grows with the repository (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

/**
 * A BROWSER TEST READS A RENDERER'S MEMORY ONLY THROUGH renderer-memory.ts.
 *
 * The operating system says what each process holds, not which page it draws. A test that read
 * the largest renderer of a browser its other tests shared measured whichever of their pages was
 * largest: from 11 December, when long-turn-reopen.test.tsx's groups were made to run side by side,
 * each of its measured pages was read at the largest of them (all three at the same 2,080 MiB on
 * CI's WebKit), and the cold opening failed its 2 GiB bound though it peaks at 1.9 GiB alone.
 * renderer-memory.ts opens the measured page in a browser of its own, so its renderer is the one
 * read. So no test file reads processes' memory itself: `ps`, `/proc/<pid>/status`, a process's
 * `rss` or a Chromium `--type=renderer` command line.
 */
const TESTS = import.meta.dir;
const HELPER = "renderer-memory.ts";

/** Reading a process's memory from the operating system, in a test's own code. */
const READS_PROCESS_MEMORY =
  /spawnSync\(\s*["']ps["']|["']rss=|\/proc\/[^"'`]*\/(status|statm|smaps)|--type=renderer/;

/** The source without its comments, so a comment that names one is not counted. */
function code(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

function readingItThemselves(): string[] {
  return readdirSync(TESTS, { recursive: true, encoding: "utf8" })
    .filter(
      (name) =>
        /\.tsx?$/.test(name) && name !== HELPER && name !== import.meta.file,
    )
    .filter((name) =>
      READS_PROCESS_MEMORY.test(code(readFileSync(join(TESTS, name), "utf8"))),
    )
    .sort();
}

test("no test reads a renderer's memory but through renderer-memory.ts", () => {
  expect(readingItThemselves()).toEqual([]);
});

test("the rule finds the helper's own reading, and the old shared-browser reading", () => {
  const helper = code(readFileSync(join(TESTS, HELPER), "utf8"));
  expect(READS_PROCESS_MEMORY.test(helper)).toBe(true);
  // As long-turn-reopen.test.tsx and live-turn-memory.test.tsx read it before.
  const before = `const ps = spawnSync("ps", ["-e", "-o", "pid=,ppid=,rss=,args="]);
    rows.filter((row) => /--type=renderer/.test(row.args));`;
  expect(READS_PROCESS_MEMORY.test(code(before))).toBe(true);
  expect(
    READS_PROCESS_MEMORY.test(code(`// spawnSync("ps") read it once`)),
  ).toBe(false);
});
