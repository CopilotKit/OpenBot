import { queries } from "../queries";
import type { EndingWords } from "../shared-copy/request-ending";
import { useLoad } from "../use-load";
import { useRedesign } from "../use-redesign";
import { endedRequestOf } from "./ended-words";

/**
 * How the request behind a card ended (./ended-words.ts), read where this server serves requests, once the card no
 * longer waits. Undefined everywhere else: the card then says what its conversation says, as it always did.
 */
export function useEndedRequest(
  toolCallId: string,
  asked: boolean,
): EndingWords | undefined {
  const { requests } = useRedesign();
  const closed = useLoad(queries.closedRequests(), requests && asked);
  return requests && asked
    ? endedRequestOf(closed.data, toolCallId)
    : undefined;
}
