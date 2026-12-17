import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";
import {
  listBotRoutineOrTriggerRuns,
  listBotRoutinesAndTriggers,
} from "@/lib/api/generated/bot-routines-and-triggers/bot-routines-and-triggers";
import type {
  BotRoutineItemKind,
  BotRoutineOrTrigger,
  BotRoutineOrTriggerRun,
} from "@/lib/api/generated/model";
import { organizationId } from "@/lib/api/request";
import { hinted } from "@/lib/live/hinted";
import { everyPage, RUNS_PAGE, type RunsPage } from "@/lib/routines/queries";
import { refreshWhenBotAdminOff } from "./bot-admin-off";

/**
 * Bot Admin's Routines & triggers: everything that starts one Bot on its own, whoever set it up
 * (its routines, goals, proactive checks, goal triggers and event wake-ups), as the server answers
 * it (`listBotRoutinesAndTriggers`). Only a Bot's owner, its Bot admins and organization admins are
 * answered, and only where Bot Admin is on.
 *
 * NOTHING HERE IS A CONVERSATION. A run's words stay in its conversation, and the server names a
 * conversation (`postsIn.title`) only for the person who set the item up.
 */
export type BotRoutineRecord = BotRoutineOrTrigger;

/** One run of an item, or for an event wake-up one event that reached it. */
export type BotRoutineRunRecord = BotRoutineOrTriggerRun;

/** The kinds a request can name. An answer may carry a kind a newer server added. */
const KINDS: readonly BotRoutineItemKind[] = [
  "routine",
  "goal",
  "check_in",
  "trigger",
  "event_wake_up",
];

/**
 * The item's kind as a request names it, or null for one a newer server added that this app can't
 * ask about: such an item is listed, and its switch and history are left out.
 */
export function requestKind(item: BotRoutineRecord): BotRoutineItemKind | null {
  return (KINDS as readonly string[]).includes(item.kind)
    ? (item.kind as BotRoutineItemKind)
    : null;
}

export const botRoutineKeys = {
  all: ["bot-routines"] as const,
  list: (botId: string) => ["bot-routines", botId, "list"] as const,
  runs: (botId: string, kind: string, itemId: string) =>
    ["bot-routines", botId, "runs", kind, itemId] as const,
};

/** Every routine and trigger of one Bot, in the server's order: each goal's triggers after it. */
export function botRoutinesQueryOptions(botId: string) {
  return queryOptions({
    queryKey: botRoutineKeys.list(botId),
    queryFn: ({ signal }): Promise<BotRoutineRecord[]> =>
      everyPage(async (params) => {
        const page = await listBotRoutinesAndTriggers(
          organizationId(),
          botId,
          params,
          {
            signal,
            fallback: "Couldn't load this Bot's routines and triggers.",
          },
        ).catch((error: unknown) => {
          refreshWhenBotAdminOff(error);
          throw error;
        });
        return { items: page.items, nextCursor: page.nextCursor };
      }),
    // Read again when the server says a routine, a goal or a check changed.
    ...hinted(["routines", "activity"]),
  });
}

/**
 * One item's run history, newest first, a page at a time. A history only grows, so it is read a
 * page at a time and never to its end (`routineRunsQueryOptions` says why).
 */
export function botRoutineRunsQueryOptions(
  botId: string,
  kind: BotRoutineItemKind,
  itemId: string,
) {
  return infiniteQueryOptions({
    queryKey: botRoutineKeys.runs(botId, kind, itemId),
    queryFn: async ({
      pageParam,
      signal,
    }): Promise<RunsPage<BotRoutineRunRecord>> => {
      const page = await listBotRoutineOrTriggerRuns(
        organizationId(),
        botId,
        kind,
        itemId,
        { limit: RUNS_PAGE, ...(pageParam ? { cursor: pageParam } : {}) },
        { signal, fallback: "Couldn't load its runs." },
      ).catch((error: unknown) => {
        refreshWhenBotAdminOff(error);
        throw error;
      });
      return { runs: page.runs ?? [], nextCursor: page.nextCursor ?? null };
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    select: (data): BotRoutineRunRecord[] => data.pages.flatMap((p) => p.runs),
    ...hinted(["routines", "activity"]),
  });
}
