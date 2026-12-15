import { expect, test } from "bun:test";
import {
  connectScreen,
  type ScreenSocket,
} from "../src/lib/computers/screen-connection";

/** `random` is each retry's draw: 1 by default, so every wait is the whole of its ceiling. */
function rig(random: () => number = () => 1) {
  const sockets: ScreenSocket[] = [];
  const timers: { run: () => void; delay: number; cancelled: boolean }[] = [];
  const statuses: string[] = [];
  let verified = false;
  let stopped = 0;
  const control = connectScreen({
    open: () => {
      const socket: ScreenSocket = {
        onopen: null,
        onclose: null,
        onerror: null,
        onmessage: null,
        close: () => undefined,
      };
      sockets.push(socket);
      return socket;
    },
    schedule: (run, delay) => {
      const timer = { run, delay, cancelled: false };
      timers.push(timer);
      return () => {
        timer.cancelled = true;
      };
    },
    verifyOwnership: async () => verified,
    onReady: (ready) => statuses.push(ready ? "ready" : "blocked"),
    onProblem: (problem) => {
      if (problem) statuses.push(problem);
    },
    onDisconnect: () => {
      stopped++;
    },
    onMessage: () => undefined,
    random,
  });
  return {
    sockets,
    timers,
    statuses,
    control,
    verify: () => {
      verified = true;
    },
    stopped: () => stopped,
  };
}

test("connection loss disables input, retries boundedly, then asks for Retry", async () => {
  const r = rig();
  r.sockets[0]?.onopen?.();
  r.sockets[0]?.onclose?.();
  // Blocked, and nothing more: a retry in progress is not a problem (see the reconnecting test).
  expect(r.statuses.at(-1)).toBe("blocked");
  for (let i = 0; i < 5; i++) {
    r.timers[i]?.run();
    r.sockets[i + 1]?.onclose?.();
  }
  expect(r.timers.map((t) => t.delay)).toEqual([500, 1000, 2000, 4000, 8000]);
  expect(r.statuses.at(-1)).toContain("Retry");
  expect(r.stopped()).toBe(6);
  r.control.stop();
});

test("each retry waits a random time under its ceiling, so screens a deploy dropped don't all come back at once", () => {
  const r = rig(() => 0.5);
  r.sockets[0]?.onopen?.();
  r.sockets[0]?.onclose?.();
  for (let i = 0; i < 5; i++) {
    r.timers[i]?.run();
    r.sockets[i + 1]?.onclose?.();
  }
  expect(r.timers.map((t) => t.delay)).toEqual([250, 500, 1000, 2000, 4000]);
  r.control.stop();
});

test("a reconnect that shows the screen again restores the whole retry budget", async () => {
  const r = rig();
  const frame = { data: JSON.stringify({ type: "frame", data: "AA==" }) };
  await r.sockets[0]?.onopen?.();
  for (let i = 0; i < 6; i++) {
    r.sockets[i]?.onmessage?.(frame);
    r.sockets[i]?.onclose?.();
    r.timers[i]?.run();
    await r.sockets[i + 1]?.onopen?.();
  }
  expect(r.timers.map((t) => t.delay)).toEqual([500, 500, 500, 500, 500, 500]);
  expect(r.statuses.some((status) => status.includes("Retry"))).toBe(false);
  // A reconnect still asks who holds the computer before input is ready.
  expect(r.statuses.at(-1)).toBe("blocked");
  r.control.stop();
});

test("reconnect reacquires ownership before input becomes ready", async () => {
  const r = rig();
  r.sockets[0]?.onclose?.();
  r.timers[0]?.run();
  await r.sockets[1]?.onopen?.();
  expect(r.statuses.at(-1)).toBe("blocked");
  r.control.stop();
});

test("a superseded viewer stays stopped until explicit Retry", () => {
  const r = rig();
  r.sockets[0]?.onmessage?.({
    data: JSON.stringify({
      type: "error",
      error:
        "This screen is now being watched somewhere else, so it stopped here.",
    }),
  });
  r.sockets[0]?.onclose?.();
  expect(r.timers).toHaveLength(0);
  expect(r.statuses.at(-1)).toContain("watched somewhere else");
  r.control.stop();
});

/*
 * A blip is a badge, not an overlay. Every brief drop used to report "Reconnecting to the live
 * screen…" as a problem, and the view drew problems as a panel over the screen with a Retry button,
 * so a routine reconnect looked exactly like a dead connection.
 */
test("a drop being retried reports reconnecting, and no problem until the retries run out", async () => {
  const sockets: ScreenSocket[] = [];
  const timers: (() => void)[] = [];
  const problems: (string | null)[] = [];
  const reconnecting: boolean[] = [];
  connectScreen({
    open: () => {
      const socket: ScreenSocket = {
        onopen: null,
        onclose: null,
        onerror: null,
        onmessage: null,
        close: () => undefined,
      };
      sockets.push(socket);
      return socket;
    },
    schedule: (run) => {
      timers.push(run);
      return () => undefined;
    },
    verifyOwnership: async () => false,
    onReady: () => undefined,
    onProblem: (problem) => problems.push(problem),
    onReconnecting: (value) => reconnecting.push(value),
    onDisconnect: () => undefined,
    onMessage: () => undefined,
  });

  await sockets[0]?.onopen?.();
  sockets[0]?.onclose?.();
  expect(reconnecting.at(-1)).toBe(true);
  expect(problems.filter(Boolean)).toEqual([]);

  // Back on the first retry: the badge goes, and nothing was ever drawn over the screen.
  timers[0]?.();
  await sockets[1]?.onopen?.();
  expect(reconnecting.at(-1)).toBe(false);
  expect(problems.filter(Boolean)).toEqual([]);

  // Gone for good: only now is it a problem, and the badge is cleared with it.
  for (let i = 1; i <= 6; i++) {
    sockets[i]?.onclose?.();
    timers[i]?.();
  }
  expect(reconnecting.at(-1)).toBe(false);
  expect(problems.at(-1)).toContain("Retry");
});

/*
 * A socket that never opens and never closes (a computer that keeps crashing, a connection held half open) had no
 * deadline: the terminal said "Reconnecting…" for as long as the browser cared to wait, and the backoff never ran.
 * Each attempt now gives up at its own deadline and counts as a drop.
 */
test("an attempt that never opens is given up at its deadline, and the next one runs", () => {
  const sockets: (ScreenSocket & { closed: boolean })[] = [];
  const retries: { run: () => void; delay: number }[] = [];
  const deadlines: { run: () => void; delay: number; cancelled: boolean }[] =
    [];
  const reconnecting: boolean[] = [];
  const problems: (string | null)[] = [];
  const control = connectScreen({
    open: () => {
      const socket = {
        onopen: null,
        onclose: null,
        onerror: null,
        onmessage: null,
        closed: false,
        close: () => {
          socket.closed = true;
        },
      } as ScreenSocket & { closed: boolean };
      sockets.push(socket);
      return socket;
    },
    schedule: (run, delay) => {
      retries.push({ run, delay });
      return () => undefined;
    },
    random: () => 1,
    deadline: (run, delay) => {
      const timer = { run, delay, cancelled: false };
      deadlines.push(timer);
      return () => {
        timer.cancelled = true;
      };
    },
    verifyOwnership: async () => false,
    onReady: () => undefined,
    onProblem: (problem) => problems.push(problem),
    onReconnecting: (value) => reconnecting.push(value),
    onDisconnect: () => undefined,
    onMessage: () => undefined,
  });

  // The first attempt hangs: neither open nor closed. Its deadline gives it up as a drop.
  expect(deadlines[0]?.delay).toBe(10_000);
  deadlines[0]?.run();
  expect(sockets[0]?.closed).toBe(true);
  expect(reconnecting.at(-1)).toBe(true);
  expect(retries.map((r) => r.delay)).toEqual([500]);

  // The next attempt runs, opens in time, and its deadline is cancelled.
  retries[0]?.run();
  expect(sockets).toHaveLength(2);
  void sockets[1]?.onopen?.();
  expect(deadlines[1]?.cancelled).toBe(true);
  // A close that comes late from the given-up socket changes nothing.
  sockets[0]?.onclose?.();
  expect(retries).toHaveLength(1);
  expect(problems.filter(Boolean)).toEqual([]);
  control.stop();
});

test("unmount cancels a pending reconnect and ignores old socket callbacks", () => {
  const r = rig();
  r.sockets[0]?.onclose?.();
  r.control.stop();
  r.timers[0]?.run();
  expect(r.timers[0]?.cancelled).toBe(true);
  expect(r.sockets).toHaveLength(1);
});
