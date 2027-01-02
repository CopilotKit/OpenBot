import { afterAll, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { AuthenticatedUser } from "@/lib/auth/queries";

/**
 * A FIRST MESSAGE SENT TWICE WHILE THE FIRST IS ON ITS WAY IS TWO MESSAGES; TRY AGAIN IS ONE.
 *
 * A new conversation's first message goes under a key the server makes the conversation once by
 * (lib/channels/start-try.ts). Its Try again, after the send came back with no answer, goes under the
 * same key and id, so a lost answer never makes a second conversation. A second press of Send with
 * the same words while the first was still going was taken for a try again too: it went under the
 * first's key and id, the server answered it with the first's conversation, and the second message
 * was gone with nothing said. The real rule, no stand-ins: only what has come back is tried again.
 */

let startTry: typeof import("@/lib/channels/start-try").startTry;

beforeAll(async () => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  // Somebody signed in, in an organization: where a try is kept.
  const { setCurrentOrganization } = await import(
    "@/lib/organizations/current"
  );
  const { authKeys } = await import("@/lib/auth/queries");
  const { queryClient } = await import("@/query-client");
  setCurrentOrganization("default");
  queryClient.setQueryData(authKeys.currentUser(), {
    id: "sam",
    name: "Sam Lee",
    email: "sam@example.com",
  } as AuthenticatedUser);
  ({ startTry } = await import("@/lib/channels/start-try"));
});

afterAll(() => {
  GlobalRegistrator.unregister();
});

const WORDS = [
  "Start the signup review of this week's PRs. Ask me whether drafts count before going on.",
  ["review-bot"],
];

test("the same words sent again while the first is still going are a message of their own", () => {
  const first = startTry("home", WORDS);
  const second = startTry("home", WORDS);
  expect(second.key).not.toBe(first.key);
  expect(second.messageId).not.toBe(first.messageId);
  first.done();
  second.done();
});

test("Try again after a send that came back with no answer goes as that send, once", () => {
  const first = startTry("home-again", WORDS);
  // No answer came: the server may have made the conversation.
  first.failed(new TypeError("Failed to fetch"));
  first.settled();
  const again = startTry("home-again", WORDS);
  expect(again.key).toBe(first.key);
  expect(again.messageId).toBe(first.messageId);
  // And a press while that try again is on its way is a new message.
  const another = startTry("home-again", WORDS);
  expect(another.key).not.toBe(first.key);
  again.done();
  another.done();
});
