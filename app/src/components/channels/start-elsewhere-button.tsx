import { useState } from "react";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import { useStartChannel } from "@/lib/channels/start";
import { failureToastType, loadFailureText } from "@/lib/load-failure";
import { stopIfNeedsCard } from "@/lib/plan/queries";

/**
 * THE WAY ON FROM A CONVERSATION THAT CAN'T TAKE A MESSAGE: a new conversation with the Bots the
 * message was for, which opens with the message as its first, as ChatGPT offers "Start new chat"
 * where a conversation can't go on. One Bot starts a conversation with it, several a group, as
 * Home's box starts them (`useStartChannel`).
 *
 * Drawn in the notice that says the message wasn't sent (chat-transcript.tsx `Stopped`), in Try
 * again's place. A start that fails says so in a toast, and the words stay in the box here.
 */
export function StartElsewhereButton({
  botIds,
  names,
  text,
}: {
  botIds: readonly string[];
  /** Each Bot's name, where it is known. */
  names: readonly (string | undefined)[];
  /** The message's words: the new conversation's first message. */
  text: string;
}) {
  const { start, startGroup } = useStartChannel();
  const [starting, setStarting] = useState(false);
  const only = botIds.length === 1 ? names[0] : undefined;
  const label =
    botIds.length > 1
      ? "Start a new conversation with them"
      : only
        ? `Start a new conversation with ${only}`
        : "Start a new conversation";
  return (
    <Button
      disabled={starting || botIds.length === 0}
      onClick={() => {
        const [first] = botIds;
        if (!first) return;
        // A new conversation's first message is a run the person pays for: while Bots can't run,
        // the dialog says why instead, as the box it came from does.
        if (stopIfNeedsCard()) return;
        setStarting(true);
        const started =
          botIds.length > 1
            ? startGroup([...botIds], text)
            : start(first, text);
        started
          .catch((error: unknown) => {
            const failed =
              error instanceof Error ? error : new Error(String(error));
            toast.add({
              type: failureToastType(failed),
              description: loadFailureText(
                failed,
                "Couldn't start the conversation. Try again in a moment.",
              ),
            });
          })
          .finally(() => setStarting(false));
      }}
      size="sm"
      variant="outline"
    >
      {label}
    </Button>
  );
}
