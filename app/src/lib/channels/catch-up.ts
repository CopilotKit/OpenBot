import { pollJitter } from "@openbot/shared/retry-wait";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { channelQueryOptions } from "./queries";

/**
 * AN OPEN CONVERSATION CATCHES UP ON WHAT IT DIDN'T HEAR.
 *
 * A conversation on screen learns that something new was said from the live socket. A socket can go
 * quiet without closing: a laptop that slept, a network that changed, a server replaced under a tab
 * left open for days. Nothing tells the page, so it shows what it had (found in dogfooding, 14 Dec
 * 2026: a Chief of Staff conversation open since Friday still showed Friday's morning brief on
 * Monday, while the header above it, read on its own, said the last look was that morning).
 *
 * The leaders don't trust a live stream alone. Discord's gateway replays what a client missed when
 * it resumes, and TanStack Query, which this app reads through, reads again what is on screen when
 * the page is seen again and when the network comes back, and polls where asked. So the conversation
 * asks its own read (`getConversation`, one row) when it was last spoken in:
 *
 * - when the page is seen again (Query's focus, which is the page's `visibilitychange`), however
 *   fresh its last read;
 * - when the network or OpenBot comes back (Query's reconnect; the socket's own reconnect reads every
 *   conversation's read again, `use-channel-events.ts`);
 * - every {@link CATCH_UP_EVERY_MS} or so while the page is seen, spread so pages opened together
 *   drift apart (`pollJitter`), and never while it is hidden.
 *
 * When that says something was said later than this page last knew, `onNews` reads the history for
 * what's new: only what follows what is on screen, so a check that finds nothing costs one small read.
 */

/** How often a conversation on screen asks when it was last spoken in, before the spread. */
export const CATCH_UP_EVERY_MS = 2 * 60_000;

/** Whether `next` is later than `known`; a time this page never had is later than none. */
export function saidSince(known: string | null, next: string | null): boolean {
  if (next === null) return false;
  if (known === null) return true;
  return Date.parse(next) > Date.parse(known);
}

/**
 * Keep the conversation `channelId` caught up while it is open: `onNews` is called each time its own
 * read says it was spoken in later than this page last knew. Not for what the page opened with, which
 * the opening's own read of the history brings.
 */
export function useCatchUp(channelId: string, onNews: () => void): void {
  const read = useQuery({
    ...channelQueryOptions(channelId),
    // Read again when the page is seen again or reconnects, however fresh the last read.
    refetchOnWindowFocus: "always",
    refetchOnReconnect: "always",
    // And now and then while the page is seen. Query pauses it while the page is hidden.
    refetchInterval: () => pollJitter(CATCH_UP_EVERY_MS),
    refetchIntervalInBackground: false,
  });
  const lastMessageAt = read.data?.lastMessageAt ?? null;
  const latest = useRef(onNews);
  latest.current = onNews;
  // What this page knew when it first read the conversation, then each later time it heard.
  const known = useRef<{ channelId: string; at: string | null } | null>(null);
  useEffect(() => {
    if (!read.isSuccess) return;
    const was = known.current;
    if (was === null || was.channelId !== channelId) {
      known.current = { channelId, at: lastMessageAt };
      return;
    }
    if (!saidSince(was.at, lastMessageAt)) return;
    known.current = { channelId, at: lastMessageAt };
    latest.current();
  }, [channelId, lastMessageAt, read.isSuccess]);
}
