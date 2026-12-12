import { describe, expect, jest, test } from "bun:test";
import { joinWithin } from "../src/lib/copilot/join-thread";

/** Joining must be FINISHED when it resolves, not merely given up on. */

/** A promise with its settle functions, for driving an await from the test. */
function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((settle, fail) => {
    resolve = settle;
    reject = fail;
  });
  return { promise, resolve, reject };
}

/** Let every already-settled microtask run, so "has it resolved yet" is a fair question. */
const settleMicrotasks = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("joinWithin", () => {
  test("leaves the connect alone when it lands inside the deadline", async () => {
    const connect = deferred();
    let detached = 0;

    const joined = joinWithin({
      connect: connect.promise,
      deadline: new Promise<void>(() => {}),
      detach: async () => {
        detached += 1;
      },
    });

    connect.resolve();
    // Finished on its own, so what it replayed is the whole history.
    expect(await joined).toBe("connected");

    expect(detached).toBe(0);
  });

  test("ends the connect when the deadline passes first", async () => {
    const connect = deferred();
    const deadline = deferred();
    let detached = 0;

    const joined = joinWithin({
      connect: connect.promise,
      deadline: deadline.promise,
      detach: async () => {
        detached += 1;
        connect.resolve();
      },
    });

    deadline.resolve();
    // Ended part way, so what it replayed may stop short of the last run.
    expect(await joined).toBe("deadline");

    expect(detached).toBe(1);
  });

  test("waits for the ended connect to finish before saying the join is over", async () => {
    const connect = deferred();
    const deadline = deferred();
    let done = false;

    const joined = joinWithin({
      connect: connect.promise,
      deadline: deadline.promise,
      detach: async () => {},
    }).then(() => {
      done = true;
    });

    deadline.resolve();
    await settleMicrotasks();
    // Detach asked for, connect not back yet. Returning here is what loses the next message.
    expect(done).toBe(false);

    connect.resolve();
    await joined;
    expect(done).toBe(true);
  });

  test("is over, not thrown, when the connect fails", async () => {
    const connect = deferred();
    let detached = 0;

    const joined = joinWithin({
      connect: connect.promise,
      deadline: new Promise<void>(() => {}),
      detach: async () => {
        detached += 1;
      },
    });

    connect.reject(new Error("socket refused"));

    expect(await joined.then(() => "resolved")).toBe("resolved");
    expect(detached).toBe(0);
  });

  test("still waits out the connect when the detach itself fails", async () => {
    const connect = deferred();
    const deadline = deferred();
    let done = false;

    const joined = joinWithin({
      connect: connect.promise,
      deadline: deadline.promise,
      detach: async () => {
        throw new Error("nothing to detach");
      },
    }).then(() => {
      done = true;
    });

    deadline.resolve();
    await settleMicrotasks();
    expect(done).toBe(false);

    connect.reject(new Error("aborted"));
    await joined;
    expect(done).toBe(true);
  });
});

/**
 * A connect that does not end when it is asked to.
 *
 * `detach` is a request, not a guarantee. The wait after it used to be unbounded, on the reasoning
 * that a detached connect ends promptly, and when it does not nothing here ever returns: the
 * caller's `finally` never runs, the gate it opens stays shut, and every message typed afterwards
 * waits on it forever.
 *
 * That failure is silent. The message appears in the transcript, no run is started, no request
 * reaches the server, and nothing is logged. Two Bots sat mute through a whole gate run before this
 * was found, and the only symptom was an answer that never came.
 */
describe("a detached connect that never finishes", () => {
  test("does not hold the turn forever", async () => {
    // The grace is the behaviour under test, so the test owns the clock it runs on.
    jest.useFakeTimers();
    try {
      let ended = false;
      const never = new Promise<void>(() => {});

      void joinWithin({
        connect: never,
        deadline: Promise.resolve(),
        detach: async () => {
          // Asked, and ignored, which is the case this exists for.
        },
      }).then(() => {
        ended = true;
      });

      // Every promise job run out, so the grace's timer is set and anything it settles has settled.
      // (setImmediate is not on the fake clock.)
      const drained = () => new Promise((resolve) => setImmediate(resolve));
      await drained();
      // Still waiting on the connect just short of the two seconds' grace, and over once it passes.
      jest.advanceTimersByTime(1_999);
      await drained();
      expect(ended).toBe(false);
      jest.advanceTimersByTime(1);
      await drained();
      expect(ended).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });

  test("still waits for a detached connect that does finish", async () => {
    // The behaviour the grace must not throw away: a connect that ends is waited for, so nothing is
    // left in flight to overwrite the message.
    let finished = false;
    let end: () => void = () => {};
    const connect = new Promise<void>((resolve) => {
      end = () => {
        finished = true;
        resolve();
      };
    });

    const settled = joinWithin({
      connect,
      deadline: Promise.resolve(),
      detach: async () => end(),
    });

    await settled;
    expect(finished).toBe(true);
  });
});

/*
 * FOUND ON A PERSON'S 1.1.2 DESKTOP. The server stopped in the middle of a long turn and Docker
 * started it again. Opened afterwards, the conversation's last run had never ended, so its join was
 * kept for that turn, and nothing ever came: "Thinking" for good, the next message queued behind it.
 */
describe("a join kept for a turn that is over without a word", () => {
  test("is ended once the turn is found to be over", async () => {
    const connect = deferred();
    const deadline = deferred();
    const over = deferred();
    let detached = 0;

    const joined = joinWithin({
      connect: connect.promise,
      deadline: deadline.promise,
      detach: async () => {
        detached += 1;
        connect.resolve();
      },
      answering: () => true,
      reachable: async () => true,
      keptUntil: () => over.promise,
    });

    deadline.resolve();
    await settleMicrotasks();
    expect(detached).toBe(0);
    over.resolve();
    expect(await joined).toBe("gave up");
    expect(detached).toBe(1);
  });

  test("ends on its own when the turn does", async () => {
    const connect = deferred();
    const deadline = deferred();
    let detached = 0;

    const joined = joinWithin({
      connect: connect.promise,
      deadline: deadline.promise,
      detach: async () => {
        detached += 1;
      },
      answering: () => true,
      reachable: async () => true,
      keptUntil: () => new Promise(() => {}),
    });

    deadline.resolve();
    await settleMicrotasks();
    connect.resolve();
    expect(await joined).toBe("connected");
    expect(detached).toBe(0);
  });
});

describe("a join kept for a turn the roster reports", () => {
  test("is ended when the runtime cannot say the turn is still there", async () => {
    // The connect never ends by itself: nothing is answering it.
    const connect = deferred();
    const deadline = deferred();
    let detached = 0;
    let told = 0;

    const joined = joinWithin({
      connect: connect.promise,
      deadline: deadline.promise,
      detach: async () => {
        detached += 1;
        connect.resolve();
      },
      answering: () => true,
      reachable: async () => false,
      onAnswering: () => {
        told += 1;
      },
    });

    deadline.resolve();
    expect(await joined).toBe("deadline");
    expect(detached).toBe(1);
    expect(told).toBe(0);
  });

  test("is kept to the end of the turn when the runtime answers", async () => {
    const connect = deferred();
    const deadline = deferred();
    let detached = 0;
    let told = 0;

    const joined = joinWithin({
      connect: connect.promise,
      deadline: deadline.promise,
      detach: async () => {
        detached += 1;
      },
      answering: () => true,
      reachable: async () => true,
      onAnswering: () => {
        told += 1;
      },
    });

    deadline.resolve();
    await settleMicrotasks();
    expect(told).toBe(1);
    connect.resolve();
    expect(await joined).toBe("connected");
    expect(detached).toBe(0);
  });
});
