import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { queries } from "../queries";
import { type HeldHere, heldHintOf } from "./held-hint";
import { onHeldHere } from "./held-for";

/**
 * The held "yes" line for one conversation's message box (./held-hint.ts): set each time a message here is held
 * (`onHeldHere`, as the dock hears it), shown while that request still waits in the list the dock reads (the same
 * query, so no second read), and gone once `edited` is called or the request leaves the list.
 */
export function useHeldHint(options: {
  conversationId: string;
  /** The Bot whose requests the dock lists, or null where there's no dock. */
  botId: string | null;
  /** A Bot's main chat, whose dock lists every request of the Bot's work. */
  isMain: boolean;
  /** Whether the dock is drawn at all: the new design, on a server that serves requests. */
  on: boolean;
}): { words: string | null; edited: () => void } {
  const { conversationId, botId, isMain, on } = options;
  const [held, setHeld] = useState<HeldHere>(null);
  useEffect(
    () =>
      onHeldHere(conversationId, (one) =>
        setHeld({ conversationId, requestId: one.requestId }),
      ),
    [conversationId],
  );
  const open = useQuery({
    ...queries.openRequests(botId ?? "", isMain ? null : conversationId),
    enabled: on && botId !== null && held !== null,
  });
  const words =
    on && botId !== null
      ? heldHintOf(held, conversationId, open.data?.requests ?? [])
      : null;
  return { words, edited: () => setHeld(null) };
}
