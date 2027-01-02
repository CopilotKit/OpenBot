/**
 * A message the phone couldn't send says what the web app's notice says for the same failure (../src/unsent.ts
 * against app/src/lib/channels/unsent.ts): each answer built the way each app's own request code builds it from what
 * the server really sends (a problem document with its `detail`, `code`, `retryable` and Retry-After; a gateway's
 * page; nothing at all).
 */
import { expect, test } from "bun:test";
import { unsentSaid as webUnsentSaid } from "../../app/src/lib/channels/unsent";
import { ClientError, NoAnswerError } from "../../app/src/lib/client";
import { ApiError } from "../src/api/api-error";
import { unsentSaid } from "../src/unsent";

/** A refusal as OpenBot sends it: a problem document, and what each app's request code makes of it. */
type Answer = {
  status: number;
  detail?: string;
  code?: string;
  retryable?: boolean;
  retryAfterMs?: number;
  /** Something in front of OpenBot answered, with a page or a bare status: no JSON of OpenBot's. */
  gateway?: true;
};

function web(answer: Answer): unknown {
  const body = answer.gateway
    ? undefined
    : {
        status: answer.status,
        ...(answer.detail ? { detail: answer.detail } : {}),
        ...(answer.code ? { code: answer.code } : {}),
        ...(answer.retryable === undefined
          ? {}
          : { retryable: answer.retryable }),
      };
  return new ClientError(
    answer.detail ?? "Request failed.",
    answer.status,
    answer.code,
    body,
    answer.retryAfterMs,
  );
}

function phone(answer: Answer): unknown {
  return new ApiError(
    answer.detail ?? "Request failed.",
    answer.status,
    answer.code,
    false,
    answer.retryAfterMs,
    answer.detail,
    !answer.gateway,
  );
}

const webSays = (error: unknown) => webUnsentSaid(error).ending.message;

/** Failures a send meets that both apps read the same way. */
const SAME: [string, Answer][] = [
  [
    "OpenBot failing itself, with its own text",
    { status: 500, detail: "Couldn't start the run.", code: "INTERNAL" },
  ],
  ["OpenBot failing itself, with nothing to say", { status: 500 }],
  ["a sign-in refused", { status: 401, detail: "Sign in again." }],
  [
    "a refusal the person can act on",
    { status: 400, detail: "That file is too big to send.", code: "INVALID" },
  ],
  [
    "a refusal that may pass if sent again",
    {
      status: 409,
      detail: "This Bot is still working in this conversation.",
      code: "RUN_IN_PROGRESS",
      retryable: true,
    },
  ],
  [
    "OpenBot holding off, with when to come back",
    {
      status: 503,
      detail: "Messages can't be sent right now.",
      retryAfterMs: 30_000,
    },
  ],
  [
    "too many at once",
    {
      status: 429,
      detail: "You're sending messages too fast. Try again in a minute.",
      retryAfterMs: 60_000,
    },
  ],
  ["a gateway's page in OpenBot's place", { status: 502, gateway: true }],
  ["a gateway's timeout", { status: 504, gateway: true }],
];

test("a send OpenBot answered, or only a gateway did, says the same on the phone as in the web app", () => {
  for (const [, answer] of SAME)
    expect(unsentSaid(phone(answer))).toBe(webSays(web(answer)));
});

test("a send nothing answered names the connection on both", () => {
  expect(unsentSaid(new TypeError("Network request failed"))).toBe(
    webSays(new NoAnswerError(new TypeError("Failed to fetch"))),
  );
});

// Known difference: the web is the reference; see the phonecopies report.
test.failing("a send refused for good says the web app's sentence for its code, not the server's own words", () => {
  for (const answer of [
    {
      status: 404,
      detail: "Conversation not found.",
      code: "CONVERSATION_NOT_FOUND",
      retryable: false,
    },
    {
      status: 403,
      detail: "You can read this conversation, but not post in it.",
      code: "CONVERSATION_READ_ONLY",
      retryable: false,
    },
    {
      status: 403,
      detail: "Your free runs are used up. Add a card to keep going.",
      code: "PLAN_REQUIRED",
      retryable: false,
    },
  ])
    expect(unsentSaid(phone(answer))).toBe(webSays(web(answer)));
});

// Known difference: the web is the reference; see the phonecopies report.
test.failing("a send the app itself couldn't make says the web app's not sent, not the error's own words", () => {
  const own = new Error("Couldn't read that file.");
  expect(unsentSaid(own)).toBe(webSays(own));
});
