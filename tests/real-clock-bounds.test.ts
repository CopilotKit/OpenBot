// tests/real-clock-bounds.test.ts
/**
 * This repository held to the real-clock guard (scripts/real-clock-bounds.ts, which says what it
 * flags and why), with what it scans and its allow-list in .github/real-clock-bounds.json; and the
 * guard's own controls, each shape planted in files on disk.
 */
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  check,
  deadlineLoopsIn,
  endFields,
  offencesIn,
  report,
  scanTree,
  testFiles,
  unmatched,
} from "../scripts/real-clock-bounds";

// It reads a directory tree, which grows with the repository (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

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

async function race() {
  const started = Date.now();
  await start();
  const readySeconds = (Date.now() - started) / 1000;
  return { readySeconds };
}

test("a leg is ready before its build ends", async () => {
  const leg = await race();
  expect(leg.readySeconds).toBeLessThan(4);
});

async function run() {
  const began = performance.now();
  await go();
  return { code: 0, seconds: Math.round(performance.now() - began) / 1000 };
}

test("a stalled install is stopped at its limit", async () => {
  const result = await run();
  expect(result.seconds).toBeLessThan(15);
});

test("the check is due within the hour", () => {
  expect(Math.round((next.getTime() - Date.now()) / 60_000)).toBeLessThanOrEqual(60);
});
`,
  );
  fixture(
    "carried/through-helpers.test.ts",
    `async function otherRequest(): Promise<number> {
  const started = performance.now();
  await ask();
  return performance.now() - started;
}

async function timed(path: string): Promise<{ response: Response; ms: number }> {
  const started = performance.now();
  const response = await fetch(path);
  return { response, ms: performance.now() - started };
}

async function msUntil(port: number, since: number) {
  const seen = await waitUntil(async () =>
    (await ready(port)) ? { ms: performance.now() - since } : undefined,
  );
  return seen.ms;
}

const minutesOut = (row: { nextRunAt: Date }) =>
  (row.nextRunAt.getTime() - Date.now()) / 60_000;

const p95 = (values: number[]) => [...values].sort((a, b) => a - b)[0] ?? 0;

test("another organization's request answers in about its usual time", async () => {
  const during: { at: number; took: number }[] = [];
  const at = performance.now();
  during.push({ at, took: await otherRequest() });
  const slowest = Math.max(...during.map(({ took }) => took));
  expect(slowest).toBeLessThan(150);
});

test("refused at once", async () => {
  const refused = await Promise.all([1, 2].map(() => timed("/heavy")));
  expect(Math.max(...refused.map((each) => each.ms))).toBeLessThan(250);
  const { ms: took } = await timed("/light");
  expect(took).toBeLessThan(100);
  expect((await timed("/light")).ms).toBeLessThan(100);
  const quiet: number[] = [];
  quiet.push((await timed("/light")).ms);
  expect(p95(quiet)).toBeLessThan(100);
});

test("every server sees the flip", async () => {
  const paused = performance.now();
  const after = await Promise.all([1, 2].map((port) => msUntil(port, paused)));
  for (const ms of [...after]) expect(ms).toBeLessThan(1_000);
});

test("the next check-in is one interval out", async () => {
  expect(minutesOut(await store.get())).toBeLessThanOrEqual(240);
});

test("a method hands it back", async () => {
  const server = {
    async measure() {
      const t = performance.now();
      await ask();
      return performance.now() - t;
    },
  };
  expect(await server.measure()).toBeLessThan(500);
});
`,
  );
  fixture(
    "clean/carried.test.ts",
    `async function timed(path: string) {
  const started = performance.now();
  const response = await fetch(path);
  return { response, ms: performance.now() - started };
}

function report(): number {
  const took = performance.now() - begun;
  log(took);
  return lines.length;
}

test("what comes back beside a time, a count of times, a lower bound, a helper that only logs one", async () => {
  const { response } = await timed("/light");
  expect(response.status).toBeLessThan(500);
  const samples: number[] = [];
  samples.push((await timed("/light")).ms);
  expect(samples.length).toBeLessThan(10);
  expect((await timed("/light")).ms).toBeGreaterThanOrEqual(WINDOW_MS);
  expect(report()).toBeLessThan(5);
});

test("a time an hour back, and an exact bracket on a time the code set", async () => {
  const sent = { sentAt: Date.now() - 3_600_000 };
  const before = Date.now();
  const created = await store.create();
  const after = Date.now();
  expect(sent.sentAt).toBeLessThan(before);
  expect(created.nextRunAt.getTime()).toBeLessThanOrEqual(after + 240 * MINUTE);
  expect(created.nextRunAt.getTime()).toBeGreaterThanOrEqual(before + 240 * MINUTE);
});

test("an order of events", () => {
  const waited = events.findIndex((event) => event.type === "waited");
  const answered = events.findIndex((event) => event.type === "answered");
  expect(waited).toBeLessThan(answered);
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

test("a fixture's dates made off the clock are data, not a measure", () => {
  const row = { startedAt: Date.now() - 2_000, seconds: 3 };
  expect(iso(Date.now() - 60 * 60_000).length).toBeLessThan(40);
  expect(row.seconds).toBeLessThan(5);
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

test("the socket answers", async () => {
  await new Promise<(string | Uint8Array)[]>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("no answer")), 10_000);
    socket.onmessage = () => {
      clearTimeout(timer);
      resolve([]);
    };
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
  // The shape of app/tests/time-text.test.ts before #3450: times made two hours, nine days and forty
  // days off the real clock, written out by formatters, and asserted on. Red from 00:00 to 02:00 UTC.
  fixture(
    "around/time-text.test.ts",
    `test("a relative time, a scheduled time and the phone's times hold no breakable space inside the time", () => {
  const now = new Date();
  const earlier = new Date(now.getTime() - 2 * 3_600_000).toISOString();
  for (const one of [
    relativeTime(earlier, now),
    relativeTime(new Date(now.getTime() - 9 * 86_400_000).toISOString(), now),
    sayClock(earlier, { now }),
    timeOfDay(earlier),
    shortWhen(new Date(now.getTime() - 40 * 86_400_000).toISOString(), now),
  ])
    expect(one).not.toMatch(BREAKABLE);
  expect(dayAndTime(earlier, now)).toMatch(/\\d:\\d\\d/);
});
`,
  );
  // The same test as #3450 left it, the clock pinned at each point that matters: nothing.
  fixture(
    "clean/time-text-pinned.test.ts",
    `import { setSystemTime } from "bun:test";
for (const at of ["2026-12-10T12:00:00Z", "2026-12-11T00:30:00Z"])
  test(\`times hold no breakable space, at \${at}\`, () => {
    setSystemTime(new Date(at));
    const now = new Date();
    const earlier = new Date(now.getTime() - 2 * 3_600_000).toISOString();
    expect(sayClock(earlier, { now })).not.toMatch(BREAKABLE);
    setSystemTime();
  });
`,
  );
  // A now fixed in one test, beside another test that reads the real clock for something else, and
  // a formatter that only holds the letters of a time: nothing.
  fixture(
    "clean/fixed-now.test.ts",
    `test("when a limit resets", () => {
  const now = new Date(2026, 10, 30, 14, 0);
  expect(resetsWhen(new Date(2026, 10, 30, 16).toISOString(), now)).toBe("today at 4:00 PM");
});

test("a run started now is stamped", () => {
  const now = new Date();
  expect(stamp(now)).toBeTruthy();
  expect(refusedThreeTimes(now)).toBe(true);
});

test("the tool tells the time on the test's own clock", async () => {
  let now = Date.now();
  const tools = clockTools({ now: () => new Date(now) });
  now += 60_000;
  expect(await tools.currentTime()).toContain("UTC");
});
`,
  );
  // What the test expects, written the same way as the screen off the same clock, inline in the
  // matcher and through a name used only there: it holds any day, so nothing.
  fixture(
    "clean/expected-alike.test.ts",
    `test("a wait names its time, with the day when it is another day", async () => {
  const at = new Date(Date.now() + 3 * 86_400_000);
  const time = formatTime(at, { hour: "numeric", minute: "2-digit" });
  expect(view.textContent).toBe(\`Waiting until \${formatDate(at, { month: "short" })} at \${time}\`);
});
`,
  );
  // The shape of a certificate warning's test before its fix: an injected clock started off the
  // real clock, stepped a minute at a time, and "once a day" asserted. Red twice around 00:01 UTC
  // on 11 Dec 2026, when the start fell at 23:58.
  fixture(
    "sameday/ca-warning.test.ts",
    `const DAY = 86_400_000;
test("a CA that enters its last month of issuing says so then, once a day", async () => {
  const at = Date.now();
  const { clock, issue, said } = await issuerOn(at, 365 + 40);
  clock.now = at + 10 * DAY + 60_000;
  await issue();
  expect(said()).toEqual([LEAD]);
  clock.now += 60_000;
  await issue();
  expect(said()).toEqual([LEAD]);
  clock.now = at + 11 * DAY;
  await issue();
  expect(said()).toEqual([LEAD, LEAD]);
});

test("one boundary, in whole seconds", async () => {
  const at = Math.floor(Date.now() / 1000) * 1000;
  const refusedFrom = at + 5 * DAY;
  const clock = { now: refusedFrom };
  clock.now = refusedFrom + 1000;
  expect(said()).toEqual([LEAD]);
});
`,
  );
  // The same tests as their fix left them, the time of day named: a start floored to the day, then
  // midday or 23:58:30. A start that keeps the real time of day but is stepped by whole days only,
  // and a clock stepped by minutes in a file that counts no days: nothing.
  fixture(
    "clean/ca-warning-midday.test.ts",
    `const DAY = 86_400_000;
const today = Math.floor(Date.now() / DAY) * DAY;
test("said then, once a day", async () => {
  const at = today + DAY / 2;
  const { clock, issue, said } = await issuerOn(at, 365 + 40);
  clock.now = at + 10 * DAY + 60_000;
  await issue();
  clock.now += 60_000;
  expect(said()).toEqual([LEAD]);
});

test("a minute that crosses midnight UTC is a new day", async () => {
  const at = today + DAY - 90_000;
  const { clock, issue, said } = await issuerOn(at, 365 + 40);
  clock.now = at + 10 * DAY + 60_000;
  clock.now += 60_000;
  expect(said()).toEqual([LEAD, LEAD]);
});

test("a day later, at the same time of day", async () => {
  const at = Date.now();
  const { clock, said } = await issuerOn(at, 400);
  clock.now = at + DAY;
  clock.now += 2 * DAY;
  expect(said()).toEqual([LEAD]);
});
`,
  );
  fixture(
    "clean/ttl.test.ts",
    `test("a token lives a minute", () => {
  const at = Date.now();
  const clock = { now: at };
  clock.now = at + 60_000;
  expect(expired(clock)).toBe(true);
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
  /*
   * A provider's model listing, recorded for the tests, with the shutdown dates it gave that day; and
   * a recorded answer with no end date in it. The shape that went red at 00:00 UTC on 11 Dec 2026,
   * when a recorded `"shutdown_date": "2026-12-11"` came due: the recording read raw and handed to
   * the code that drops a model past its date, on the real clock.
   */
  const LISTING = `{
  "object": "list",
  "data": [
    { "id": "model-a", "object": "model", "shutdown_date": "2026-12-11" },
    { "id": "model-b", "object": "model", "shutdown_date": "2027-01-14" },
    { "id": "model-c", "object": "model" }
  ]
}
`;
  const CAPABILITIES = `{ "model-a": { "tools": true }, "model-b": { "tools": false } }\n`;
  for (const at of ["expiry", "clean"]) {
    fixture(`${at}/tests/fixtures/listings/models.json`, LISTING);
    fixture(`${at}/tests/fixtures/listings/capabilities.json`, CAPABILITIES);
  }
  fixture(
    "expiry/tests/catalogue.test.ts",
    `const LISTINGS = \`\${import.meta.dir}/fixtures/listings/\`;
const listing = await Bun.file(\`\${LISTINGS}models.json\`).json();
const capabilities = await Bun.file(\`\${LISTINGS}capabilities.json\`).json();
test("the models a key may use are offered", async () => {
  const offered = await catalogue({ fetch: async () => Response.json(listing), capabilities }).list();
  expect(offered.map((model) => model.id)).toContain("model-a");
});
`,
  );
  fixture(
    "expiry/tests/routes.test.ts",
    `const FIXTURES = \`\${import.meta.dir}/fixtures/listings/\`;
const fixture = (name: string) => Bun.file(FIXTURES + name).json();
test("each provider's listing is read", async () => {
  const routes = { [OPENAI]: await fixture("models.json") };
  expect(await offeredFrom(routes)).toContain("model-b");
});
`,
  );
  fixture(
    "expiry/tests/endpoint.ts",
    `import { readFileSync } from "node:fs";
const LISTING = new URL("./fixtures/listings/models.json", import.meta.url);
export function startEndpoint() {
  return Bun.serve({
    port: 0,
    fetch(request) {
      if (new URL(request.url).pathname === "/v1/models")
        return new Response(readFileSync(LISTING));
      return new Response("not found", { status: 404 });
    },
  });
}
`,
  );
  fixture(
    "expiry/tests/picker.test.ts",
    `import listing from "./fixtures/listings/models.json";
test("the picker offers what the key may use", () => {
  expect(picker(listing).map((model) => model.id)).toContain("model-a");
});
`,
  );
  fixture(
    "expiry/tests/retired.test.ts",
    `import listing from "./fixtures/listings/models.json";
test("no model offered is past its date", () => {
  const gone = listing.data.filter((m) => m.shutdown_date && Date.parse(m.shutdown_date) < Date.now());
  expect(gone).toEqual([]);
});
`,
  );
  // The same recording, each way that holds on any day: the clock pinned; read through a loader that
  // moves its dates with the clock; judged as of a day written out; only its names picked out; and
  // a recorded answer with no end date, read raw.
  fixture(
    "clean/tests/catalogue-pinned.test.ts",
    `import { setSystemTime } from "bun:test";
const listing = await Bun.file(\`\${import.meta.dir}/fixtures/listings/models.json\`).json();
test("the models a key may use are offered, on the day it was recorded", async () => {
  setSystemTime(new Date("2026-12-10T12:00:00Z"));
  expect(await offered(listing)).toContain("model-a");
  setSystemTime();
});
`,
  );
  fixture(
    "clean/tests/catalogue-as-of.test.ts",
    `const LISTINGS = \`\${import.meta.dir}/fixtures/listings/\`;
const listing = asOfRecording(await Bun.file(\`\${LISTINGS}models.json\`).json());
test("the models a key may use are offered", async () => {
  expect(await offered(Response.json(listing))).toContain("model-a");
});
`,
  );
  fixture(
    "clean/tests/lifecycle.test.ts",
    `import { readFileSync } from "node:fs";
import { join } from "node:path";
const FIXTURES = join(import.meta.dir, "fixtures/listings");
const NOW = Date.parse("2026-12-10T12:00:00Z");
const json = (name: string) => JSON.parse(readFileSync(join(FIXTURES, name), "utf8"));
const listing = json("models.json");
test("a model is judged as of a day written out", () => {
  expect(classify(listing, "model-a", NOW).status).toBe("deprecated");
});
`,
  );
  fixture(
    "clean/tests/ids.test.ts",
    `import listing from "./fixtures/listings/models.json";
const ids = listing.data.map((model) => model.id);
test("every model is named", () => {
  expect(ids).toContain("model-a");
});
`,
  );
  fixture(
    "clean/tests/capabilities.test.ts",
    `const capabilities = await Bun.file(\`\${import.meta.dir}/fixtures/listings/capabilities.json\`).json();
test("a model's tools are read", () => {
  expect(supports(capabilities, "model-a")).toBe(true);
});
`,
  );
  /*
   * Waits with a deadline of their own, in each loop shape, in a test and in a helper beside the
   * tests: the shape that threw into the next test on 11 Dec 2026, when a wait's 5 s deadline raced
   * its test's own 5 s limit.
   */
  fixture(
    "waiting/deadlines.test.ts",
    `async function until(check: () => boolean, what: string) {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    if (check()) return;
    await Bun.sleep(10);
  }
  throw new Error(\`timed out waiting for \${what}\`);
}

test("the run finishes", async () => {
  const deadline = Date.now() + 8_000;
  while (!finished()) {
    if (Date.now() > deadline) throw new Error("the run never finished");
    await Bun.sleep(10);
  }
  const end = performance.now() + 2_000;
  for (;;) {
    if (seen() || performance.now() >= end) break;
    await Bun.sleep(10);
  }
  for (let by = Date.now() + 1_000; !ready() && Date.now() < by; ) await Bun.sleep(5);
  do {
    await Bun.sleep(5);
    if (kept() === wanted || Date.now() > deadline) return;
  } while (true);
});

test("the rows arrive", async () => {
  const deadline = Date.now() + 3_000;
  while (rows.length === 0 && deadline > Date.now()) await Bun.sleep(20);
  expect(rows).toHaveLength(1);
});
`,
  );
  fixture(
    "waiting/tests/poll.ts",
    `export async function waitForLine(output: () => string, text: string) {
  const deadline = Date.now() + 10_000;
  for (;;) {
    if (output().includes(text)) return;
    if (Date.now() > deadline) throw new Error(\`no line holding \${text}\`);
    await Bun.sleep(50);
  }
}
`,
  );
  // A wait with no clock of its own, and loops the clock is in but does not end: nothing. So is a
  // deadline loop in a file on Bun's fake clock, and in a program the tests start (under fixtures/).
  fixture(
    "clean/loops.test.ts",
    `import { waitUntil } from "./tests/wait-until";

test("waits on the state, with no clock of its own", async () => {
  await waitUntil(() => frames.length > 0, "a frame");
  while (!ready()) await Bun.sleep(10);
  for (let i = 0; i < 3; i++) stamps.push(Date.now());
  for (const at of [Date.now()]) expect(at).toBeGreaterThan(0);
  const started = Date.now();
  while (pending.length > 0) {
    if (pending[0].at < limit) pending.shift();
    else break;
  }
  if (Date.now() > started) note("later");
  await page.evaluate(\`while (Date.now() < until) {}\`);
  // while (Date.now() < deadline) is only a comment
});
`,
  );
  fixture(
    "clean/tests/wait-until.ts",
    `export async function waitUntil(check: () => boolean, what: string) {
  while (!check()) await Bun.sleep(50);
  return what;
}
`,
  );
  fixture(
    "fake/deadline.test.ts",
    `import { jest } from "bun:test";
test("fires after a minute", () => {
  jest.useFakeTimers();
  const started = Date.now();
  while (Date.now() < started + 60_000) jest.advanceTimersByTime(1_000);
});
`,
  );
  fixture(
    "clean/tests/fixtures/child.ts",
    `const deadline = Date.now() + 5_000;
while (Date.now() < deadline) await Bun.sleep(10);
`,
  );
  // FOUND ON CI (12 Dec 2026): a test of a CI script racing an image's build against its pull, its
  // clocks all in the processes it started.
  fixture(
    "childclock/tests/image-race.test.ts", // Timed on purpose: a shape the guard must see; nothing runs it.
    `import { expect, setDefaultTimeout, test } from "bun:test";
setDefaultTimeout(15_000);
const TEST_SCHEDULE = [1, 2, 4, 8];
const DOCKER = \`
sleep "$STAND_IN_DELAY"
case "$1" in
  pull)
    while [ "$PULL_HELD" = 1 ]; do sleep 0.05; done ;;
  compose)
    sleep 6 ;;
  probe)
    for i in 1 2 3; do curl -fs "$URL" && break; sleep 1; done
    timeout 3 cat "$FIFO" ;;
esac
\`;
test("the build failed, and the race asks nothing after it", async () => {
  const proc = Bun.spawn(["bash", "-c", step], {
    env: {
      ...process.env,
      E2E_STOP_GRACE_SECONDS: "1",
      E2E_PREBUILT_POLL_SCHEDULE: TEST_SCHEDULE.join(" "),
      CI_IMAGE_WAIT_SECONDS: "120",
      STAND_IN_DELAY: "0",
    },
  });
  expect(await proc.exited).toBe(0);
  expect(checksAfterRace()).toBeLessThanOrEqual(1);
});
`,
  );
  // The same race in the order the test sets: stand-ins held on files, timers of nothing or of longer
  // than the test, the one timer under test said to be, and words that only look like a wait.
  fixture(
    "clean/child-events.test.ts", // Timed on purpose: a shape the guard must pass; nothing runs it.
    `import { expect, setDefaultTimeout, test } from "bun:test";
setDefaultTimeout(15_000);
const NEVER = [600];
const STAND_IN = \`#!/usr/bin/env bash
while [ ! -e "$DIR/end-build" ]; do sleep 0.05; done
until [ -e "$DIR/go" ]; do sleep 0.1; done
sleep 300
echo "ssh host timeout 3 getent ahostsv4 example" > "$DIR/said"
\`;
test("the race, in the order the test sets", async () => {
  const proc = Bun.spawn(["bash", "-c", STAND_IN], {
    env: {
      ...process.env,
      E2E_STOP_GRACE_SECONDS: "0",
      E2E_PREBUILT_POLL_SCHEDULE: NEVER.join(" "),
      CI_IMAGE_WAIT_SECONDS: "120",
      // Timed on purpose: the stall window is what this tests; the stand-in stalls until stopped.
      E2E_STALL_SECONDS: "2",
    },
  });
  expect(await proc.exited).toBe(0);
});
test("a setting named for a time, given to no child", () => {
  const settings = { REQUEST_TIMEOUT_MS: 50 };
  expect(settings.REQUEST_TIMEOUT_MS).toBe(50);
});
`,
  );
  // FOUND ON CI (12 Dec 2026): a sign-in request given 40 ms to live, and a test that slept 25 ms
  // beside it and expected it still open; on a loaded runner the request had ended. As it was, and
  // the other shapes of the same sleep.
  fixture(
    "codetimer/sign-in.test.ts",
    `import { setTimeout as pause } from "node:timers/promises";
describe("the other answers", () => {
  function takeOverService() {
    return createSignInService({ store, ttlMs: 40 });
  }
  test("taking over starts the person's own time to sign in", async () => {
    const service = takeOverService();
    const request = await service.request({ site: "example.com" });
    await new Promise((resolve) => setTimeout(resolve, 25));
    const taken = await service.takeOver(request.id);
    expect(taken.expiresAt.getTime()).toBeGreaterThan(request.expiresAt.getTime());
  });
});
const LEASE_MS = 100;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
test("a lease held on the real clock", async () => {
  const broker = createBroker(Date.now, { options: { leaseMs: LEASE_MS } });
  await Bun.sleep(60);
  await sleep(50);
  await pause(30);
  expect(broker.held()).toBe(true);
});
`,
  );
  // The same tests, on a clock they set; and sleeps that cannot lose to a lifetime.
  fixture(
    "clean/code-timers.test.ts",
    `import { afterEach, setSystemTime } from "bun:test";
const START = Date.parse("2026-12-08T09:00:00.000Z");
afterEach(() => setSystemTime());
function takeOverService() {
  return createSignInService({ store, ttlMs: 40 });
}
test("taking over starts the person's own time to sign in", async () => {
  setSystemTime(START);
  const service = takeOverService();
  const request = await service.request({ site: "example.com" });
  setSystemTime(START + 25);
  const taken = await service.takeOver(request.id);
  expect(taken.expiresAt.getTime()).toBe(START + 25 + 40);
});
test("a request past its time is closed", async () => {
  const service = createSignInService({ store, ttlMs: 30 });
  await service.request({ site: "example.com" });
  await Bun.sleep(60);
  expect(await service.pending()).toEqual([]);
});
test("a lease in another test", async () => {
  createBroker(Date.now, { leaseMs: 100 });
});
test("a sleep beside no lifetime", async () => {
  await Bun.sleep(60);
});
async function rows(count: number) {
  for (let tries = 0; tries < 100; tries += 1) {
    if ((await read()).length >= count) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
test("a poll's own pace, a runner's limits and a yield", async () => {
  createBroker(Date.now, { leaseMs: 10_000 });
  await rows(2);
  await Bun.sleep(5);
  await waitFor(() => expect(shown()).toBe(true), { timeout: 100 });
  await database.end({ timeout: 80 });
  await Bun.sleep(50);
});
test.each([1, 2])("a handover per table row, %i", async () => {
  build({ handoverTimeoutMs: 150 });
});
test("a watch that checks until stopped", async () => {
  await Bun.sleep(60);
});
test("a server's idle limit, in seconds", async () => {
  Bun.serve({ port: 0, idleTimeout: 60, fetch: () => new Response("ok") });
  await Bun.sleep(50);
});
test("a stall that is the input", async () => {
  watch({ lagWindowMs: 100 });
  // Timed on purpose: the stall is what the metrics measure, and a longer one reads the same.
  await Bun.sleep(50);
});
`,
  );
  fixture(
    "dbclock/trail.test.ts",
    `import { gte, sql } from "drizzle-orm";
const startedAt = new Date();
test("the change is on the trail", async () => {
  const since = new Date();
  await save();
  const rows = await database.select().from(auditEvents).where(gte(auditEvents.createdAt, since));
  expect(rows).toHaveLength(1);
});
test("with a second of slack", async () => {
  await database.select().from(auditEvents).where(gte(auditEvents.createdAt, new Date(Date.now() - 1000)));
});
test("in SQL", async () => {
  await database.select().from(auditEvents).where(sql\`\${auditEvents.createdAt} >= \${startedAt.toISOString()}\`);
  await raw\`select count(*) from audit_events where created_at > \${startedAt}\`;
});
test("as a bound on the row's time", async () => {
  const pressed = Date.now();
  await press();
  expect(Date.parse(row.createdAt)).toBeGreaterThan(pressed - 5_000);
});
`,
  );
  fixture(
    "clean/db-clock.test.ts",
    `import { gt, gte, sql } from "drizzle-orm";
import { databaseNow } from "./support/database-clock";
test("the change is on the trail, read on the database's clock", async () => {
  const since = new Date(await databaseNow(database));
  await save();
  await database.select().from(auditEvents).where(gte(auditEvents.createdAt, since));
  await database.select().from(auditEvents).where(sql\`\${auditEvents.createdAt} >= \${since}\`);
  await database.select().from(workItems).where(sql\`\${workItems.updatedAt} > \${workItems.createdAt}\`);
  await database.select().from(workItems).where(gt(workItems.updatedAt, new Date()));
  await database.insert(auditEvents).values({ createdAt: new Date() });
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
    // FOUND ON CI (12 Dec 2026): a difference in brackets, scaled to seconds and carried out of a
    // helper by name or as an object's property, or rounded inside a call.
    [37, "elapsed", "toBeLessThan"],
    [48, "elapsed", "toBeLessThan"],
    [52, "remaining", "toBeLessThanOrEqual"],
  ]);
});

test("a time carried through a helper, an object or a collection is seen: returned, as a key, pushed, mapped, spread into Math.max, and destructured", () => {
  const hits = scanTree(FIXTURES).filter((o) => o.file.startsWith("carried/"));
  expect(hits.map((o) => [o.line, o.role, o.expression])).toEqual([
    [30, "elapsed", "expect(slowest).toBeLessThan(150)"],
    [
      35,
      "elapsed",
      "expect(Math.max(...refused.map((each)=>each.ms))).toBeLessThan(250)",
    ],
    [37, "elapsed", "expect(took).toBeLessThan(100)"],
    [38, "elapsed", 'expect((awaittimed("/light")).ms).toBeLessThan(100)'],
    [41, "elapsed", "expect(p95(quiet)).toBeLessThan(100)"],
    [47, "elapsed", "expect(ms).toBeLessThan(1_000)"],
    [
      51,
      "remaining",
      "expect(minutesOut(awaitstore.get())).toBeLessThanOrEqual(240)",
    ],
    [62, "elapsed", "expect(awaitserver.measure()).toBeLessThan(500)"],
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
    // A type argument with parentheses in it hides nothing.
    [35, "watchdog", "setTimeout"],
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

test("a time made off the real clock, written out by a formatter and asserted on, is seen, through names made from it", () => {
  const hits = scanTree(FIXTURES).filter((o) => o.file.startsWith("around/"));
  expect(hits.map((o) => [o.line, o.role, o.matcher])).toEqual([
    [5, "around-now", "relativeTime"],
    [6, "around-now", "relativeTime"],
    [7, "around-now", "sayClock"],
    [8, "around-now", "timeOfDay"],
    [9, "around-now", "shortWhen"],
    [12, "around-now", "dayAndTime"],
  ]);
});

test("a clock started off the real clock and stepped by less than a day, in a test that counts days, is seen at each step", () => {
  const hits = scanTree(FIXTURES).filter((o) => o.file.startsWith("sameday/"));
  expect(hits.map((o) => [o.line, o.role, o.expression])).toEqual([
    [5, "same-day", "clock.now=at+10*DAY+60_000"],
    [8, "same-day", "clock.now+=60_000"],
    [20, "same-day", "clock.now=refusedFrom+1000"],
  ]);
});

test("a recorded answer's end dates read raw and handed to code on the real clock are seen: inline, through a helper, in a server's handler, imported, and read by the test itself", () => {
  const hits = scanTree(FIXTURES).filter((o) => o.file.startsWith("expiry/"));
  expect(hits.map((o) => [o.file, o.line, o.role, o.matcher])).toEqual([
    ["expiry/tests/catalogue.test.ts", 2, "fixture-date", "models.json"],
    ["expiry/tests/endpoint.ts", 8, "fixture-date", "models.json"],
    ["expiry/tests/picker.test.ts", 1, "fixture-date", "models.json"],
    ["expiry/tests/retired.test.ts", 1, "fixture-date", "models.json"],
    ["expiry/tests/routes.test.ts", 2, "fixture-date", "models.json"],
  ]);
  // The fields that carry an end date, by any provider's name for them; a field merely named so, or
  // a date that ends nothing, is not one.
  expect(
    endFields(
      `{ "shutdown_date": "2026-12-11", "retires_at": "2027-01-22T00:00:00Z", "deprecated": true, "created": 1790000000, "expires_at": 1796083200 }`,
    ),
  ).toEqual(["shutdown_date", "retires_at", "expires_at"]);
});

test("every wait bounded by a deadline of its own is seen, in each loop shape, in a test and in a helper beside the tests", () => {
  const hits = scanTree(FIXTURES).filter((o) => o.file.startsWith("waiting/"));
  expect(hits.map((o) => [o.file, o.line, o.role, o.matcher])).toEqual([
    ["waiting/deadlines.test.ts", 3, "deadline", "while"],
    ["waiting/deadlines.test.ts", 13, "deadline", "if…throw"],
    ["waiting/deadlines.test.ts", 18, "deadline", "if…break"],
    ["waiting/deadlines.test.ts", 21, "deadline", "for"],
    ["waiting/deadlines.test.ts", 24, "deadline", "if…return"],
    ["waiting/deadlines.test.ts", 30, "deadline", "while"],
    ["waiting/tests/poll.ts", 5, "deadline", "if…throw"],
  ]);
  expect(hits[0]?.expression).toBe("while(Date.now()<deadline)");
  expect(hits[0]?.context).toEqual([]);
  expect(hits[1]?.context).toEqual(['"the run finishes"']);
});

test("a clock in a process the test starts is seen: a time handed to the child, and shell that waits", () => {
  // A finding's words, put together so that no string here is shell this guard reads as a wait.
  const wait = (word: string, length: string) => `${word} ${length}`;
  const hits = scanTree(FIXTURES)
    .filter((o) => o.file.startsWith("childclock/"))
    .sort((a, b) => a.line - b.line);
  expect(hits.map((o) => [o.line, o.role, o.matcher, o.expression])).toEqual([
    // A stand-in slowed by a length the test cannot read, and one "that takes a while".
    [5, "shell-timer", "sleep", wait("sleep", '"$STAND_IN_DELAY"')],
    [10, "shell-timer", "sleep", wait("sleep", "6")],
    // A counted poll, which is a deadline, and a timeout.
    [12, "shell-timer", "sleep in a for loop", wait("sleep", "1")],
    [13, "shell-timer", "timeout", wait("timeout", "3")],
    // The child's grace and its poll schedule, read through the name it was built from; not the
    // wait longer than the test (120 s), nor the delay of nothing.
    [20, "child-timer", "E2E_STOP_GRACE_SECONDS", 'E2E_STOP_GRACE_SECONDS:"1"'],
    [
      21,
      "child-timer",
      "E2E_PREBUILT_POLL_SCHEDULE",
      'E2E_PREBUILT_POLL_SCHEDULE:TEST_SCHEDULE.join("")',
    ],
  ]);
  expect(hits[4]?.context).toEqual([
    '"the build failed, and the race asks nothing after it"',
  ]);
  // Each is held both ways like every other shape: listed, it passes; fixed, the listing is stale.
  expect(unmatched(hits, hits)).toEqual([]);
});

test("a real sleep shorter than a lifetime the same test hands to code is seen: through a helper, a sleep helper, timers/promises and a nested option", () => {
  const hits = scanTree(FIXTURES).filter((o) =>
    o.file.startsWith("codetimer/"),
  );
  expect(hits.map((o) => [o.line, o.role, o.matcher, o.expression])).toEqual([
    [
      9,
      "code-timer",
      "setTimeout against a 40 ms lifetime on line 4",
      "setTimeout(resolve,25)",
    ],
    [
      18,
      "code-timer",
      "Bun.sleep against a 100 ms lifetime on line 17",
      "Bun.sleep(60)",
    ],
    [
      19,
      "code-timer",
      "sleep against a 100 ms lifetime on line 17",
      "sleep(50)",
    ],
    [
      20,
      "code-timer",
      "pause against a 100 ms lifetime on line 17",
      "pause(30)",
    ],
  ]);
  expect(hits[0]?.context).toEqual([
    '"the other answers"',
    '"taking over starts the person\'s own time to sign in"',
  ]);
  // Held both ways like every other shape: listed, it passes; fixed, the listing is stale.
  expect(unmatched(hits, hits)).toEqual([]);
});

test("a time the database stamped, compared with this process's clock, is seen: in a query, in SQL, and as an assertion's bound, inline and through a name", () => {
  const hits = scanTree(FIXTURES).filter((o) => o.file.startsWith("dbclock/"));
  expect(hits.map((o) => [o.line, o.role, o.matcher, o.expression])).toEqual([
    [6, "db-clock", "gte", "gte(auditEvents.createdAt,since)"],
    [
      10,
      "db-clock",
      "gte",
      "gte(auditEvents.createdAt,newDate(Date.now()-1000))",
    ],
    [
      13,
      "db-clock",
      "sql",
      `\${auditEvents.createdAt}>=\${startedAt.toISOString()}`,
    ],
    [14, "db-clock", "sql", `created_at>\${startedAt}`],
    [
      19,
      "db-clock",
      "toBeGreaterThan",
      "expect(Date.parse(row.createdAt)).toBeGreaterThan(pressed-5_000)",
    ],
  ]);
  expect(hits[0]?.context).toEqual(['"the change is on the trail"']);
  // Held both ways like every other shape: listed, it passes; fixed, the listing is stale.
  expect(unmatched(hits, hits)).toEqual([]);
});

test("a deadline wait is reported by the same check as every other shape, and its allowance is held both ways", () => {
  const source = `test("t", async () => {
  const deadline = Date.now() + 5_000;
  while (!done() && Date.now() < deadline) await Bun.sleep(10);
});
`;
  const found = deadlineLoopsIn("x.test.ts", source);
  expect(found.map((o) => [o.role, o.matcher, o.expression])).toEqual([
    ["deadline", "while", "while(!done()&&Date.now()<deadline)"],
  ]);
  // Listed, it passes. Unlisted, it fails; and a listing whose loop is gone is stale, the same way.
  expect(unmatched(found, found)).toEqual([]);
  expect(unmatched(found, [])).toEqual(found);
  const fixed = deadlineLoopsIn(
    "x.test.ts",
    source.replace("&& Date.now() < deadline", ""),
  );
  expect(fixed).toEqual([]);
  expect(unmatched(found, fixed)).toEqual(found);
});

test("a lower bound on elapsed, an exact bracket, what a helper hands back beside a time, a count of times, a time an hour back, an order of events, a string, a fake clock, a poll's sleep, a race of events, a page's script, a constant pin, a named time of day, a recording judged as of a fixed day, a wait with no clock of its own, a program the tests start, a child's stand-ins held on files, a timer said to be on purpose, a lifetime on a clock the test sets, a sleep that outlasts its lifetime or shares no test with one, a poll's own pace and a runner's limits, and a row's time read on the database's own clock are nothing", () => {
  expect(
    report(
      scanTree(FIXTURES).filter(
        (o) =>
          !o.file.startsWith("deep/") &&
          !o.file.startsWith("carried/") &&
          !o.file.startsWith("racing/") &&
          !o.file.startsWith("pinned/") &&
          !o.file.startsWith("dated/") &&
          !o.file.startsWith("around/") &&
          !o.file.startsWith("sameday/") &&
          !o.file.startsWith("expiry/") &&
          !o.file.startsWith("waiting/") &&
          !o.file.startsWith("childclock/") &&
          !o.file.startsWith("codetimer/") &&
          !o.file.startsWith("dbclock/"),
      ),
    ),
  ).toEqual([]);
  expect(testFiles(FIXTURES).map((f) => f.slice(FIXTURES.length + 1))).toEqual([
    "around/time-text.test.ts",
    "carried/through-helpers.test.ts",
    "childclock/tests/image-race.test.ts",
    "clean/ca-warning-midday.test.ts",
    "clean/carried.test.ts",
    "clean/child-events.test.ts",
    "clean/code-timers.test.ts",
    "clean/db-clock.test.ts",
    "clean/expected-alike.test.ts",
    "clean/fixed-now.test.ts",
    "clean/loops.test.ts",
    "clean/pinned.test.ts",
    "clean/steady.test.ts",
    "clean/tests/capabilities.test.ts",
    "clean/tests/cards-from-now.test.tsx",
    "clean/tests/cards-pinned.test.tsx",
    "clean/tests/cards.calls.ts",
    "clean/tests/catalogue-as-of.test.ts",
    "clean/tests/catalogue-pinned.test.ts",
    "clean/tests/ids.test.ts",
    "clean/tests/lifecycle.test.ts",
    "clean/tests/titled.test.tsx",
    "clean/tests/wait-until.ts",
    "clean/time-text-pinned.test.ts",
    "clean/ttl.test.ts",
    "clean/waits.test.ts",
    "codetimer/sign-in.test.ts",
    "dated/tests/cards.calls.ts",
    "dated/tests/cards.test.tsx",
    "dbclock/trail.test.ts",
    "deep/flaky.test.ts",
    "expiry/tests/catalogue.test.ts",
    "expiry/tests/endpoint.ts",
    "expiry/tests/picker.test.ts",
    "expiry/tests/retired.test.ts",
    "expiry/tests/routes.test.ts",
    "fake/clock.test.ts",
    "fake/deadline.test.ts",
    "pinned/tests/clock-helper.ts",
    "pinned/two-clocks.test.ts",
    "racing/limits.test.ts",
    "sameday/ca-warning.test.ts",
    "waiting/deadlines.test.ts",
    "waiting/tests/poll.ts",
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

test("the report names every offence, in every file, sorted by file and line", () => {
  const two =
    'test("t", () => {\n  expect(Date.now() - s).toBeLessThan(9);\n  expect(Date.now() - t).toBeLessThan(9);\n});';
  expect(
    report([
      ...offencesIn("z.test.ts", two),
      ...offencesIn("a.test.ts", two),
    ]).map((line) => line.split("  ")[0]),
  ).toEqual(["a.test.ts:2", "a.test.ts:3", "z.test.ts:2", "z.test.ts:3"]);
});

/*
 * THE GUARD READS A FILE IN TIME THAT GROWS WITH ITS SIZE, NOT ITS SQUARE. A literal blanked to
 * spaces (a recorded answer, a stand-in's script) is one long run of them in the code the guard
 * reads, and a cast's pattern tried over a value at every one of its spaces took 1.5 s over 48 kB
 * and 23 s over 195 kB on a laptop (17 Dec 2026), on top of every file being blanked once per rule:
 * 26 s of CPU over a repository that carries this guard, past the whole-tree test's 60 s on a busy
 * 2-core runner. This file holds 400 kB of such a literal and must be read inside this file's own
 * limit (15 s), with its one offence still found: the cost of reading it, not a bound on a clock.
 * Main's guard took 139 s over it.
 */
test("a test file holding a long recorded literal is read in the test's own limit, and its offence still found", () => {
  const dir = mkdtempSync(join(tmpdir(), "real-clock-bounds-long-"));
  try {
    const recorded = Array.from(
      { length: 8_000 },
      (_, i) => `line ${i} of what a stand-in printed, as it was recorded`,
    ).join("\n");
    writeFileSync(
      join(dir, "recorded.test.ts"),
      [
        'import { expect, test } from "bun:test";',
        `const RECORDED = \`${recorded}\`;`,
        'test("reads it back", async () => {',
        "  const started = Date.now();",
        "  await read(RECORDED);",
        "  expect(Date.now() - started).toBeLessThan(2_000);",
        "});",
        "",
      ].join("\n"),
      "utf8",
    );
    const hits = scanTree(dir);
    expect(hits.map((o) => [o.file, o.line, o.role, o.matcher])).toEqual([
      ["recorded.test.ts", 8_005, "elapsed", "toBeLessThan"],
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
