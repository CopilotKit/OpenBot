import { expect, test } from "bun:test";
import { ClientError } from "@/lib/client";
import {
  failedRunReason,
  laterRunFailure,
  refusedForPerson,
  stoppedReason,
} from "@/lib/copilot/stopped-turn";
import { BUSY, isHeld, unavailableSaid } from "@/lib/load-failure";
import { busyWaitMs } from "@/query-client";

/**
 * The rules a 429 (too many requests from this person for now) is told and waited by, against what
 * the server and the runtime's clients really send.
 */

const SAID = "Too many call attempts. Try again in a moment.";
/** The server's 429, in problem details, as the API answers it. */
const PROBLEM = `{"type":"https://open.bot/errors/rate-limited","title":"Too many requests.","status":429,"detail":"${SAID}","code":"RATE_LIMITED","category":"rate_limit","retryable":true,"requestId":"req_1","traceId":"t1"}`;

test("a 429 is said calmly in the server's words, or OpenBot's when it sent none", () => {
  expect(
    unavailableSaid(
      new ClientError(SAID, 429, "RATE_LIMITED", { detail: SAID }, 2_000),
    ),
  ).toBe(SAID);
  // A proxy's 429, with no sentence of its own.
  expect(unavailableSaid(new ClientError("That request failed.", 429))).toBe(
    BUSY,
  );
});

test("a 429's wait is never sooner than Retry-After, doubles for each refusal in a row, and is a minute at most", () => {
  expect(busyWaitMs(2_000, 1, 0)).toBe(2_000);
  expect(busyWaitMs(2_000, 2, 0)).toBe(4_000);
  expect(busyWaitMs(2_000, 3, 0.99)).toBeGreaterThanOrEqual(8_000);
  expect(busyWaitMs(2_000, 3, 0.99)).toBeLessThanOrEqual(8_800);
  expect(busyWaitMs(10_000, 9, 0.99)).toBe(60_000);
  // A Retry-After of 0, or none, is a second.
  expect(busyWaitMs(0, 1, 0)).toBe(1_000);
  expect(busyWaitMs(undefined, 1, 0)).toBe(1_000);
});

test("a run the runtime refused 429 says the server's sentence calmly, not that the backend is unreachable or a rule refused it", async () => {
  // Through Intelligence: the client's own prefix and the body as it came, the status gone.
  const rest = new Error(`REST run request failed: ${PROBLEM}`);
  // Over the plain event stream: AG-UI's HTTP agent keeps the status beside its own words.
  const http = Object.assign(new Error(`HTTP 429: ${PROBLEM}`), {
    status: 429,
  });
  let askedAboutBot = false;
  const noLongerUsable = async () => {
    askedAboutBot = true;
    return false;
  };
  for (const refused of [rest, http]) {
    expect(stoppedReason(refused)).toBe(SAID);
    expect(laterRunFailure(refused)).toBe(SAID);
    // Not a rule the person can't change: sent again later, it goes.
    expect(refusedForPerson(refused)).toBe(false);
    const reason = await failedRunReason(
      refused,
      "general-assistant",
      noLongerUsable,
    );
    expect(reason.message).toBe(SAID);
    expect(isHeld(reason)).toBe(true);
  }
  // The server already said why: it isn't asked about the Bot, one more request while over its limit.
  expect(askedAboutBot).toBe(false);
});
