import {
  type InfiniteData,
  QueryClientContext,
  useInfiniteQuery,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { inSight } from "@/lib/notifications/show";
import { readSettled } from "@/lib/settled-read";
import { markChannelReadMutationOptions } from "./mutations";
import { useConversationOnScreen } from "./on-screen";
import {
  type ChannelPage,
  type ChannelSummary,
  channelKeys,
  channelListQueryOptions,
} from "./queries";
import { hasUnseenActivity } from "./unread";

const runEndListeners = new Map<string, Set<() => void>>();

/**
 * A run in this conversation ended here, however it ended: an answer, an error, or a card waiting on
 * the person. Said by the chat that streamed it, so the conversation open on screen is marked read
 * even when the roster never hears of the end: a failed run and a card with no words are not
 * reported as activity, and a task's thread has no row in the roster at all.
 */
export function runEndedIn(channelId: string): void {
  for (const listener of [...(runEndListeners.get(channelId) ?? [])])
    listener();
}

/**
 * The newest message each open conversation has on screen (`readThroughOf`), told by its transcript:
 * what a mark says the person read to, which the list gives back as `lastReadMessageId` and the next
 * opening opens after. Forgotten when the next opening starts, so a mark before the conversation is
 * drawn names no message rather than one from an earlier visit.
 */
const shownThrough = new Map<string, string>();

/**
 * The conversation on screen now shows `messageId` as its newest message. A mark is owed when that
 * moved (a turn ended with something newer, history arrived): the conversation is marked read
 * through it, while the person can see it (`useMarkOpenChannelRead`).
 */
export function readThrough(channelId: string, messageId: string): void {
  if (shownThrough.get(channelId) === messageId) return;
  shownThrough.set(channelId, messageId);
  runEndedIn(channelId);
}

function onRunEndedIn(channelId: string, listener: () => void): () => void {
  let heard = runEndListeners.get(channelId);
  if (!heard) {
    heard = new Set();
    runEndListeners.set(channelId, heard);
  }
  const forChannel = heard;
  forChannel.add(listener);
  return () => {
    forChannel.delete(listener);
    if (forChannel.size === 0) runEndListeners.delete(channelId);
  };
}

/**
 * Whether OpenBot is in front of the person now (`inSight`: its page shown and its window focused),
 * kept current as they switch away and back.
 */
function useInSight(): boolean {
  const [seen, setSeen] = useState(inSight);
  useEffect(() => {
    const update = () => setSeen(inSight());
    update();
    document.addEventListener("visibilitychange", update);
    window.addEventListener("focus", update);
    window.addEventListener("blur", update);
    return () => {
      document.removeEventListener("visibilitychange", update);
      window.removeEventListener("focus", update);
      window.removeEventListener("blur", update);
    };
  }, []);
  return seen;
}

/** How often a mark owed while OpenBot is out of sight checks again whether the person is back. */
const RECHECK_MS = 1_000;

/**
 * How long a mark after the opening's first waits for the rest of what a turn's end brings: the run
 * ending (`runEndedIn`), its newest message drawn (`readThrough`) and the Bot's line reaching the
 * roster (`unseen`) come within moments of each other, and each owed a mark of its own. One mark
 * goes, through the newest message, once they have settled.
 *
 * SEEN IN REAL USE (1 Jan 2027): three short turns sent mark-read two or three times each,
 * and each mark read the Bots' attention again.
 */
export const MARK_SETTLE_MS = 500;

/** What a conversation held unread when it was opened, before opening it marked it read. */
export type OpenedUnread = {
  /** A Bot had said something the person had not had on screen (`hasUnseenActivity`). */
  unseen: boolean;
  /** When the person had last had it open before this, or null for never. */
  readAt: string | null;
  /**
   * The newest message they had on screen at that read (`lastReadMessageId`), or null when the list
   * doesn't say: a server from before it, or a read that named no message.
   */
  readThrough: string | null;
};

/**
 * What each conversation held unread as it was opened, kept by the first mark of each opening. The
 * mark moves the conversation's last-read time to now before its history has even loaded, and where
 * the conversation opens (`opening-place.ts`) is decided once the history is drawn: read then, every
 * conversation would look read. Forgotten when the next opening starts.
 */
const openedUnread = new Map<string, OpenedUnread>();

function unreadNow(summary: ChannelSummary | undefined): OpenedUnread {
  return {
    unseen: summary !== undefined && hasUnseenActivity(summary),
    readAt: summary?.lastReadAt ?? null,
    readThrough: summary?.lastReadMessageId ?? null,
  };
}

/**
 * What the conversation held unread when it was opened, asked at the moment its place is decided.
 * Before the opening's first mark (a conversation drawn from what was kept, a window out of sight),
 * the roster has not been marked and says it as it is now. Something said since the mark is unread
 * too.
 */
export function useOpenedUnread(
  channelId: string | undefined,
): () => OpenedUnread {
  /*
   * Read from the roster at the moment it is asked, not subscribed to: nothing here draws from it,
   * and a screen drawn with no query client (an answer shown on its own) simply has nothing unread.
   */
  const queryClient = useContext(QueryClientContext);
  return useCallback(() => {
    if (channelId === undefined) return unreadNow(undefined);
    const roster = queryClient?.getQueryData<InfiniteData<ChannelPage>>(
      channelKeys.list(),
    );
    const summary = roster?.pages
      .flatMap((page) => page.channels)
      .find((row) => row.id === channelId);
    const now = unreadNow(summary);
    const opened = openedUnread.get(channelId);
    if (opened === undefined) return now;
    return {
      unseen: opened.unseen || now.unseen,
      readAt: opened.readAt,
      readThrough: opened.readThrough,
    };
  }, [channelId, queryClient]);
}

/**
 * Opening a conversation marks it read; a Bot replying while it is open marks it read again, and so
 * does any run in it ending (`runEndedIn`). Used by every screen that shows one conversation, one Bot
 * or several.
 *
 * ONLY WHILE THE PERSON CAN SEE IT. A conversation left open in a window behind others, or in OpenBot
 * Desktop while the person is away from the computer, is not read: what the Bot said there waits as
 * unread until they come back to it. The server tells the person's phone about an answer that is
 * still unread a while after it ended, so marking it read unseen would keep that from them, and not
 * marking it read when they did see it would tell them about what they just watched.
 *
 * EVERY OPEN MARKS IT, not only one the roster says is unseen. A run that ended while the person was
 * in another conversation, a failed one or one that ended on a card with no words, never reaches the
 * roster, and a task's thread has no row there at all: opened again, they are reading it.
 *
 * WHETHER THEY CAN SEE IT IS ASKED AT THE MOMENT OF MARKING (`inSight`), not taken from the last
 * focus event: with focus inside a frame on the page, switching to another app tells this window
 * nothing. A mark owed while out of sight asks again every `RECHECK_MS`, since coming back into a
 * frame tells this window nothing either.
 *
 * Read off the roster the sidebar renders, since the socket keeps its lastMessageAt live: it is the
 * one honest source for "has something new been said". Keyed on primitives, deliberately: the
 * optimistic patch changes the row OBJECT without changing these values, so an object dependency
 * would re-fire on its own write — and with lastMessageAt ahead of this browser's clock, loop.
 */
export function useMarkOpenChannelRead(channelId: string) {
  // On screen while shown: the server counts a run as watched only in a conversation on screen (on-screen.ts).
  useConversationOnScreen(channelId);
  const queryClient = useQueryClient();
  const markRead = useMutation(markChannelReadMutationOptions(queryClient));
  const roster = useInfiniteQuery(channelListQueryOptions());
  const summary = roster.data?.find((row) => row.id === channelId);
  const unseen = summary !== undefined && hasUnseenActivity(summary);
  const summaryRef = useRef(summary);
  summaryRef.current = summary;
  // What re-runs the marking promptly when the person comes back; the marking asks `inSight` itself.
  const seen = useInSight();
  /*
   * The conversation a mark is owed for, opened or a run ended in it since it was last marked. Owed
   * for any conversation this hook has not marked yet, so a route that changes conversation without
   * remounting marks the new one on open too.
   */
  const [marked, setMarked] = useState<string | null>(null);
  const owed = marked !== channelId;
  // Each opening starts with nothing kept of an earlier one's (`openedUnread`).
  const openingRef = useRef<string | null>(null);
  // Whether this opening has had its first mark: every later one settles first (`MARK_SETTLE_MS`).
  const markedOnceRef = useRef(false);
  if (openingRef.current !== channelId) {
    openingRef.current = channelId;
    markedOnceRef.current = false;
    openedUnread.delete(channelId);
    shownThrough.delete(channelId);
  }
  useEffect(() => onRunEndedIn(channelId, () => setMarked(null)), [channelId]);
  // Marked once the roster is in, so its first page doesn't arrive after the mark saying "unseen".
  const loaded = readSettled(roster);
  const markReadMutate = markRead.mutate;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `seen` re-runs it when the person comes back
  useEffect(() => {
    if (!loaded || !(unseen || owed)) return;
    const mark = () => {
      // What it held unread as it was opened, before this opening's first mark reads it as read.
      if (!openedUnread.has(channelId))
        openedUnread.set(channelId, unreadNow(summaryRef.current));
      setMarked(channelId);
      markedOnceRef.current = true;
      // Through the newest message on screen, once the transcript has said (`readThrough`).
      markReadMutate({ channelId, messageId: shownThrough.get(channelId) });
    };
    let recheck: ReturnType<typeof setInterval> | undefined;
    const markWhenSeen = () => {
      if (inSight()) {
        mark();
        return;
      }
      recheck = setInterval(() => {
        if (!inSight()) return;
        clearInterval(recheck);
        mark();
      }, RECHECK_MS);
    };
    if (!markedOnceRef.current) {
      markWhenSeen();
      return () => clearInterval(recheck);
    }
    // Another reason to mark within the wait starts it again, so they go as one.
    const settle = setTimeout(markWhenSeen, MARK_SETTLE_MS);
    return () => {
      clearTimeout(settle);
      clearInterval(recheck);
    };
  }, [channelId, loaded, unseen, owed, seen, markReadMutate]);
}
