import { toast } from "@/components/ui/toast";
import { failureSaid } from "@/lib/load-failure";
import type { RunNowAnswer } from "@/lib/proactive";

/**
 * WHAT A LOOK NOW SAID, WITHOUT MOVING THE PAGE: every Look now and Run now (the Chief of Staff's
 * header, its Tasks tab, a Bot's check-in) says its answer in a toast, the app's one place for word
 * about something the person just pressed. A sentence under the button pushed the header down and
 * shifted the whole page (found on the test box, Proactivity 2).
 *
 * - Queued: nothing to say; the button and the status line show it starting.
 * - A look already under way, or one that ran minutes ago (`look`): the server's sentence ("Already
 *   looking, started 1 minute ago."), with Open to watch or read it. One under way is opened at
 *   once (`open`), since that look is the one the person pressed for.
 * - Skipped (nothing it can read, paused): the server's sentence.
 * - Skipped because the person can no longer use the Bot (`unavailable`): which Bot as the title,
 *   and why and who to ask beneath it, never one sentence for every case.
 */
export function sayLookAnswer(answer: RunNowAnswer, open: () => void): void {
  if (answer.queued || !answer.why) return;
  if (answer.unavailable) {
    toast.add({
      title:
        answer.unavailable.reason === "deleted"
          ? `${answer.unavailable.botName} was deleted`
          : `${answer.unavailable.botName} isn't available to you`,
      description: answer.unavailable.sentence,
      type: "info",
    });
    return;
  }
  if (answer.look?.running) open();
  toast.add({
    title: answer.why,
    type: "info",
    ...(answer.look && !answer.look.running
      ? { actionProps: { children: "Open", onClick: open } }
      : {}),
  });
}

/** A Look now that failed, said where every other failure of a pressed button is: a toast. */
export function sayLookFailed(error: Error): void {
  toast.add({
    title: "Couldn't look now",
    description: failureSaid(error),
    type: "error",
  });
}
