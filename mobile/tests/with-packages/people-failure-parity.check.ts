/**
 * What a shared conversation's People press says when it fails on the phone (`failureOf` in
 * src/shared-conversation/people.ts) is what the web app's press says for the same failure (`failureOf`, then
 * `pressWords`, in app/src/lib/load-failure.tsx), with the server's code kept: each failure built the way each app's
 * request code builds it from what the server really sends. People loads the phone's request code, so this runs with
 * the phone's own packages; only the sign-in and the native modules it reaches are stood in for, as in
 * shared-people.check.ts.
 */
import { expect, mock, test } from "bun:test";
import { ClientError, NoAnswerError } from "../../../app/src/lib/client";
import {
  pressWords,
  failureOf as webFailureOf,
} from "../../../app/src/lib/load-failure";
import appConfig from "../../app.config";

mock.module("../../src/auth", () => ({
  serverUrl: "http://127.0.0.1:9",
  authClient: {
    getAccessToken: async () => "oba_signed-in",
    refreshAfterRefusal: async () => null,
  },
  renewHostedSignIn: async () => {},
  organizationStore: {
    read: async () => null,
    write: async () => {},
    forget: async () => {},
  },
}));
mock.module("expo-crypto", () => ({ randomUUID: () => crypto.randomUUID() }));
mock.module("expo-constants", () => ({ default: { expoConfig: appConfig } }));

const { ApiError } = await import("../../src/api/api-error");
const { failureOf } = await import("../../src/shared-conversation/people");

/** A refusal as OpenBot sends it, and what the People press says of its own when OpenBot fails it. */
type Case = {
  status: number;
  detail?: string;
  code?: string;
  retryAfterMs?: number;
  own: string;
};

const CASES: Case[] = [
  {
    status: 409,
    detail: "A shared conversation keeps one Bot at least.",
    code: "CONVERSATION_LAST_BOT",
    own: "That Bot could not be taken out.",
  },
  {
    status: 403,
    detail: "Only the conversation's owner can do that.",
    code: "FORBIDDEN",
    own: "The owner wasn't changed.",
  },
  {
    status: 500,
    detail: "Internal error while adding the member.",
    code: "INTERNAL",
    own: "That person could not be added.",
  },
  { status: 500, own: "That person could not be added." },
  {
    status: 401,
    detail: "Sign in again.",
    own: "That Bot could not be added.",
  },
  {
    status: 503,
    detail: "OpenBot is moving your organization. Try again in a moment.",
    retryAfterMs: 20_000,
    own: "That person could not be added.",
  },
  {
    status: 502,
    detail: "The directory didn't answer.",
    code: "UPSTREAM",
    own: "That person could not be added.",
  },
];

test("a refused People press says the web app's words and keeps the server's code", () => {
  for (const one of CASES) {
    const body = {
      status: one.status,
      ...(one.detail ? { detail: one.detail } : {}),
      ...(one.code ? { code: one.code } : {}),
    };
    const web = webFailureOf(
      new ClientError(
        one.detail ?? "Request failed.",
        one.status,
        one.code,
        body,
        one.retryAfterMs,
      ),
      one.own,
    );
    const phone = failureOf(
      new ApiError(
        one.detail ?? "Request failed.",
        one.status,
        one.code,
        false,
        one.retryAfterMs,
        one.detail,
      ),
      one.own,
    );
    expect(phone.message).toBe(pressWords(web));
    expect(phone.code).toBe((web as ClientError).code);
  }
});

test("a press nothing answered, one the app failed itself, and a bare throw say the same on both", () => {
  const own = "That person could not be added.";
  expect(failureOf(new TypeError("Network request failed"), own).message).toBe(
    pressWords(
      webFailureOf(new NoAnswerError(new TypeError("Failed to fetch")), own),
    ),
  );
  const mine = new Error("Pick someone to add first.");
  expect(failureOf(mine, own).message).toBe(
    pressWords(webFailureOf(mine, own)),
  );
  expect(failureOf("nope", own).message).toBe(
    pressWords(webFailureOf("nope", own)),
  );
});
