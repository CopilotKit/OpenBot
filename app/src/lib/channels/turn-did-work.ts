import type { Message } from "@ag-ui/core";

/**
 * Whether a turn that failed had already done something: said something, or called a tool.
 *
 * A failed send puts the person's words back in the box, or back in the queue, so they can send
 * them again (`deliver` in channel-chat.tsx). That is right for a turn that never got going: a
 * refused request, a gateway that answered 503. It is wrong for a turn that worked for minutes
 * first. FOUND IN DOGFOODING: a Bot looked up HubSpot deals for five minutes and then failed, and
 * the same message came back ready to send. Sent again, the whole request runs from the start and
 * repeats what already ran, writes included. The message stays sent, the failure is said under the
 * turn, and the person decides what to ask next.
 *
 * `before` is every message the conversation held when the turn began.
 *
 * ONLY WHAT CAME AFTER THE TURN'S OWN MESSAGE (`turn`), when it is given and drawn. Earlier messages
 * can land while a send is out (the conversation's history read in, a reply finished away), and they
 * are not in `before`; counted as this turn's work, a send nothing answered kept its message as
 * sent, with its words gone from the box.
 */
export function turnDidWork(
  messages: readonly Message[],
  before: ReadonlySet<string>,
  turn?: string,
): boolean {
  const at =
    turn === undefined ? -1 : messages.findIndex(({ id }) => id === turn);
  return messages.some((message, index) => {
    if (index <= at) return false;
    if (before.has(message.id)) return false;
    if (message.role === "tool") return true;
    if (message.role !== "assistant") return false;
    if ((message.toolCalls?.length ?? 0) > 0) return true;
    return typeof message.content === "string" && message.content.trim() !== "";
  });
}
