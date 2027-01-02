import { afterAll, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { MutationObserver } from "@tanstack/react-query";
import {
  queuedIn,
  setQueuedIn,
} from "@/components/channels/composer/queue-store";
import {
  stashFirstMessage,
  takeFirstMessage,
} from "@/components/channels/transcript-messages";
import { signOutMutationOptions } from "@/lib/auth/mutations";
import { type AuthenticatedUser, authKeys } from "@/lib/auth/queries";
import {
  beginPendingStart,
  readPendingStart,
} from "@/lib/channels/pending-start";
import {
  keepRefusedMessage,
  refusedMessageKept,
} from "@/lib/channels/refused-messages";
import {
  noteStartedOpening,
  startedOpening,
} from "@/lib/channels/started-openings";
import { queryClient } from "@/query-client";
import { problem } from "./conversations-api";

/**
 * SIGNING OUT TAKES A PERSON'S WORDS WITH THEM, AS A RELOAD WOULD.
 *
 * A sign-out on a server of the person's own stays on the page, and so does an embedded one. What
 * the page kept in memory of their words stayed with it: what they queued in a conversation, the
 * first message of one still being made, a start's placeholder, a refused message kept to send
 * again, the words a conversation was started with. Signed out here through the app's own sign-out.
 * (Another person arriving on the page without a sign-out: embedded-person-switch.test.tsx.)
 */

const SHARED = "shared-conversation";
/** The conversation's own queue, as its screen names it (channel-chat.tsx). */
const KEY = `conversation:${SHARED}`;
const ANNS_WORDS = "Ann's private correction: use the Q3 numbers.";

const originalFetch = globalThis.fetch;
beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL) =>
      String(input).endsWith("/api/auth/sign-out")
        ? Response.json({ success: true })
        : problem(404, "Not found."),
    { preconnect: originalFetch.preconnect },
  ) as unknown as typeof fetch;
});
afterAll(() => {
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

test("the words a person's queue, starts and sends left in the page go when they sign out", async () => {
  queryClient.setQueryData(authKeys.currentUser(), {
    id: "person-ann",
    email: "ann@example.com",
  } as AuthenticatedUser);
  setQueuedIn(KEY, [
    { id: "queued-1", text: ANNS_WORDS, commandIds: [], attachments: [] },
  ]);
  stashFirstMessage(SHARED, ANNS_WORDS);
  beginPendingStart("start-1", { text: ANNS_WORDS, agentId: null });
  keepRefusedMessage({ id: "refused-1", role: "user", content: ANNS_WORDS });
  noteStartedOpening(SHARED, ANNS_WORDS);
  queryClient.setQueryData(["ann's lists"], [{ title: "Ann's private plan" }]);

  // Signed out as every way out of OpenBot signs out, with the app's one query client.
  await new MutationObserver(
    queryClient,
    signOutMutationOptions(queryClient),
  ).mutate(undefined);

  expect(queuedIn(KEY)).toEqual([]);
  expect(takeFirstMessage(SHARED)).toBeNull();
  expect(readPendingStart("start-1")).toBeNull();
  expect(refusedMessageKept("refused-1")).toBeUndefined();
  expect(startedOpening(SHARED)).toBeUndefined();
  expect(queryClient.getQueryData(["ann's lists"])).toBeUndefined();
});
