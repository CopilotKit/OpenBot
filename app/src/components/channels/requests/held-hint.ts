import { heldHint } from "@openbot/shared/affirmation-words";
import { useId, useState } from "react";
import type { ComposerHint } from "@/components/channels/composer/composer";
import type { RequestDock } from "./request-dock";

/**
 * WHY A HELD "YES" DIDN'T GO, SAID WHERE A SIGHTED PERSON LOOKS (the design's R50). A message that
 * only agrees, sent while a request waits, is held: the request comes forward and the words stay in
 * the box. A screen reader hears why in the dock's live region; a sighted person saw nothing
 * happen. So the box says it too, in the design's own words for a bare "yes" (`heldHint`), pointed
 * at the card above.
 *
 * Fed by what the dock already gives: every held message reaches `messageSent` with the request it
 * was held for, whichever way it was held (on the page, by the server's answer, or by the runtime's
 * refusal), and `requests` says whether it still waits. So the dock is passed through this, and the
 * screen gets the same dock back with `hint` beside it.
 *
 * The line goes when the person edits the box (`onEdit`), when the request is answered or ends (it
 * leaves the list), when it is saved for Later (it is no longer the card above), while a reply to a
 * request is open in the box, in another conversation, and when a message goes.
 */
export function useHeldHint(
  dock: RequestDock,
  conversationId: string,
): RequestDock & { hint: ComposerHint | null } {
  const id = useId();
  const [held, setHeld] = useState<{
    conversationId: string;
    requestId: string;
  } | null>(null);
  const messageSent = (heldFor?: string) => {
    dock.messageSent(heldFor);
    setHeld(
      heldFor && dock.on && !dock.reply
        ? { conversationId, requestId: heldFor }
        : null,
    );
  };
  const request =
    held && held.conversationId === conversationId && dock.on && !dock.reply
      ? dock.requests.find(
          (one) =>
            one.id === held.requestId &&
            one.state === "open" &&
            one.later === null,
        )
      : undefined;
  return {
    ...dock,
    messageSent,
    hint: request
      ? { id, words: heldHint(request.kind), onEdit: () => setHeld(null) }
      : null,
  };
}
