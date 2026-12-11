import { setSystemTime } from "bun:test";
import {
  environmentManager,
  isServer,
  type TimeoutProvider,
  timeoutManager,
} from "@tanstack/react-query";
import { act } from "@testing-library/react";

/**
 * A clock for TanStack Query's own timers (a read's `refetchInterval`, `staleTime` and `gcTime`),
 * moved on by hand, so a test can count the reads an hour of polling makes without waiting an hour.
 *
 * Through TanStack's own `timeoutManager.setTimeoutProvider`, which is there for exactly this. Bun's
 * fake timers can't stand in: under happy-dom the global timers are the page's, which keep real time.
 */
type Timer = { at: number; every?: number; run: () => void };

/** The platform's own timers, as TanStack uses them by default. */
const PLATFORM: TimeoutProvider = {
  setTimeout: (run, delay) => setTimeout(run, delay),
  clearTimeout: (id) => clearTimeout(id as never),
  setInterval: (run, delay) => setInterval(run, delay),
  clearInterval: (id) => clearInterval(id as never),
};

/** Hand TanStack `provider`. It warns, in development, of a switch after its timers ran: here that is the point. */
function provide(provider: TimeoutProvider) {
  const warn = console.error;
  console.error = () => {};
  try {
    timeoutManager.setTimeoutProvider(provider);
  } finally {
    console.error = warn;
  }
}

/**
 * `moveDate`: move `Date` with the clock too (Bun's `setSystemTime`), for code that times itself by
 * `Date.now()` as well as by TanStack's timers.
 */
/** Where a `moveDate` clock starts: a fixed instant, not a real reading. */
export const QUERY_CLOCK_START = Date.UTC(2026, 11, 10, 9, 0, 0);

export function queryClock({ moveDate = false }: { moveDate?: boolean } = {}) {
  let now = 0;
  const tell = () => {
    if (moveDate) setSystemTime(new Date(QUERY_CLOCK_START + now));
  };
  // Pinned at once, to a constant, so the code and the test read one clock: pinned at a real reading
  // instead, code that read the real clock a millisecond later saw each move a millisecond short
  // (tests/real-clock-bounds.test.ts).
  tell();
  let next = 0;
  const timers = new Map<number, Timer>();
  const add = (run: () => void, delay: number | undefined, every?: number) => {
    next += 1;
    timers.set(next, {
      at: now + (delay ?? 0),
      ...(every === undefined ? {} : { every }),
      run,
    });
    return next;
  };
  const remove = (id: unknown) => {
    timers.delete(id as number);
  };
  /*
   * TanStack decides once, as it loads, whether it runs in a browser, and before the page this test
   * registers it decided not, which turns every `refetchInterval` off. Told so here, it polls.
   */
  environmentManager.setIsServer(() => false);
  provide({
    setTimeout: (run, delay) => add(run, delay),
    clearTimeout: remove,
    setInterval: (run, delay) => add(run, delay, Math.max(delay ?? 0, 1)),
    clearInterval: remove,
  });
  return {
    /** Move the clock on by `ms`, firing each timer due on the way and letting what it started answer. */
    async pass(ms: number): Promise<void> {
      const end = now + ms;
      for (;;) {
        let due: [number, Timer] | undefined;
        for (const entry of timers)
          if (entry[1].at <= end && (!due || entry[1].at < due[1].at))
            due = entry;
        if (!due) break;
        const [id, timer] = due;
        now = timer.at;
        tell();
        if (timer.every === undefined) timers.delete(id);
        else timer.at += timer.every;
        await act(async () => {
          timer.run();
          for (let turn = 0; turn < 50; turn += 1) await Promise.resolve();
        });
      }
      now = end;
      tell();
      // A response's body is read on a task of its own: one real turn lets what was asked answer.
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
        for (let turn = 0; turn < 50; turn += 1) await Promise.resolve();
      });
    },
    /** Hand TanStack its own timers back, and its own reading of where it runs. */
    stop() {
      timers.clear();
      if (moveDate) setSystemTime();
      environmentManager.setIsServer(() => isServer);
      provide(PLATFORM);
    },
  };
}
