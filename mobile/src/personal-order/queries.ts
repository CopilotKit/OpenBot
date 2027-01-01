/**
 * What the Bots tab reads in the new design: the person's own order of their Bots, and which Bots wait on them. Keyed
 * by kind (../queries.ts), so ../live-updates.ts reads each again when the socket says it changed: a `bots` change reads
 * the order again, a `requests` change what waits.
 */
import { everyPage, ME, ORGANIZATION_ID } from "../api";
import { listBots } from "../api/generated/bots/bots";
import type { BotOrder, BotRequest } from "../api/generated/model";
import { getBotOrder } from "../api/generated/personal-order/personal-order";
import { listRequests } from "../api/generated/requests/requests";
import { KINDS } from "../queries";
import { readOrder } from "./rail-order";

/** The order's key: under `bots`, so a Bot changing anywhere reads it again. */
export const BOT_ORDER_KEY = [...KINDS.bots, "order"] as const;

/** The key of the Bots the person hid: under `bots`. */
export const HIDDEN_BOTS_KEY = [...KINDS.bots, "hidden"] as const;

/** The key of the requests still open, by Bot: under `requests`. */
export const OPEN_REQUESTS_KEY = [...KINDS.requests, "open", "byBot"] as const;

/** Which Bots have a request still open on the person, put off for later or not. */
export type OpenRequests = { asks: Map<string, number> };

/** The ones that count for a Bot's mark: a request put off for later doesn't light it. */
export function asksByBot(
  requests: readonly BotRequest[],
): Map<string, number> {
  const asks = new Map<string, number>();
  for (const request of requests) {
    if (request.later) continue;
    asks.set(request.botId, (asks.get(request.botId) ?? 0) + 1);
  }
  return asks;
}

export const orderQueries = {
  /** The person's own order, read tolerantly (./rail-order.ts `readOrder`). Only where getDeployment says personalOrder. */
  botOrder: () => ({
    queryKey: BOT_ORDER_KEY,
    queryFn: async (): Promise<BotOrder> =>
      readOrder(await getBotOrder(ORGANIZATION_ID)),
  }),
  /**
   * The Bots the person hid from their own list (listBots hidden=true), for the folded Hidden section at the foot of
   * the Bots tab. Under `bots`, so hiding or showing a Bot anywhere reads it again.
   */
  hiddenBots: () => ({
    queryKey: HIDDEN_BOTS_KEY,
    queryFn: () =>
      everyPage(
        (page) => listBots(ORGANIZATION_ID, { hidden: true, ...page }),
        (page) => page.bots,
      ),
  }),
  /** Every request still open on the person, counted by Bot. Only where getDeployment says requests. */
  openRequests: () => ({
    queryKey: OPEN_REQUESTS_KEY,
    queryFn: async (): Promise<OpenRequests> => ({
      asks: asksByBot(
        await everyPage(
          (page) =>
            listRequests(ORGANIZATION_ID, ME, { state: "open", ...page }),
          (page) => page.requests,
        ),
      ),
    }),
  }),
};
