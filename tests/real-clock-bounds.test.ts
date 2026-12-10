// tests/real-clock-bounds.test.ts
/**
 * This repository held to the real-clock guard (scripts/real-clock-bounds.ts, which says what it
 * flags and why), with the trees and the allow-list in .github/real-clock-bounds.json; and the
 * guard's own controls, each shape planted in files on disk. Another repository that uses the
 * module holds itself to it with its own config.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  check,
  offencesIn,
  report,
  scanTree,
  testFiles,
  unmatched,
} from "../scripts/real-clock-bounds";

const REPO = join(import.meta.dir, "..");

test("no test bounds a real clock in a way load or a second clock can break", () => {
  const { offences, thin } = check(REPO);
  expect(offences).toEqual([]);
  // And the walk reached the trees at all: a scan of nothing reports nothing.
  expect(thin).toEqual([]);
});

test("the allow-list holds nothing that has since been fixed", () => {
  expect(check(REPO).stale).toEqual([]);
});

/* CONTROLS: each shape planted in a file on disk and found by the whole scan, and the
 * deterministic counterparts found as nothing. */

let FIXTURES = "";
function fixture(rel: string, text: string): void {
  const full = join(FIXTURES, rel);
  mkdirSync(join(full, ".."), { recursive: true });
  writeFileSync(full, text, "utf8");
}

beforeAll(() => {
  FIXTURES = mkdtempSync(join(tmpdir(), "real-clock-bounds-"));
  fixture(
    "deep/flaky.test.ts",
    `test("answers promptly", async () => {
  const started = Date.now();
  await ask();
  expect(Date.now() - started).toBeLessThan(2_000);
});

test("held for the wait it asked for", async () => {
  const held = await resume();
  const wait = held.runAt.getTime() - Date.now();
  expect(wait).toBeLessThanOrEqual(30_000);
});

test("the next sweep is an hour away", () => {
  expect(next - Date.now()).toBeGreaterThan(59 * 60_000);
});

test("expires in an hour", () => {
  expect(Math.abs(Date.parse(at) - Date.now() - hour)).toBeLessThan(1_000);
});

test("compiles in time", () => {
  const t0 = performance.now();
  compile();
  const took = performance.now() - t0;
  expect(took).toBeLessThan(500);
});
`,
  );
  fixture(
    "clean/steady.test.ts",
    `test("waited at least the window", async () => {
  const started = Date.now();
  await wait();
  expect(Date.now() - started).toBeGreaterThanOrEqual(WINDOW_MS);
});

test("held for exactly the wait it asked for", async () => {
  const before = Date.now();
  const held = await resume();
  const after = Date.now();
  expect(held.runAt.getTime()).toBeGreaterThanOrEqual(before + 30_000);
  expect(held.runAt.getTime()).toBeLessThanOrEqual(after + 30_000);
  expect(held.runAt.getTime() - before).toBeGreaterThanOrEqual(30_000);
});

test("a message naming Date.now() - started is not code", () => {
  expect(count("Date.now() - started")).toBeLessThan(3);
});
`,
  );
  fixture(
    "fake/clock.test.ts",
    `import { jest } from "bun:test";
test("fires after a minute", () => {
  jest.useFakeTimers();
  const started = Date.now();
  jest.advanceTimersByTime(60_000);
  expect(Date.now() - started).toBeLessThanOrEqual(60_000);
});
`,
  );
});

afterAll(() => {
  if (FIXTURES) rmSync(FIXTURES, { recursive: true, force: true });
});

test("every flaky shape is seen, through a variable and two directories down", () => {
  const hits = scanTree(FIXTURES).filter((o) => o.file.startsWith("deep/"));
  expect(hits.map((o) => [o.line, o.role, o.matcher])).toEqual([
    [4, "elapsed", "toBeLessThan"],
    [10, "remaining", "toBeLessThanOrEqual"],
    [14, "remaining", "toBeGreaterThan"],
    [18, "two-sided", "toBeLessThan"],
    [25, "elapsed", "toBeLessThan"],
  ]);
});

test("a lower bound on elapsed, an exact bracket, a string, and a fake clock are nothing", () => {
  expect(
    report(scanTree(FIXTURES).filter((o) => !o.file.startsWith("deep/"))),
  ).toEqual([]);
  expect(testFiles(FIXTURES).map((f) => f.slice(FIXTURES.length + 1))).toEqual([
    "clean/steady.test.ts",
    "deep/flaky.test.ts",
    "fake/clock.test.ts",
  ]);
});

test("a fake clock moved from a real read taken before the code started is seen; one pinned first is not", () => {
  // As app/tests/voice-long-call.test.ts was on 10 Dec 2026: 3,059 s against a floor of 3,060.
  const late = offencesIn(
    "late.test.ts",
    `import { setSystemTime } from "bun:test";
test("a call past fifty-one minutes", async () => {
  const started = Date.now();
  const { session } = call();
  await session.start();
  setSystemTime(started + 51 * 60_000);
  expect(session.seconds).toBeGreaterThanOrEqual(51 * 60);
});`,
  );
  expect(late.map((o) => [o.line, o.role, o.expression])).toEqual([
    [6, "unpinned", "setSystemTime(started+51*60_000)"],
  ]);
  const pinned = offencesIn(
    "pinned.test.ts",
    `import { setSystemTime } from "bun:test";
test("a call past fifty-one minutes", async () => {
  const started = Date.parse("2026-12-10T09:00:00Z");
  setSystemTime(started);
  const { session } = call();
  await session.start();
  setSystemTime(started + 51 * 60_000);
});
test("pinned to now, then read", async () => {
  setSystemTime(Date.now());
  const started = Date.now();
  await call().start();
  setSystemTime(started + 1_000);
});
test("read, then moved at once, step by step", async () => {
  const start = Date.now();
  const refused: number[] = [];
  for (let index = 0; index < 10; index += 1) {
    setSystemTime(new Date(start + index * 5_000));
    await read();
  }
});`,
  );
  expect(pinned).toEqual([]);
});

test("an allowance survives reformatting and line shifts but not a second copy", () => {
  const one = offencesIn(
    "x.test.ts",
    'test("t", () => { expect(Date.now() - s).toBeLessThan(9); });',
  );
  const moved = offencesIn(
    "x.test.ts",
    '\n\ntest("t", () => {\n  expect(\n    Date.now() - s,\n  ).toBeLessThan(9);\n});',
  );
  const twice = offencesIn(
    "x.test.ts",
    'test("t", () => { expect(Date.now() - s).toBeLessThan(9); expect(Date.now() - s).toBeLessThan(9); });',
  );
  expect(one).toHaveLength(1);
  expect(unmatched(moved, one)).toEqual([]);
  expect(unmatched(twice, one)).toHaveLength(1);
});
