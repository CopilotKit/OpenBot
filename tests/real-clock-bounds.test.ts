// tests/real-clock-bounds.test.ts
/**
 * This repository held to the real-clock guard (scripts/real-clock-bounds.ts, which says what it
 * flags and why), with what it scans and its allow-list in .github/real-clock-bounds.json; and the
 * guard's own controls, each shape planted in files on disk.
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

/*
 * THE WHOLE TREE IS READ ONCE, for both tests below, with the time that takes: a few thousand files,
 * about 2 s on a laptop and 7 s on a CI runner. Read in each test, inside a test's 5 s, both tests
 * timed out on CI though nothing was wrong.
 */
let checked: ReturnType<typeof check>;
beforeAll(() => {
  checked = check(REPO);
}, 60_000);

test("no test bounds a real clock in a way load or a second clock can break", () => {
  const { offences, thin } = checked;
  expect(offences).toEqual([]);
  // And the walk reached every tree: a scan of nothing reports nothing.
  expect(thin).toEqual([]);
});

test("the allow-list holds nothing that has since been fixed", () => {
  expect(checked.stale).toEqual([]);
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
    "racing/limits.test.ts",
    `test("answers within a second", async () => {
  const outcome = await Promise.race([answer(), Bun.sleep(1_000).then(() => "late")]);
  expect(outcome).not.toBe("late");
});

afterAll(async () => {
  await Promise.race([server.stop(true), Bun.sleep(2_000)]);
});

test("a stuck read is let go", async () => {
  const stuck = new Promise<void>((resolve) => setTimeout(resolve, 1_000));
  await Promise.any([allRead.promise, stuck]);
});

test("the socket opens", async () => {
  const opened = await new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => resolve(false), 5_000);
    socket.onopen = () => {
      clearTimeout(timer);
      resolve(true);
    };
  });
  expect(opened).toBe(true);
});

test("the event arrives", async () => {
  await new Promise((done, fail) => {
    hub.on("event", done);
    setTimeout(fail, 5_000, new Error("no event"));
  });
});
`,
  );
  fixture(
    "clean/waits.test.ts",
    `test("a poll sleeps between reads, and a race of two events is no limit", async () => {
  while (!ready()) await new Promise((resolve) => setTimeout(resolve, 50));
  await Bun.sleep(10);
  const first = await Promise.race([opened, closed]);
  expect(first).toBe("opened");
});

test("the socket opens, on its own events", async () => {
  const opened = await new Promise<boolean>((resolve) => {
    socket.onopen = () => resolve(true);
    socket.onclose = () => resolve(false);
  });
  expect(opened).toBe(true);
});

test("a page's own script is not this test's code", async () => {
  await page.evaluate(\`new Promise((resolve) => {
    frame.onload = () => resolve("loaded");
    setTimeout(() => resolve("timeout"), 500);
  })\`);
});
`,
  );
  fixture(
    "pinned/two-clocks.test.ts",
    `import { setSystemTime } from "bun:test";
test("a call past fifty-one minutes", async () => {
  const started = Date.now();
  await session.start();
  setSystemTime(started + 51 * 60_000);
  expect(session.seconds).toBeGreaterThanOrEqual(51 * 60);
});

test("pinned on the spot", () => {
  setSystemTime(new Date(Date.now() + 60_000));
});
`,
  );
  fixture(
    "pinned/tests/clock-helper.ts",
    `import { setSystemTime } from "bun:test";
export function movingClock() {
  const startedAt = Date.now();
  return (ms: number) => setSystemTime(new Date(startedAt + ms));
}
`,
  );
  fixture(
    "clean/pinned.test.ts",
    `import { setSystemTime } from "bun:test";
const START = Date.UTC(2026, 11, 10, 9);
test("a call past fifty-one minutes, on one clock", async () => {
  setSystemTime(START);
  await session.start();
  setSystemTime(START + 51 * 60_000);
  expect(session.seconds).toBeGreaterThanOrEqual(51 * 60);
  setSystemTime();
});
`,
  );
  fixture(
    "fake/clock.test.ts",
    `import { jest, setSystemTime } from "bun:test";
test("fires after a minute", () => {
  jest.useFakeTimers();
  const started = Date.now();
  jest.advanceTimersByTime(60_000);
  setSystemTime(started + 120_000);
  expect(Date.now() - started).toBeLessThanOrEqual(120_000);
});
`,
  );
  // The shape of app/tests/settings-tool-cards-mine.test.tsx before #3438: a browser's last use
  // written out in a calls file beside the test, and the card's "… ago" asserted on the real clock.
  fixture(
    "dated/tests/cards.calls.ts",
    `export const browsers = [
  { label: "Chrome on a Mac", connectedAt: "2026-11-12T09:00:00.000Z", lastUsedAt: "2026-12-04T10:00:00.000Z" },
];
`,
  );
  fixture(
    "dated/tests/cards.test.tsx",
    `import { browsers } from "./cards.calls";
test("what you've connected is listed", async () => {
  const view = draw(browsers);
  expect(
    view.getByText(/^Connected .+ from OpenBot, last used .+ ago$/),
  ).toBeTruthy();
});
`,
  );
  // The same card, each way that holds any day: the clock pinned near the data's dates; the data
  // made off the clock the card reads; and words the data gives itself, read back.
  fixture(
    "clean/tests/cards-pinned.test.tsx",
    `import { setSystemTime } from "bun:test";
import { browsers } from "./cards.calls";
test("what you've connected is listed", async () => {
  setSystemTime(new Date("2026-12-06T12:00:00.000Z"));
  const view = draw(browsers);
  expect(view.getByText(/last used .+ ago$/)).toBeTruthy();
  setSystemTime();
});
`,
  );
  fixture(
    "clean/tests/cards.calls.ts",
    `export const browsers = [
  { label: "Chrome on a Mac", connectedAt: "2026-11-12T09:00:00.000Z", lastUsedAt: "2026-12-04T10:00:00.000Z" },
];
`,
  );
  fixture(
    "clean/tests/cards-from-now.test.tsx",
    `const browsers = [
  { connectedAt: "2026-11-12T09:00:00.000Z", lastUsedAt: new Date(Date.now() - 2 * 86_400_000).toISOString() },
];
test("what you've connected is listed", async () => {
  expect(draw(browsers).getByText("last used 2 days ago")).toBeTruthy();
});
`,
  );
  fixture(
    "clean/tests/titled.test.tsx",
    `const conversation = { title: "Last year", createdAt: "2025-10-01T10:00:00.000Z" };
test("a conversation shows its title", async () => {
  expect(await draw(conversation).findByText("Last year")).toBeTruthy();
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

test("every promise raced against a timer is seen, raced or settled by hand", () => {
  const hits = scanTree(FIXTURES).filter((o) => o.file.startsWith("racing/"));
  expect(hits.map((o) => [o.line, o.role, o.matcher])).toEqual([
    [2, "race", "Promise.race"],
    [7, "race", "Promise.race"],
    [12, "race", "Promise.any"],
    [17, "watchdog", "setTimeout"],
    [29, "watchdog", "setTimeout"],
  ]);
  expect(hits[1]?.expression).toBe(
    "Promise.race([server.stop(true),Bun.sleep(2_000)])",
  );
});

test("a frozen clock pinned at a real reading is seen, through a name, inline, and in a helper beside the tests", () => {
  const hits = scanTree(FIXTURES).filter((o) => o.file.startsWith("pinned/"));
  expect(hits.map((o) => [o.file, o.line, o.role, o.expression])).toEqual([
    [
      "pinned/tests/clock-helper.ts",
      4,
      "cross-clock",
      "setSystemTime(newDate(startedAt+ms))",
    ],
    [
      "pinned/two-clocks.test.ts",
      5,
      "cross-clock",
      "setSystemTime(started+51*60_000)",
    ],
    [
      "pinned/two-clocks.test.ts",
      10,
      "cross-clock",
      "setSystemTime(newDate(Date.now()+60_000))",
    ],
  ]);
});

test("a screen's words for a fixed date asserted on the real clock are seen, with the dates in a file beside the test", () => {
  const hits = scanTree(FIXTURES).filter((o) => o.file.startsWith("dated/"));
  expect(hits.map((o) => [o.file, o.line, o.role, o.matcher])).toEqual([
    ["dated/tests/cards.test.tsx", 5, "dated", "ago"],
  ]);
});

test("a lower bound on elapsed, an exact bracket, a string, a fake clock, a poll's sleep, a race of events, a page's script and a constant pin are nothing", () => {
  expect(
    report(
      scanTree(FIXTURES).filter(
        (o) =>
          !o.file.startsWith("deep/") &&
          !o.file.startsWith("racing/") &&
          !o.file.startsWith("pinned/") &&
          !o.file.startsWith("dated/"),
      ),
    ),
  ).toEqual([]);
  expect(testFiles(FIXTURES).map((f) => f.slice(FIXTURES.length + 1))).toEqual([
    "clean/pinned.test.ts",
    "clean/steady.test.ts",
    "clean/tests/cards-from-now.test.tsx",
    "clean/tests/cards-pinned.test.tsx",
    "clean/tests/cards.calls.ts",
    "clean/tests/titled.test.tsx",
    "clean/waits.test.ts",
    "dated/tests/cards.calls.ts",
    "dated/tests/cards.test.tsx",
    "deep/flaky.test.ts",
    "fake/clock.test.ts",
    "pinned/tests/clock-helper.ts",
    "pinned/two-clocks.test.ts",
    "racing/limits.test.ts",
  ]);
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
