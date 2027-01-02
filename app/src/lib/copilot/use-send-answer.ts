import { useState } from "react";
import { NothingWaiting } from "@/lib/copilot/person-waits";
import { useToolPlace } from "@/lib/copilot/tool-place";
import { type Failure, failureInstead } from "@/lib/load-failure";
import { asText } from "@/lib/plugins/tool-result";
import { noteAnsweredHere } from "@/lib/requests/answered-here";

/**
 * Sending the person's answer from a card: `sending` from the press until the call is over, and
 * `error`, with the card live again, when the answer didn't go.
 *
 * AN ANSWER THAT WENT IS NOTED AS THIS TAB'S, by the card's call (`noteAnsweredHere`), whether it was
 * pressed on the card or in the decision dock. The server lists the card as waiting until the
 * conversation's next run carries the answer, and with two cards asked in one step that run waits
 * for both: people saw the dock stay on the one they had answered, and later draw its close as news
 * from elsewhere, "Outcome unknown". Noted, the dock moves on to the next at once and
 * never reports back what the person just did (`request-dock.tsx`).
 */
export function useSendAnswer<Answer>(
  respond: ((answer: Answer) => Promise<void>) | undefined,
  otherwise = "Couldn't send your answer. Try again.",
) {
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<Failure | null>(null);
  const toolCallId = useToolPlace()?.toolCallId;
  /** Whether it went. */
  const send = async (answer: Answer): Promise<boolean> => {
    if (!respond) return false;
    setSending(true);
    setError(null);
    try {
      await respond(answer);
      if (toolCallId) noteAnsweredHere(`call:${toolCallId}`);
      return true;
    } catch (thrown) {
      setError(
        thrown instanceof NothingWaiting
          ? thrown
          : failureInstead(thrown, otherwise),
      );
      setSending(false);
      return false;
    }
  };
  return { sending, error, send };
}

/**
 * The answer of a card whose press does the thing itself (makes a Bot, saves a skill) and then tells
 * the Bot in a sentence: `answered` is that sentence once the call is over, `over` whether it is.
 *
 * WHAT THE PERSON DID STANDS, WHATEVER THE CALL'S OWN RESULT SAYS. A Bot made while its turn was being
 * stopped exists all the same, so a call that ends with a result that isn't this card's (`isAnswer`),
 * or that no longer waits, is drawn as what was settled here.
 */
export function useSettledAnswer(
  result: string | undefined,
  isAnswer: (result: string) => boolean,
) {
  const [settled, setSettled] = useState<{
    said: string;
    undelivered: boolean;
  } | null>(null);
  const recorded = result === undefined ? undefined : asText(result);
  const over = recorded !== undefined || settled?.undelivered === true;
  const answered =
    recorded !== undefined && isAnswer(recorded)
      ? recorded
      : over
        ? (settled?.said ?? null)
        : null;
  const settle = async (
    respond: (result: unknown) => Promise<void>,
    said: string,
  ) => {
    setSettled({ said, undelivered: false });
    try {
      await respond(said);
    } catch {
      setSettled({ said, undelivered: true });
    }
  };
  return { answered, over, settle };
}
