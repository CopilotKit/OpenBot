import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";
import { MOST_TRIES, sendRetrying, waitBefore } from "@/lib/api/retrying";
import { oneAtATime } from "@/lib/channels/one-at-a-time";
import { ClientError, NoAnswerError } from "@/lib/client";

/**
 * How an upload's requests are tried again, and the line its parts wait in.
 *
 * Every request of an upload (each part, its start and its finish, the one-request upload and the
 * deployment read they wait on) is tried again by itself while its failure may pass: up to 8
 * tries, each wait drawn at random between nothing and a ceiling that doubles from 1s to at most
 * 30s ("full jitter"), or longer when the server says so (`Retry-After`, at most a minute). The
 * clock and the random draw are the test's, so nothing here really waits.
 */

const busy = (retryAfterMs?: number) =>
  new ClientError("OpenBot is busy.", 503, undefined, undefined, retryAfterMs);
const refused = () => new ClientError("That isn't allowed.", 400);

describe("the wait before each try", () => {
  test("is drawn between nothing and a ceiling that doubles from 1s, and never passes 30s", () => {
    const ceilings = [1000, 2000, 4000, 8000, 16_000, 30_000, 30_000, 30_000];
    ceilings.forEach((ceiling, index) => {
      const failed = index + 1;
      expect(waitBefore(failed, busy(), () => 0)).toBe(0);
      expect(waitBefore(failed, busy(), () => 0.5)).toBe(ceiling / 2);
      // The top of the draw stays under the ceiling, however many tries failed.
      expect(waitBefore(failed, busy(), () => 0.999_999)).toBeLessThan(ceiling);
    });
    expect(waitBefore(40, busy(), () => 0.999_999)).toBeLessThan(30_000);
  });

  test("is at least what the server asked for (Retry-After), up to a minute", () => {
    // The server's ask wins over a shorter draw…
    expect(waitBefore(1, busy(5_000), () => 0.5)).toBe(5_000);
    // …a longer draw wins over a shorter ask…
    expect(waitBefore(6, busy(2_000), () => 0.5)).toBe(15_000);
    // …and no ask holds a file back more than a minute.
    expect(waitBefore(1, busy(600_000), () => 0)).toBe(60_000);
  });
});

describe("sendRetrying", () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  /** Let the promise run, moving the clock on whenever it waits, and say how long it waited. */
  async function settle<T>(
    pending: Promise<T>,
  ): Promise<{ value?: T; error?: unknown; waited: number }> {
    let done = false;
    let value: T | undefined;
    let error: unknown;
    pending.then(
      (result) => {
        done = true;
        value = result;
      },
      (failure) => {
        done = true;
        error = failure;
      },
    );
    let waited = 0;
    while (!done) {
      await new Promise((resolve) => setImmediate(resolve));
      if (done) break;
      jest.advanceTimersByTime(100);
      waited += 100;
    }
    return { value, error, waited };
  }

  test("a failure that passes is sent again, and the answer is the one that came", async () => {
    let tries = 0;
    const result = await settle(
      sendRetrying(
        async () => {
          tries += 1;
          if (tries < 3) throw tries === 1 ? busy() : new NoAnswerError(null);
          return "stored";
        },
        { random: () => 1 },
      ),
    );
    expect(result.value).toBe("stored");
    expect(tries).toBe(3);
    // Waited the whole of the first two ceilings (1s, then 2s), as the draw said.
    expect(result.waited).toBeGreaterThanOrEqual(3_000);
    expect(result.waited).toBeLessThan(3_300);
  });

  test("a refusal is the answer at once: one try, no wait", async () => {
    let tries = 0;
    const result = await settle(
      sendRetrying(async () => {
        tries += 1;
        throw refused();
      }),
    );
    expect(tries).toBe(1);
    expect((result.error as ClientError).status).toBe(400);
    expect(result.waited).toBe(0);
  });

  test("at most 8 tries, then the last failure as it came", async () => {
    let tries = 0;
    const last = busy();
    const result = await settle(
      sendRetrying(
        async () => {
          tries += 1;
          throw tries === MOST_TRIES ? last : busy();
        },
        { random: () => 0 },
      ),
    );
    expect(MOST_TRIES).toBe(8);
    expect(tries).toBe(8);
    expect(result.error).toBe(last);
  });

  test("Retry-After holds the next try back that long", async () => {
    let tries = 0;
    const result = await settle(
      sendRetrying(
        async () => {
          tries += 1;
          if (tries === 1) throw busy(7_000);
          return "stored";
        },
        { random: () => 0 },
      ),
    );
    expect(result.value).toBe("stored");
    expect(result.waited).toBeGreaterThanOrEqual(7_000);
    expect(result.waited).toBeLessThan(7_300);
  });

  test("giving up stops the wait at once, with the reason it was given up", async () => {
    const controller = new AbortController();
    const reason = new Error("Removed.");
    let tries = 0;
    const pending = sendRetrying(
      async () => {
        tries += 1;
        throw busy();
      },
      { signal: controller.signal, random: () => 1 },
    );
    pending.catch(() => undefined);
    // The first try has failed and the wait before the second has begun.
    await new Promise((resolve) => setImmediate(resolve));
    controller.abort(reason);
    const result = await settle(pending);
    expect(result.error).toBe(reason);
    expect(result.waited).toBe(0);
    expect(tries).toBe(1);
  });

  test("the tries can be fewer, for a read a file is waiting on", async () => {
    let tries = 0;
    const result = await settle(
      sendRetrying(
        async () => {
          tries += 1;
          throw busy();
        },
        { tries: 4, random: () => 0 },
      ),
    );
    expect(tries).toBe(4);
    expect((result.error as ClientError).status).toBe(503);
  });
});

describe("oneAtATime", () => {
  test("runs one task at a time, in the order they joined, and goes on after a failure", async () => {
    const line = oneAtATime();
    const log: string[] = [];
    let running = 0;
    let most = 0;
    const releases: (() => void)[] = [];
    const task = (name: string, fails = false) =>
      line(async () => {
        running += 1;
        most = Math.max(most, running);
        log.push(`start ${name}`);
        await new Promise<void>((resolve) => releases.push(resolve));
        running -= 1;
        log.push(`end ${name}`);
        if (fails) throw new Error(`${name} failed`);
        return name;
      });

    const first = task("first");
    const second = task("second", true);
    const third = task("third");
    second.catch(() => undefined);

    // Each is let go in turn; only the one running has a release waiting.
    for (let index = 0; index < 3; index++) {
      while (releases.length === 0)
        await new Promise((resolve) => setImmediate(resolve));
      expect(releases).toHaveLength(1);
      releases.shift()?.();
    }

    expect(await first).toBe("first");
    await expect(second).rejects.toThrow("second failed");
    expect(await third).toBe("third");
    expect(most).toBe(1);
    expect(log).toEqual([
      "start first",
      "end first",
      "start second",
      "end second",
      "start third",
      "end third",
    ]);
  });
});
