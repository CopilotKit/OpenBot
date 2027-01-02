import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { sessionStore } from "@openbot/shared/browser-storage";
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComposerDraft } from "@/components/channels/composer/draft";
import {
  conversationQueueKey,
  queuedIn,
  setQueuedIn,
} from "@/components/channels/composer/queue-store";
import { ConversationView } from "@/components/channels/conversation-view";
// Loaded with the app (routes/_authed.tsx): another person answered as signed in forgets the page.
import "@/lib/auth/person-change";
import { type AuthenticatedUser, authKeys } from "@/lib/auth/queries";
import { turnFinishedAway } from "@/lib/channels/turns-finished-away";
import { queryClient } from "@/query-client";
import { problem } from "./conversations-api";
import { settleReactWork } from "./settle-react-work";

/**
 * WHAT A PERSON QUEUED IN A SHARED CONVERSATION IS THEIRS: NOBODY ELSE SIGNED IN ON THE TAB SEES IT
 * OR SENDS IT.
 *
 * The queue was kept in memory by conversation alone. A conversation can be shared, and a tab signed
 * out of and into by someone else without a reload, so the next person to open that conversation in
 * the tab was shown the words the last one had queued there, and the words went with their next
 * turn, as theirs. Kept as the person's own now (`personalMemory`), and not at all while nobody is
 * known. Everything here is the real conversation view, composer and queue.
 */

const SHARED = "shared-conversation";
const ANNS_WORDS = "Ann's private correction: use the Q3 numbers.";
/** The conversation's own queue, as its screen names it (channel-chat.tsx). */
const KEY = conversationQueueKey(SHARED);

const originalFetch = globalThis.fetch;
beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  // Nothing here reaches the server: what the view reads on the side is answered Not found.
  globalThis.fetch = (async () =>
    problem(404, "Not found.")) as unknown as typeof fetch;
});
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

function signIn(id: string, name: string): void {
  queryClient.setQueryData(authKeys.currentUser(), {
    id,
    name,
    email: `${id}@example.com`,
  } as AuthenticatedUser);
}

test("what one person queued in a shared conversation is not on the next person's screen, nor sent as theirs", async () => {
  signIn("person-ann", "Ann Lee");
  const ann = render(
    <ConversationView
      channelId={SHARED}
      queueKey={KEY}
      messages={[]}
      onSubmit={async () => {}}
      pending
      queueWhileBusy
    />,
  );
  const user = userEvent.setup({ document: ann.container.ownerDocument });
  await user.type(ann.getByRole("textbox", { name: "Message" }), ANNS_WORDS);
  await user.click(ann.getByRole("button", { name: "Queue message" }));
  await waitFor(() =>
    expect(
      ann.container.querySelector("[aria-label^='Remove queued message']"),
    ).not.toBeNull(),
  );
  ann.unmount();

  // Ann signs out and Ben signs in on the same tab; he is in the shared conversation too.
  signIn("person-ben", "Ben Ito");
  const sent: string[] = [];
  const onSubmit = async (draft: ComposerDraft) => {
    sent.push(draft.text);
  };
  const ben = render(
    <ConversationView
      channelId={SHARED}
      queueKey={KEY}
      messages={[]}
      onSubmit={onSubmit}
      pending
      queueWhileBusy
    />,
  );
  await waitFor(() =>
    expect(ben.getByRole("textbox", { name: "Message" })).not.toBeNull(),
  );
  expect(
    ben.container.querySelector("[aria-label^='Remove queued message']"),
  ).toBeNull();
  expect(ben.container.textContent).not.toContain(ANNS_WORDS);

  // His turn ends: nothing of Ann's goes with it.
  ben.rerender(
    <ConversationView
      channelId={SHARED}
      queueKey={KEY}
      messages={[]}
      onSubmit={onSubmit}
      queueWhileBusy
    />,
  );
  await settleReactWork();
  expect(sent).toEqual([]);
  expect(queuedIn(conversationQueueKey(SHARED))).toEqual([]);

  // Another person signed in forgot the page, as a sign-out does: back as Ann, it starts afresh.
  signIn("person-ann", "Ann Lee");
  expect(queuedIn(conversationQueueKey(SHARED))).toEqual([]);
});

for (const back of [false, true]) {
  test(`a turn finishing in an old session cannot send the new visit's queue (back: ${back})`, async () => {
    signIn("person-ann", "Ann Lee");
    const sent: string[] = [];
    const anns = [
      { id: "ann", text: ANNS_WORDS, commandIds: [], attachments: [] },
    ];
    setQueuedIn(KEY, anns);
    const ann = render(
      <ConversationView
        channelId={SHARED}
        queueKey={KEY}
        messages={[]}
        onSubmit={async (draft) => {
          sent.push(draft.text);
        }}
        pending
        queueWhileBusy
      />,
    );
    ann.unmount();
    signIn("person-ben", "Ben Ito");
    const bens = [
      { id: "ben", text: "Ben's question", commandIds: [], attachments: [] },
    ];
    setQueuedIn(KEY, bens);
    const fresh = [
      {
        id: "new",
        text: "Ann's new question",
        commandIds: [],
        attachments: [],
      },
    ];
    if (back) {
      signIn("person-ann", "Ann Lee");
      // A change of person clears the old page, even on a return to the same account.
      expect(queuedIn(KEY)).toEqual([]);
      setQueuedIn(KEY, fresh);
    }
    turnFinishedAway(SHARED);
    await settleReactWork();
    expect(sent).toEqual([]);
    expect(queuedIn(KEY)).toEqual(back ? fresh : bens);
  });
}

for (const away of [false, true]) {
  test(`a delayed queue failure cannot put Ann's words on Ben's queue (away: ${away})`, async () => {
    signIn("person-ann", "Ann Lee");
    const reply = Promise.withResolvers<void>();
    const sent: string[] = [];
    setQueuedIn(KEY, [
      { id: "ann", text: ANNS_WORDS, commandIds: [], attachments: [] },
    ]);
    const ann = render(
      <ConversationView
        channelId={SHARED}
        queueKey={KEY}
        messages={[]}
        onSubmit={(draft) => {
          sent.push(draft.text);
          return reply.promise;
        }}
        pending={away}
        queueWhileBusy
      />,
    );
    if (away) {
      ann.unmount();
      turnFinishedAway(SHARED);
    }
    await waitFor(() => expect(sent).toEqual([ANNS_WORDS]));
    if (!away) ann.unmount();
    signIn("person-ben", "Ben Ito");
    const bens = [
      { id: "ben", text: "Ben's question", commandIds: [], attachments: [] },
    ];
    setQueuedIn(KEY, bens);
    reply.reject(new Error("Failed to send"));
    await settleReactWork();
    expect(queuedIn(KEY)).toEqual(bens);
    for (let i = 0; i < sessionStore().length; i++) {
      const name = sessionStore().key(i);
      if (name?.startsWith("openbot:queued:") && name.includes(":person-ben:"))
        expect(sessionStore().getItem(name)).not.toContain(ANNS_WORDS);
    }
  });
}

test("with nobody signed in, nothing is queued, in memory or in the tab's storage", () => {
  queryClient.setQueryData(authKeys.currentUser(), null);
  const key = conversationQueueKey(SHARED);
  setQueuedIn(key, [
    { id: "q-1", text: ANNS_WORDS, commandIds: [], attachments: [] },
  ]);
  expect(queuedIn(key)).toEqual([]);
  for (let index = 0; index < sessionStore().length; index += 1)
    expect(sessionStore().key(index) ?? "").not.toContain("openbot:queued:");
  // Whoever signs in next finds nothing either.
  signIn("person-ben", "Ben Ito");
  expect(queuedIn(key)).toEqual([]);
});
