/**
 * The phone's wait after a refusal as too many (src/api/hold.ts), on a clock the test moves: the server's Retry-After
 * is honoured to the end; with none, the wait doubles from one second to a minute, half of it at random; requests
 * refused together count once; an answer starts it over. tests/with-packages/too-many.check.ts runs it through the
 * phone's request function against a stand-in for OpenBot Cloud's edge.
 */
import { expect, test } from "bun:test";
import {
  createRequestHold,
  FIRST_WAIT_MS,
  LONGEST_RETRY_AFTER_MS,
  LONGEST_WAIT_MS,
} from "../src/api/hold";

function clock() {
  let at = 1_000_000;
  return { now: () => at, move: (ms: number) => (at += ms) };
}

test("Retry-After is waited out to the end, and no longer", () => {
  const time = clock();
  const hold = createRequestHold(time.now, () => 0.5);
  expect(hold.left()).toBe(0);
  hold.refused(30_000, "Too many requests. Try again in a minute.");
  expect(hold.left()).toBe(30_000);
  expect(hold.said()).toBe("Too many requests. Try again in a minute.");
  time.move(29_999);
  expect(hold.left()).toBe(1);
  time.move(1);
  expect(hold.left()).toBe(0);
});

test("with no Retry-After, the wait doubles with each refusal in a row up to a minute, and an answer starts it over", () => {
  const time = clock();
  // The random half at its most: the full wait.
  const hold = createRequestHold(time.now, () => 1);
  const waits: number[] = [];
  for (let each = 0; each < 9; each++) {
    hold.refused(undefined, undefined);
    waits.push(hold.left());
    time.move(hold.left());
  }
  expect(waits).toEqual([
    FIRST_WAIT_MS,
    2_000,
    4_000,
    8_000,
    16_000,
    32_000,
    LONGEST_WAIT_MS,
    LONGEST_WAIT_MS,
    LONGEST_WAIT_MS,
  ]);
  hold.answered();
  hold.refused(undefined, undefined);
  expect(hold.left()).toBe(FIRST_WAIT_MS);
});

test("half the wait is at random, so phones refused together don't all come back together", () => {
  const time = clock();
  const least = createRequestHold(time.now, () => 0);
  least.refused(undefined, undefined);
  expect(least.left()).toBe(FIRST_WAIT_MS / 2);
});

test("requests refused together count as one refusal", () => {
  const time = clock();
  const hold = createRequestHold(time.now, () => 1);
  // Twenty requests on their way when the limit came, all refused at once.
  for (let each = 0; each < 20; each++) hold.refused(undefined, undefined);
  expect(hold.left()).toBe(FIRST_WAIT_MS);
});

test("a Retry-After past ten minutes is read as ten minutes", () => {
  const time = clock();
  const hold = createRequestHold(time.now);
  hold.refused(24 * 60 * 60_000, undefined);
  expect(hold.left()).toBe(LONGEST_RETRY_AFTER_MS);
});
