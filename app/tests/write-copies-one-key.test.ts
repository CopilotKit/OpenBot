import { afterEach, expect, test } from "bun:test";
import { recordAppOpen } from "@/lib/api/generated/product-events/product-events";

/**
 * Two copies of one write, with one Idempotency-Key, reaching the server together.
 *
 * FOUND ON STAGING, 1 JAN 2027: the app's opening report (POST /people/me/app-opens) arrived twice
 * with one key 15 ms apart, though the page sent it once, and the second copy was answered 409
 * IDEMPOTENCY_IN_PROGRESS while the first was being made. The server here keeps keys as OpenBot's
 * idempotency layer does (and as the IETF Idempotency-Key draft and Stripe do): a copy that arrives
 * while its key is in flight is refused with 409 and a Retry-After; one that arrives after gets the
 * first copy's answer, replayed. Each copy asked again with its key until it has that answer ends in
 * one effect, and neither caller sees an error.
 */

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

const later = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

test("two copies of a write with one key end in one effect and no error", async () => {
  const kept = new Map<string, "in-flight" | Response>();
  let made = 0;
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const key = new Headers(init?.headers).get("idempotency-key") ?? "";
    const seen = kept.get(key);
    if (seen === "in-flight")
      return new Response(
        JSON.stringify({
          status: 409,
          code: "IDEMPOTENCY_IN_PROGRESS",
          title:
            "The first request with that Idempotency-Key is still in progress.",
        }),
        {
          status: 409,
          headers: {
            "content-type": "application/problem+json",
            "Retry-After": "0",
          },
        },
      );
    if (seen) return seen.clone();
    kept.set(key, "in-flight");
    await later(120);
    made += 1;
    const answer = new Response(null, { status: 204 });
    kept.set(key, answer);
    return answer.clone();
  }) as typeof fetch;

  const headers = { "Idempotency-Key": "open-1" };
  const first = recordAppOpen(headers);
  await later(15);
  const second = recordAppOpen(headers);
  // at once: both copies have been answered; what the server made is the whole record.
  expect(await Promise.all([first, second])).toEqual([undefined, undefined]);
  expect(made).toBe(1);
});
