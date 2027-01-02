import type { Message } from "@ag-ui/core";
import { readLiveCheckIn } from "@openbot/shared/live-check-in";
import { readBrief } from "@openbot/shared/orchestration";
import { readFiring } from "@openbot/shared/routine-firing";
import { wordsOf } from "@/lib/channels/ask-again";
import { splitChatOrigin } from "./chat-origin";

/**
 * Whether a person's message in this conversation is one the person typed in OpenBot, and so theirs
 * to send again as themselves (the notice's Try again, `tryTurnAgain`).
 *
 * NOTHING IN A PERSON'S NAME THEY DIDN'T TYPE. A conversation's thread also holds messages with the
 * person's role that nobody typed here: a Slack or Teams participant's (another person, named on its
 * participant line, `splitChatOrigin`), and, in older conversations, a routine's firing, a task's
 * brief from its Bot and a check-in (`readFiring`, `readBrief`, `readLiveCheckIn`). Sent again from
 * here, any of them would go as the person's own message. The transcript draws each as what it is
 * (chat-transcript.tsx), and a refused turn that isn't the person's is never theirs to send again
 * either (`askAgain`).
 */
export function typedHere(message: Message): boolean {
  if (message.role !== "user") return false;
  const words = wordsOf(message);
  return (
    splitChatOrigin(words) === null &&
    readFiring(words) === null &&
    readBrief(words) === null &&
    readLiveCheckIn(words) === null
  );
}
