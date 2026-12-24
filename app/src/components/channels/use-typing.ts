import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { sendConversationTyping } from "@/lib/api/generated/conversations/conversations";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { readAgainIfGone } from "@/lib/groups";
import { onSharedLive } from "@/lib/live/shared-live";

/**
 * Who is typing in a shared conversation.
 *
 * The person's box says so (sendConversationTyping) at most every three seconds while their words
 * change; the server tells the others who have it open (`conversationTyping`), and keeps nothing.
 * Each name shows above the others' boxes until six seconds after its last frame, twice the gap, so
 * one late frame does not make it flicker.
 */

/** At most one "typing" from this box this often. */
export const TYPING_EVERY_MS = 3_000;
/** How long a name stays after its last frame. */
export const TYPING_SHOWN_MS = 6_000;
/** How often the names are checked for having gone quiet. */
const CHECK_EVERY_MS = 1_000;

/** Say the person is typing; called on every change of their words, sent at most every 3 s. */
export function useSayTyping(
  channelId: string,
  { now = Date.now }: { now?: () => number } = {},
): () => void {
  const queryClient = useQueryClient();
  const last = useRef<number | null>(null);
  const clock = useRef(now);
  clock.current = now;
  return useCallback(() => {
    const at = clock.current();
    if (last.current !== null && at - last.current < TYPING_EVERY_MS) return;
    last.current = at;
    sendConversationTyping(organizationId(), channelId, {
      "Idempotency-Key": idempotencyKey(),
    }).catch((error: unknown) => {
      // A missed "typing" costs only the others' line; the next change says it again. Taken out of
      // the conversation, though, the page says so.
      readAgainIfGone(queryClient, channelId, error);
    });
  }, [channelId, queryClient]);
}

/** The names of the others typing now, in the order they started, never the reader's. */
export function useWhoIsTyping(
  channelId: string,
  meId: string | undefined,
  { now = Date.now }: { now?: () => number } = {},
): string[] {
  const clock = useRef(now);
  clock.current = now;
  /** Each person typing: their name and when their last frame came. */
  const [typing, setTyping] = useState<
    ReadonlyMap<string, { name: string; at: number }>
  >(() => new Map());

  useEffect(() => {
    setTyping(new Map());
    return onSharedLive(channelId, (frame) => {
      if (frame.kind !== "typing" || frame.personId === meId) return;
      setTyping((current) => {
        const next = new Map(current);
        // Kept in its place: a name does not jump to the end on every keystroke.
        next.set(frame.personId, { name: frame.name, at: clock.current() });
        return next;
      });
    });
  }, [channelId, meId]);

  const anyone = typing.size > 0;
  useEffect(() => {
    if (!anyone) return;
    const timer = window.setInterval(() => {
      setTyping((current) => {
        const at = clock.current();
        const fresh = [...current].filter(
          ([, one]) => at - one.at < TYPING_SHOWN_MS,
        );
        return fresh.length === current.size ? current : new Map(fresh);
      });
    }, CHECK_EVERY_MS);
    return () => window.clearInterval(timer);
  }, [anyone]);

  return [...typing.values()].map((one) => one.name);
}

/** What the line above the box says, or null when nobody else is typing. */
export function typingLine(names: readonly string[]): string | null {
  if (names.length === 0) return null;
  if (names.length === 1) return `${names[0]} is typing…`;
  if (names.length === 2) return `${names[0]} and ${names[1]} are typing…`;
  return "Several people are typing…";
}
