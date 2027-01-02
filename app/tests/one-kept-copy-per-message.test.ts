import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  forgetSendingHere,
  forgetUnsent,
  keepUnsent,
  putBackFirstMessage,
  putBackUnsent,
} from "@/components/channels/composer/kept-first-message";
import {
  conversationQueueKey,
  forgetQueuedMessages,
  queuedIn,
  setQueuedIn,
} from "@/components/channels/composer/queue-store";
import {
  readSavedDraft,
  savedDraftKey,
  writeSavedDraft,
} from "@/components/channels/composer/saved-draft";
import { stashFirstMessage } from "@/components/channels/transcript-messages";
import { type AuthenticatedUser, authKeys } from "@/lib/auth/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";

/**
 * ONE KEPT COPY PER MESSAGE.
 *
 * A conversation's first message was kept twice in the page that sent it: as a first message, with no
 * id (`keepFirstMessage`), and again under its id once the conversation's screen sent it
 * (`keepUnsent`). The page reloaded as it left, the next page put the words back from each copy, and
 * the box held them twice (found in Chromium, 1 Jan 2027). Only the copy under its id could be taken
 * out again once the message turned up after all. Now the first copy gives way to the one under its
 * id, and a first message whose run started with the conversation is kept under its id from the start.
 *
 * And a message put back as not sent is looked for again (`watchForLateArrival`): once its id shows,
 * its words come out of the box, only while the box is as the put-back left it.
 */
const CHANNEL = "offsite";
const WORDS = "Plan the offsite";

const box = () =>
  readSavedDraft(savedDraftKey(`conversation:${CHANNEL}`) ?? "");
const inBox = () =>
  (box()?.segments ?? [])
    .map((segment) => (segment.type === "text" ? segment.text : ""))
    .join("");

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
});

afterAll(() => {
  GlobalRegistrator.unregister();
});

function signIn() {
  setCurrentOrganization("default");
  queryClient.setQueryData(authKeys.currentUser(), {
    id: "dana",
    name: "Dana Reyes",
    email: "dana.reyes@harbour.example",
  } as AuthenticatedUser);
}

afterEach(() => {
  forgetSendingHere();
  forgetQueuedMessages();
  window.localStorage.clear();
  window.sessionStorage.clear();
  queryClient.clear();
});

for (const firstCopyFirst of [true, false])
  test(`a page reloaded as its first message left puts the words back once (the first copy decided ${firstCopyFirst ? "first" : "second"})`, async () => {
    signIn();
    // Home hands the message to its new conversation, whose screen sends it under its id.
    stashFirstMessage(CHANNEL, WORDS);
    keepUnsent(CHANNEL, WORDS, [], "message-1");
    // The page goes before the server has it; the next page reads a thread without it.
    forgetSendingHere();
    const decide = [
      () => putBackFirstMessage(CHANNEL, false),
      () => putBackUnsent(CHANNEL, new Set()),
    ];
    for (const next of firstCopyFirst ? decide : decide.reverse()) await next();
    expect(inBox()).toBe(WORDS);
  });

/*
 * PAST THE SEND'S WAIT FOR THE JOIN (`SEND_WAITS_FOR_JOIN_MS`, 20 s) with a turn going, the message
 * waits as queued: the queue keeps it, in the tab for a reload (`queue-store.ts`), and its copy on its
 * way is let go (`forgetUnsent`). A first message's copy with no id stayed, and the page reloaded after
 * that offered it twice: from the queue, and back in the box.
 */
test("a first message queued past the send's wait, then reloaded, is offered once: from the queue", async () => {
  signIn();
  stashFirstMessage(CHANNEL, WORDS);
  keepUnsent(CHANNEL, WORDS, [], "message-1");
  // The wait is over and a turn is going: queued, as the conversation's screen does it.
  forgetUnsent(CHANNEL);
  setQueuedIn(conversationQueueKey(CHANNEL), [
    { id: "queued-1", text: WORDS, commandIds: [], attachments: [] },
  ]);
  // Reloaded: the page's memory goes, the tab's queue and kept copies stay.
  forgetSendingHere();
  // The queue has it: that is where it is offered from.
  expect(
    queuedIn(conversationQueueKey(CHANNEL)).map(({ text }) => text),
  ).toEqual([WORDS]);
  expect(await putBackFirstMessage(CHANNEL, false)).toBe(false);
  expect(await putBackUnsent(CHANNEL, new Set())).toBeNull();
  expect(box()).toBeUndefined();
});

test("a first message whose run started with its conversation is kept under its id, to be found later", async () => {
  signIn();
  stashFirstMessage(CHANNEL, WORDS, [], "message-1");
  forgetSendingHere();
  expect(await putBackFirstMessage(CHANNEL, false)).toBe(false);
  const unsent = await putBackUnsent(CHANNEL, new Set());
  expect(unsent).toMatchObject({ said: "put back", id: "message-1" });
  expect(unsent?.putBack?.id).toBe("message-1");
  expect(inBox()).toBe(WORDS);
});

test("a message said as not sent that turns up after all comes out of the box, unless the box changed", async () => {
  // Read here, not at the top: the cases above stand on their own where this doesn't exist yet.
  const { watchForLateArrival } = await import(
    "@/components/channels/composer/kept-first-message"
  );
  for (const typedSince of [false, true]) {
    signIn();
    keepUnsent(CHANNEL, WORDS, [], "message-1");
    forgetSendingHere();
    const unsent = await putBackUnsent(CHANNEL, new Set());
    const putBack = unsent?.putBack;
    if (!putBack) throw new Error("nothing put back");
    if (typedSince) {
      const draftKey = savedDraftKey(`conversation:${CHANNEL}`) ?? "";
      const typed = readSavedDraft(draftKey);
      if (!typed) throw new Error("no box");
      writeSavedDraft(draftKey, {
        ...typed,
        segments: [{ type: "text", text: `${WORDS}, in March` }],
      });
    }
    // The first look finds nothing; the second finds the message, stored after the first read.
    const reads = [[], [{ id: "message-1", role: "user" }]];
    const arrived = await watchForLateArrival(
      CHANNEL,
      putBack,
      async () => reads.shift() ?? null,
      () => true,
      async () => {},
    );
    if (typedSince) {
      expect(arrived).toBeNull();
      expect(inBox()).toBe(`${WORDS}, in March`);
    } else {
      expect(arrived).toEqual({ tookOut: true });
      expect(box()).toBeUndefined();
    }
    forgetSendingHere();
    window.localStorage.clear();
    window.sessionStorage.clear();
  }
});
