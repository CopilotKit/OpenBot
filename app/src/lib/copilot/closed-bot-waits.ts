import type { BotRequest } from "@/lib/api/generated/model";
import {
  botRaisedInterrupts,
  type HeldInterrupt,
  type InterruptAnswer,
} from "@/lib/copilot/bot-raised-interrupts";
import { liveCardKey } from "@/lib/requests/live-cards";

/**
 * A BOT'S OWN WAIT THE SERVER CLOSED IS CLOSED HERE TOO, LIVE AND AFTER A RELOAD.
 *
 * A connected Bot pauses its run with an AG-UI interrupt, and the agent in this browser keeps it as
 * pending until a run names it in its `resume`. Opening the conversation replays the run that asked,
 * so the agent holds it again. But the server may have closed the request since: the person's answer
 * was stopped before it went (a stop is final, as Claude Code's Esc ends a pending permission prompt
 * and never asks it again), the conversation went past it, or it was deleted. Found by dogfooding:
 * after a stopped answer the conversation's card offered Allow again, and after a reload the question
 * was open once more while the server had closed it.
 *
 * So a wait counts as closed only on the server's positive word: its request in the closed list, in
 * this conversation, closed without an answer. Never on "not in the open list", which is also what a
 * question asked a moment ago looks like before the server lists it.
 */
export function closedRequestOfWait(
  interrupt: HeldInterrupt,
  closed: readonly BotRequest[] | undefined,
  conversationId: string,
): BotRequest | undefined {
  const key = interrupt.toolCallId ?? interrupt.id;
  return closed?.find(
    (request) =>
      request.source.kind === "interrupt" &&
      request.conversationId === conversationId &&
      request.state !== "open" &&
      request.receipt !== null &&
      liveCardKey(request) === key,
  );
}

/**
 * Whether the server closed this wait without an answer: stopped, gone past, deleted. One it closed
 * answered was carried to the Bot already, and is the agent's to forget, not to let go again.
 */
function closedUnanswered(request: BotRequest): boolean {
  return request.state !== "answered";
}

/**
 * The `resume` that lets go of every Bot's own wait the server closed without an answer: each
 * `cancelled`, which is how AG-UI says the person gave up on an interrupt
 * (docs.ag-ui.com/concepts/interrupts). The agent refuses any run that leaves a wait it holds
 * unnamed, so without this the person's next message would never leave the browser.
 */
export function letGoOfClosedWaits(
  pending: readonly HeldInterrupt[],
  closed: readonly BotRequest[] | undefined,
  conversationId: string,
): InterruptAnswer[] {
  return botRaisedInterrupts(pending).flatMap(
    (interrupt): InterruptAnswer[] => {
      const request = closedRequestOfWait(interrupt, closed, conversationId);
      return request && closedUnanswered(request)
        ? [{ interruptId: interrupt.id, status: "cancelled" }]
        : [];
    },
  );
}
