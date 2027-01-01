import { useCallback, useState } from "react";
import { TurnEndedNotice } from "@/components/channels/chat-transcript";
import { sendBoxAgain } from "@/components/channels/composer/send-again";
import { unsentSaid } from "@/lib/channels/unsent";
import type { Failure } from "@/lib/load-failure";

/**
 * A MESSAGE THAT WASN'T SENT, ON A SCREEN WHOSE SEND STARTS ITS CONVERSATION: New conversation. Said
 * as a conversation says it (lib/channels/unsent.ts): the app's notice over the box, the words back in
 * the box, and Try again pressing the box's Send once more. A refusal for good has no Try again; a
 * hold is said calmly, with nothing to press.
 *
 * Before, the screen said it as red text over the box, with nothing to press: the same gap a group's
 * send had (staging E2E build 317).
 *
 * `sendAgainKey` is the box's (`Composer` `sendAgainKey`).
 */
export function useUnsentNotice(sendAgainKey: string) {
  const [unsent, setUnsent] = useState<{
    reason: Failure;
    sendsAgain: boolean;
    again?: () => void;
  } | null>(null);
  /**
   * Says `error` in `words`, the screen's own sentence for it, the one it always said (a file the
   * server refused, a start that didn't reach OpenBot). `again` sends the same message once more, for
   * words that never were in the box (a suggestion pressed): Try again then sends them, not the box.
   */
  const say = useCallback(
    (error: unknown, words: Failure, again?: () => void) =>
      setUnsent({
        reason: words,
        sendsAgain: unsentSaid(error).sendsAgain,
        ...(again ? { again } : {}),
      }),
    [],
  );
  const clear = useCallback(() => setUnsent(null), []);
  const notice = unsent ? (
    <div className="w-full px-3.5 pb-2">
      <TurnEndedNotice
        reason={unsent.reason}
        onDismiss={clear}
        {...(unsent.sendsAgain
          ? {
              onSendUnsent: () => {
                if (unsent.again) {
                  clear();
                  unsent.again();
                  return;
                }
                // Nothing in the box to send: nothing changes.
                if (sendBoxAgain(sendAgainKey)) clear();
              },
            }
          : {})}
      />
    </div>
  ) : null;
  return { unsent, say, clear, notice };
}
