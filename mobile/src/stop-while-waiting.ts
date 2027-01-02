/**
 * STOP WHILE THE BOT WAITS FOR YOU, IN THE MESSAGE BOX.
 *
 * While a Bot's turn here waits on the person (a question, an approval, a request at its browser, a step held while
 * they have the computer), no run is going, so the box's Stop, which names the runs going (`stopConversationRun`), had
 * none to stop and was not offered: the only way out was to answer. Claude Code's Esc interrupts at any prompt, a
 * permission prompt included (code.claude.com/docs/en/interactive-mode), and ChatGPT agent can be stopped at any point,
 * a browser the person took over included (openai.com/index/introducing-chatgpt-agent). So Stop is offered while the
 * turn waits too, as the web app's box offers it, and sends `stopConversation`, which names no run: the server ends
 * the turn through its one Stop (runs/person-stop.ts), closing what waited as stopped. A request the person holds at
 * the Bot's browser stays theirs until they hand it back.
 *
 * Offered only where the server says it serves that Stop (getDeployment's `conversationStop`), in a conversation with
 * one Bot (a group has no single thread of the person's), and never beside the run's own Stop. Once pressed it is not
 * offered again until the waits are read again and one is still there.
 */

/** A request as the phone lists it: where it was raised, and whether it still waits. */
type Listed = { conversationId: string | null; state: string };

/** Whether a Bot here waits on the person: a request raised in this conversation, or an approval asked in it. */
export function waitsOnPersonHere(
  conversationId: string | undefined,
  requests: readonly Listed[],
  approvalsHere: number,
): boolean {
  if (!conversationId) return false;
  return (
    approvalsHere > 0 ||
    requests.some(
      (request) =>
        request.conversationId === conversationId && request.state === "open",
    )
  );
}

/** Whether the box offers the Stop for a turn that waits on the person. */
export function offersWaitStop(input: {
  /** getDeployment's `conversationStop`: this server serves `stopConversation`. */
  served: boolean;
  group: boolean;
  /** The run's own Stop is offered: it stops the turn, waits and all. */
  runStopOffered: boolean;
  waitsHere: boolean;
  /** Pressed already, and the waits not read again since. */
  pressed: boolean;
}): boolean {
  return (
    input.served &&
    !input.group &&
    !input.runStopOffered &&
    input.waitsHere &&
    !input.pressed
  );
}
