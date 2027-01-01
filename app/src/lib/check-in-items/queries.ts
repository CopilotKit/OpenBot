import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";
import {
  getCheckInItem,
  listBotCheckInItems,
} from "@/lib/api/generated/check-ins/check-ins";
import type { CheckInItem, CheckInItemPage } from "@/lib/api/generated/model";
import { organizationId } from "@/lib/api/request";
import { hinted } from "@/lib/live/hinted";

/**
 * One item a Bot raised, open or not, read by its id: for a card that shows an item where it was
 * raised (a suggestion in a conversation) and keeps showing what became of it after a reload. Its
 * `status` is `open`, `started`, `dismissed` (hidden), `superseded` (cleared) or, from a newer server,
 * a status this app doesn't know yet.
 */
export type CheckInItemRecord = CheckInItem;

export const checkInItemKeys = {
  all: ["check-in-items"] as const,
  detail: (id: string) => ["check-in-items", "detail", id] as const,
  bot: (botId: string) => ["check-in-items", "bot", botId] as const,
};

/** How many findings a page of a Bot's Findings list reads at a time. */
export const BOT_FINDINGS_PAGE = 20;

/**
 * ONE BOT'S FINDINGS LIST: what it raised for the person, open, dismissed or started, newest first,
 * each with `openedAt` (listBotCheckInItems), a page at a time for Show more. Read again on the same
 * word the item itself is (`needsYou`), so a finding opened, started or dismissed anywhere moves here.
 */
export const botCheckInItemsQueryOptions = (botId: string) =>
  infiniteQueryOptions({
    queryKey: checkInItemKeys.bot(botId),
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }): Promise<CheckInItemPage> =>
      listBotCheckInItems(
        organizationId(),
        botId,
        {
          limit: BOT_FINDINGS_PAGE,
          ...(pageParam ? { cursor: pageParam } : {}),
        },
        { signal, fallback: "Couldn't load what this Bot found." },
      ),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    ...hinted("needsYou"),
  });

/**
 * Read again on the same word the suggestions list is (`needsYou`): an item started, hidden or
 * cleared anywhere moves on here too.
 */
export const checkInItemQueryOptions = (id: string) =>
  queryOptions({
    queryKey: checkInItemKeys.detail(id),
    queryFn: async ({ signal }): Promise<CheckInItemRecord> =>
      (
        await getCheckInItem(organizationId(), id, {
          signal,
          fallback: "Couldn't load this suggestion.",
        })
      ).checkInItem,
    ...hinted("needsYou"),
  });
