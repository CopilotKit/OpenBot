import { expect, test } from "bun:test";
import type { BotRequest } from "../src/api/generated/model";
import { endedRequestOf } from "../src/gallery/ended-words";

/**
 * A QUESTION THAT ENDED READS ON THE PHONE'S CARD AS THE SERVER SAYS IT ENDED, in the words the web app's card,
 * dock and Inbox use (shared/request-ending.ts, copied; app/tests/request-one-state.test.tsx holds the web to the
 * same words). Staging 347 (1 Jan 2027): a question closed by the person's message read "Not answered" on its card
 * and "Answered" in the dock. The requests are as the server lists them (api/openapi/requests.yaml).
 */
function request(
  id: string,
  call: string,
  state: BotRequest["state"],
  receipt: Partial<NonNullable<BotRequest["receipt"]>> | null,
): BotRequest {
  return {
    id,
    version: 1,
    kind: "question",
    state,
    botId: "ledger",
    askingBotId: "ledger",
    conversationId: "conv-here",
    askedFor: "sam",
    canAnswer: state === "open",
    answeredIn: "conversation",
    subject: "Which region should the sales summary cover?",
    message: null,
    options: [],
    raisedAt: "2027-01-01T16:56:00.000Z",
    updatedAt: "2027-01-01T16:57:00.000Z",
    expiresAt: null,
    interruptId: null,
    toolCallId: call,
    responseSchema: null,
    source: { kind: "question", id },
    job: null,
    later: null,
    receipt: receipt
      ? {
          closedAt: "2027-01-01T16:57:00.000Z",
          answeredBy: null,
          via: null,
          version: null,
          reason: null,
          outcome: "unknown",
          message: null,
          ...receipt,
        }
      : null,
  } as BotRequest;
}

test("a card's question that ended says the one state the server recorded, and nothing while it waits", () => {
  const closed = [
    request("q-region", "call-region", "answered", {
      answeredBy: "sam",
      via: "app",
      version: 1,
    }),
    request("q-later", "call-later", "withdrawn", { reason: "moved_on" }),
    request("q-late", "call-late", "expired", {}),
  ];
  expect(endedRequestOf(closed, "call-region")).toMatchObject({
    headline: "Answered",
    by: "By you in OpenBot",
    outcome: "Outcome unknown",
    answered: true,
  });
  expect(endedRequestOf(closed, "call-later")).toMatchObject({
    headline: "Closed when the conversation went on",
    by: "",
    outcome: "",
    answered: false,
  });
  expect(endedRequestOf(closed, "call-late")).toMatchObject({
    headline: "Ran out of time",
    outcome: "",
    answered: false,
  });
  // Still waiting, or not among those read: nothing, and the card says what its conversation says.
  expect(
    endedRequestOf([request("q-open", "call-open", "open", null)], "call-open"),
  ).toBeUndefined();
  expect(endedRequestOf(closed, "call-unknown")).toBeUndefined();
  expect(endedRequestOf(undefined, "call-region")).toBeUndefined();
});
