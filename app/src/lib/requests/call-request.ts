import { useQuery } from "@tanstack/react-query";
import { type WorkDock, useWorkDock } from "@/lib/requests/drawn-once";
import { liveCardKey } from "@/lib/requests/live-cards";
import {
  type BotRequest,
  closedRequestsQueryOptions,
} from "@/lib/requests/queries";

/*
 * THE REQUEST A CARD IN THE CONVERSATION STANDS FOR, BY ITS TOOL CALL.
 *
 * A card a Bot draws to ask the person (a choice, an approval) is one projection of a request the server
 * keeps, joined by the call's id: "a task, timeline reference, Inbox item and tool card can be projections
 * of one decision. Join by an explicit relationship" (HANDOFF.md, The decision dock). So, where the dock is
 * in charge (`drawn-once.ts`), the card reads the request: open, the dock draws it and the card leads
 * there; ended, the card says how it ended from the server's receipt, in the words Inbox and the phone use
 * (`shared/request-ending.ts`), never a verdict of its own from its call's result.
 *
 * Where the dock is off (the old design, an older server) there is nothing here, and the card draws from
 * its call as it always did. An ended request older than the newest hundred closed is not found either.
 */
export type CallRequest = {
  /** The dock in charge of this conversation, or null. */
  dock: WorkDock | null;
  /** The request still waiting, as the dock lists it. */
  open: BotRequest | undefined;
  /** The request that ended, with the receipt the server wrote. */
  ended: BotRequest | undefined;
};

export function useCallRequest(toolCallId: string | undefined): CallRequest {
  const dock = useWorkDock();
  const open =
    dock && toolCallId
      ? dock.requests.find((request) => liveCardKey(request) === toolCallId)
      : undefined;
  const closed = useQuery({
    ...closedRequestsQueryOptions(),
    enabled: dock !== null && Boolean(toolCallId) && !open,
  });
  const ended =
    dock && toolCallId && !open
      ? closed.data?.find(
          (request) =>
            liveCardKey(request) === toolCallId &&
            request.state !== "open" &&
            Boolean(request.receipt),
        )
      : undefined;
  return { dock, open, ended };
}
