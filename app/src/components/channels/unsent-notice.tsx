import { useCallback, useState } from "react";
import { TurnEndedNotice } from "@/components/channels/chat-transcript";
import { sendBoxAgain } from "@/components/channels/composer/send-on-open";
import { CANT_SEND_HERE } from "@/lib/channels/send-refused";
import { unsentSaid } from "@/lib/channels/unsent";
import type { Failure } from "@/lib/load-failure";

/**
 * A MESSAGE THAT WASN'T SENT, ON A SCREEN WHOSE SEND STARTS ITS CONVERSATION: New conversation and
 * New Subthread. Said as a conversation says it (lib/channels/unsent.ts): the app's notice over the
 * box, the words back in the box, and Try again pressing the box's Send once more, under the same
 * start key, so a conversation the server did make is found, not made twice. A refusal for good is
 * said by its code, with no Try again (send-refused.ts); a hold is said calmly, with nothing to press.
 *
 * Before, each of these screens said it as red text over the box, with nothing to press: the same gap
 * a group's send had (staging E2E build 317).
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
   * Says `error`. `words` is the screen's own sentence for it, kept for anything the send-refusal
   * table doesn't name (a file the server refused, a server that said nothing): the one the screen
   * always said. A start that didn't reach OpenBot says what every send says (`UNREACHED_NOT_SENT`). `again` sends the same message once more, for words that never were in the
   * box (a suggestion pressed): Try again then sends them, not the box.
   */
  const say = useCallback(
    (error: unknown, words: Failure, again?: () => void) => {
      const said = unsentSaid(error);
      const named = !said.sendsAgain && said.ending.message !== CANT_SEND_HERE;
      setUnsent({
        // Nothing answered: said as every screen that sends says it, never in the screen's own words.
        reason: named || said.unreached ? said.ending : words,
        sendsAgain: said.sendsAgain,
        ...(again ? { again } : {}),
      });
    },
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
