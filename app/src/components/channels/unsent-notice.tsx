import { useCallback, useState } from "react";
import { TurnEndedNotice } from "@/components/channels/chat-transcript";
import { sendBoxAgain } from "@/components/channels/composer/send-on-open";
import { unsentNotice } from "@/lib/channels/unsent";
import type { Failure } from "@/lib/load-failure";

/**
 * A MESSAGE THAT WASN'T SENT, ON A SCREEN WHOSE SEND STARTS ITS CONVERSATION: New conversation and
 * New Subthread. Said as a conversation says it (lib/channels/unsent.ts): the app's notice over the
 * box, the words back in the box, and Try again pressing the box's Send once more, under the same
 * start key, so a conversation the server did make is found, not made twice. A refusal for good is
 * said by its code, with no Try again (send-refused.ts); a hold is said calmly, with nothing to press.
 *
 * Before, each of these screens said it as red text over the box, with nothing to press: the same gap
 * a group's send had (seen in real use).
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
   * Says `error`. `words` is the screen's own sentence for it, kept only for a failure that never was
   * OpenBot's answer, and a refusal for good the table doesn't name (`unsentNotice`): whatever OpenBot
   * answered, or nothing answering, is said by the one rule. `again` sends the same message once
   * more, for words that never were in the box (a suggestion pressed): Try again then sends them,
   * not the box.
   */
  const say = useCallback(
    (error: unknown, words: Failure, again?: () => void) => {
      // Whatever OpenBot answered, or nothing answering, said by the one rule (lib/channels/unsent.ts).
      setUnsent({ ...unsentNotice(error, words), ...(again ? { again } : {}) });
    },
    [],
  );
  const clear = useCallback(() => setUnsent(null), []);
  const notice = unsent ? (
    <div className="w-full px-3.5 pb-2">
      <TurnEndedNotice
        // Said by a send from this screen: seen where it was sent.
        bringIntoView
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
