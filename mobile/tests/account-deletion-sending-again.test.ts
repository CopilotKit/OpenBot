/**
 * Deleting an account from the phone (src/account-deletion.ts): a deletion that stops partway, or one another request
 * is making, is sent again by itself where the API says to, before the person is asked to do anything.
 */
import { expect, test } from "bun:test";
import {
  type DeleteOutcome,
  deleteAccountSendingAgain,
} from "../src/account-deletion";

/** A refusal as the app's API client throws it (src/api/request.ts): the sentence, status, code and Retry-After. */
const refused = (status: number, code: string, retryAfterMs?: number) =>
  Object.assign(new Error(`${code}`), { status, code, retryAfterMs });

const incomplete = () => refused(503, "ACCOUNT_DELETION_INCOMPLETE", 0);

/** Sends answering each of `answers` in turn: a value is the answer, an Error is thrown. */
function server(answers: unknown[]) {
  const sent: number[] = [];
  const waited: number[] = [];
  return {
    sent,
    waited,
    send: async () => {
      sent.push(sent.length);
      const answer = answers[sent.length - 1];
      if (answer instanceof Error) throw answer;
      return answer;
    },
    wait: async (ms: number) => {
      waited.push(ms);
    },
  };
}

test("a deletion that stops partway is sent again by itself until the account is deleted", async () => {
  const fake = server([incomplete(), { status: "deleted" }]);
  const outcome = await deleteAccountSendingAgain(fake.send, fake.wait);
  expect(outcome).toEqual({ kind: "deleted" });
  expect(fake.sent).toHaveLength(2);
  // The server's Retry-After (0 here), not a wait of the phone's own.
  expect(fake.waited).toEqual([0]);
});

test("still stopping partway after 3 times: the person is asked to press Delete account again", async () => {
  const fake = server([incomplete(), incomplete(), incomplete(), incomplete()]);
  const outcome = (await deleteAccountSendingAgain(
    fake.send,
    fake.wait,
  )) as Extract<DeleteOutcome, { kind: "refused" }>;
  expect(outcome.kind).toBe("refused");
  expect(outcome.refusal).toBe("incomplete");
  expect(fake.sent).toHaveLength(4);
});

test("another request finished it while this one waited, ending the sign-in: the account is gone", async () => {
  const fake = server([
    refused(409, "ACCOUNT_DELETION_UNDER_WAY"),
    refused(401, "UNAUTHENTICATED"),
  ]);
  const outcome = await deleteAccountSendingAgain(fake.send, fake.wait);
  expect(outcome).toEqual({ kind: "gone" });
  // No Retry-After: a random time up to 1 second, the first of 1, 2 and 4.
  expect(fake.waited).toHaveLength(1);
  expect(fake.waited[0]).toBeGreaterThanOrEqual(0);
  expect(fake.waited[0]).toBeLessThanOrEqual(1000);
});

test("every other refusal is the screen's to say, at once, never sent again", async () => {
  const fake = server([refused(403, "REAUTHENTICATE")]);
  const outcome = await deleteAccountSendingAgain(fake.send, fake.wait);
  expect(outcome).toMatchObject({ kind: "refused", refusal: "sign-in-again" });
  expect(fake.sent).toHaveLength(1);
});
