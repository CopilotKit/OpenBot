import {
  afterEach,
  describe,
  expect,
  jest,
  setSystemTime,
  test,
} from "bun:test";
import {
  type Ask,
  cachedSummary,
  FIRST_WAIT_MS,
  forgetSummaries,
  IDLE_MS,
  LONGEST_WAIT_MS,
  MOST_FAILED_SUMMARIES,
  SummariesStoppedError,
  transcriptOf,
  useSummaryJitter,
} from "./context-summary";

/**
 * A SUMMARY IS CUT ONLY WHEN IT GOES QUIET, AND A CONVERSATION WHOSE SUMMARIES KEEP FAILING WAITS,
 * THEN TRIES AGAIN: NEVER STOPS FOR GOOD.
 *
 * FOUND ON OPENBOT CLOUD (1.3.2, 24-25 Dec 2026): a summary attempt was bounded by 180 seconds in
 * all, so big summaries were cut while the model was still writing them, and three such cuts stopped
 * the conversation summarizing for the rest of the process. Claude Code bounds a streamed answer by
 * silence alone (code.claude.com/docs/en/network-config, "Streaming idle watchdogs"), and its
 * three-failure breaker lasts only as long as its session.
 *
 * On Bun's fake clock, at the real limits: minutes of model time pass in no real time.
 */

const room = 50_000;
const START = Date.parse("2026-12-24T12:00:00Z");

let undo: (() => void)[] = [];
afterEach(() => {
  for (const back of undo.reverse()) back();
  undo = [];
  jest.useRealTimers();
  setSystemTime();
  forgetSummaries();
});

/** Lets every promise the last timers released run. */
async function settle(): Promise<void> {
  for (let n = 0; n < 20; n += 1) await Promise.resolve();
}

/** Moves the fake clock `ms` forward a second at a time, letting each step's promises run. */
async function advance(ms: number): Promise<void> {
  for (let gone = 0; gone < ms; gone += 1_000) {
    jest.advanceTimersByTime(1_000);
    await settle();
  }
}

/**
 * Waits `ms` on the (fake) clock, then stops if the call was ended meanwhile. A summarizer that
 * never looks at its signal is ended all the same (the watch ends the call, not the summarizer).
 */
async function pause(ms: number, signal: AbortSignal): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
  signal.throwIfAborted();
}

/** Where a promise has got to, read without waiting on it. */
function watch<T>(promise: Promise<T>) {
  const state: { value?: T; error?: unknown; done: boolean } = { done: false };
  promise.then(
    (value) => Object.assign(state, { value, done: true }),
    (error) => Object.assign(state, { error, done: true }),
  );
  return state;
}

describe("a summary's call", () => {
  test("still streaming long past the old 180 s total is taken whole", async () => {
    jest.useFakeTimers();
    // A word a minute for twelve minutes: four times the old total, never quiet for the limit.
    const streaming: Ask = async (_instructions, _text, signal, heard) => {
      let said = "";
      for (let at = 0; at < 12; at += 1) {
        await pause(60_000, signal);
        said += `word${at} `;
        heard();
      }
      return said;
    };
    const made = watch(
      cachedSummary("Person: the earlier part", streaming, room, {
        conversation: `c-${crypto.randomUUID()}`,
      }),
    );
    await advance(12 * 60_000 + 1_000);
    expect(made.error).toBeUndefined();
    expect(made.done).toBe(true);
    expect(made.value?.trim().split(" ")).toHaveLength(12);
  });

  test("that goes quiet part way is ended at the idle limit, and what it said is never taken", async () => {
    jest.useFakeTimers();
    const quietAfterTwo: Ask = async (_i, _t, signal, heard) => {
      await pause(30_000, signal);
      heard();
      await pause(30_000, signal);
      heard();
      // Then nothing for an hour, ignoring its signal, as a hung connection would.
      await new Promise((resolve) => setTimeout(resolve, 60 * 60_000));
      return "word0 word1 ";
    };
    const made = watch(
      cachedSummary("Person: another earlier part", quietAfterTwo, room, {
        conversation: `c-${crypto.randomUUID()}`,
      }),
    );
    await advance(60_000 + IDLE_MS - 2_000);
    expect(made.done).toBe(false);
    await advance(3_000);
    expect(made.done).toBe(true);
    expect(made.value).toBeUndefined();
    expect(made.error).toMatchObject({ name: "TimeoutError" });
  });

  test("that never answers at all is ended by the first-answer deadline", async () => {
    jest.useFakeTimers();
    const silent: Ask = (_i, _t, signal) =>
      pause(60 * 60_000, signal).then(() => "late");
    const made = watch(
      cachedSummary("Person: a third earlier part", silent, room, {
        conversation: `c-${crypto.randomUUID()}`,
      }),
    );
    await advance(181_000);
    expect(made.done).toBe(true);
    expect(made.error).toMatchObject({ name: "TimeoutError" });
  });
});

describe("a conversation whose summaries keep failing", () => {
  test("waits after three failures, asks again after the wait, waits longer, never past an hour", async () => {
    undo.push(useSummaryJitter(() => 0.999_999));
    let now = START;
    setSystemTime(new Date(now));
    const conversation = `c-${crypto.randomUUID()}`;
    let asked = 0;
    const failing: Ask = async () => {
      asked += 1;
      throw new Error("overloaded");
    };
    const waits: number[] = [];
    let step = 0;
    const attempt = (ask: Ask) => {
      step += 1;
      return cachedSummary(`Person: step ${step}`, ask, room, {
        conversation,
        onStopped: (ms) => {
          waits.push(ms);
        },
      });
    };

    for (let n = 0; n < MOST_FAILED_SUMMARIES; n += 1)
      await expect(attempt(failing)).rejects.toThrow("overloaded");
    expect(asked).toBe(MOST_FAILED_SUMMARIES);
    expect(waits).toHaveLength(1);
    expect(waits[0]).toBeLessThanOrEqual(FIRST_WAIT_MS);
    expect(waits[0]).toBeGreaterThanOrEqual(FIRST_WAIT_MS / 2);

    // Inside the wait: not asked.
    await expect(attempt(failing)).rejects.toBeInstanceOf(
      SummariesStoppedError,
    );
    expect(asked).toBe(MOST_FAILED_SUMMARIES);

    // Past it: asked once more; that failure waits longer, and the waits stop growing at an hour.
    for (let n = 0; n < 8; n += 1) {
      now += (waits.at(-1) ?? 0) + 1;
      setSystemTime(new Date(now));
      await expect(attempt(failing)).rejects.toThrow("overloaded");
    }
    expect(asked).toBe(MOST_FAILED_SUMMARIES + 8);
    expect(waits[1]).toBeGreaterThan(waits[0] ?? 0);
    expect(Math.max(...waits)).toBeLessThanOrEqual(LONGEST_WAIT_MS);
    expect(waits.at(-1)).toBeGreaterThanOrEqual(LONGEST_WAIT_MS / 2);

    // A summary made starts the count again: the next failure does not wait.
    now += (waits.at(-1) ?? 0) + 1;
    setSystemTime(new Date(now));
    expect(await attempt(async () => "made")).toBe("made");
    const before = waits.length;
    await expect(attempt(failing)).rejects.toThrow("overloaded");
    expect(waits).toHaveLength(before);
    await expect(attempt(failing)).rejects.toThrow("overloaded");
  });
});

describe("transcriptOf", () => {
  test("keeps non-empty entries ending with a colon and drops blank ones", () => {
    const out = transcriptOf([
      { role: "user", text: "Here are the requirements:" },
      { role: "assistant", text: "I checked the database and found:\n" },
      { role: "tool", tool: "read_file", text: "Status:" },
      { role: "assistant", tool: "search", text: "   " },
      { role: "user", text: "" },
      { role: "user", text: ":" },
      { role: "user", text: "Normal message." },
    ]);
    expect(out).toBe(
      [
        "Person: Here are the requirements:",
        "Assistant: I checked the database and found:",
        "Result of read_file: Status:",
        "Person: :",
        "Person: Normal message.",
      ].join("\n\n"),
    );
  });
});
