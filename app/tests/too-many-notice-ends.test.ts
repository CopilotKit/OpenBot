import { afterEach, expect, jest, test } from "bun:test";
import { ClientError, client } from "@/lib/client";
import { tooManyRuns } from "@/lib/copilot/stopped-turn";
import { whenHoldEnds } from "@/lib/held-ends";

/**
 * HOW LONG "TOO MANY REQUESTS" IS SAID IS THE SERVER'S WORD, NEVER A GUESS FROM ANOTHER READ.
 *
 * Seen in the browser test of a run refused for too many requests: the notice came, and about five
 * seconds later it was gone, whatever the server's Retry-After said. A 429 is drawn calmly as a hold,
 * and a hold's notice went once the organization answered a small read of the person again. That
 * read says when a move is over; it says nothing about a limit, and it is never the one refused, so
 * the notice went at the first look, five seconds in (the wait used when a 429 doesn't say). A run's
 * 429 never says: CopilotKit's client throws the body alone, its headers gone.
 *
 * Claude says when a limit resets, in the message, and the message is what the person reads until
 * then ("5-hour limit reached - resets [time]", support.claude.com 12466728); the advice for
 * ChatGPT's "Too many requests" is to wait the period out. So:
 * - a 429 with a Retry-After is said until it runs out, then goes;
 * - a 429 without one is said until the person sends again (which clears it);
 * - the organization is never asked about a 429.
 */

const TOO_MANY = "Too many call attempts. Try again in a moment.";
const PROBLEM = {
  type: "https://open.bot/errors/rate-limited",
  title: "Too many requests.",
  status: 429,
  detail: TOO_MANY,
  code: "RATE_LIMITED",
  category: "rate_limit",
  retryable: true,
};
const realFetch = globalThis.fetch;

afterEach(() => {
  jest.useRealTimers();
  globalThis.fetch = realFetch;
});

/** Runs every timer due in the next `ms`, a second at a time, settling the reads each one starts. */
async function pass(ms: number) {
  for (let gone = 0; gone < ms; gone += 1_000) {
    jest.advanceTimersByTime(1_000);
    for (let settle = 0; settle < 5; settle++) await Promise.resolve();
  }
}

/** Watches `held` as a screen does, with an organization that answers every read at once. */
function watch(held: unknown) {
  const seen = { asked: 0, ended: false };
  const stop = whenHoldEnds(
    held,
    () => {
      seen.ended = true;
    },
    async () => {
      seen.asked++;
      return {};
    },
  );
  return { seen, stop };
}

test("a run refused for too many requests is said until the person sends again, never ended by another read", async () => {
  // As CopilotKit's client throws a run's 429: its body after a prefix, the status and headers gone.
  const thrown = new Error(
    `REST run request failed: ${JSON.stringify(PROBLEM)}`,
  );
  const busy = tooManyRuns(thrown);
  expect(busy).toBeInstanceOf(ClientError);
  expect(busy?.retryAfterMs).toBeUndefined();

  jest.useFakeTimers();
  const { seen, stop } = watch(busy);
  // Past the five seconds it used to go at, and well after.
  await pass(10 * 60_000);
  stop();
  expect(seen).toEqual({ asked: 0, ended: false });
});

test("a refusal for too many requests with a Retry-After is said until it runs out, then goes", async () => {
  // As the app's own client makes one: the server's sentence and its Retry-After kept.
  globalThis.fetch = (async () =>
    new Response(JSON.stringify(PROBLEM), {
      status: 429,
      headers: {
        "content-type": "application/problem+json",
        "Retry-After": "30",
      },
    })) as unknown as typeof fetch;
  const refused = await client("/api/v2/organizations/default/people/me").catch(
    (error: unknown) => error,
  );
  expect(refused).toBeInstanceOf(ClientError);
  expect((refused as ClientError).retryAfterMs).toBe(30_000);

  jest.useFakeTimers();
  const { seen, stop } = watch(refused);
  await pass(29_000);
  expect(seen).toEqual({ asked: 0, ended: false });
  await pass(2_000);
  stop();
  expect(seen).toEqual({ asked: 0, ended: true });
});

test("OpenBot holding off for a move still ends once the organization answers again", async () => {
  const held = new ClientError(
    "OpenBot is moving this organization. Try again in a moment.",
    503,
    "SERVICE_UNAVAILABLE",
    { detail: "OpenBot is moving this organization. Try again in a moment." },
    2_000,
  );
  jest.useFakeTimers();
  const { seen, stop } = watch(held);
  await pass(3_000);
  stop();
  expect(seen).toEqual({ asked: 1, ended: true });
});
