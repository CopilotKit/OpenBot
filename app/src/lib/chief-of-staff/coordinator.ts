import { coordinatorBotIds, showsBot } from "@openbot/shared/coordinator";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import {
  type ChiefOfStaffAnswer,
  chiefOfStaffKeys,
  chiefOfStaffQueryOptions,
  proactivityUsageQueryOptions,
} from "@/lib/chief-of-staff/queries";
import { useRedesign } from "@/lib/deployment/queries";
import { useProactivityOn } from "@/lib/settings/proactivity-on";
import { morningBriefSettingsQueryOptions } from "@/lib/tasks-list/queries";
import { queryClient } from "@/query-client";

/** What reviews the Bots' checks together: the API's Chief of Staff, as its state answers it. */
export type Coordinator = NonNullable<ChiefOfStaffAnswer["chiefOfStaff"]>;

/** Who turned proactivity off for the person, as the switch says it, before the server is read. */
const offOf = (on: boolean | "admin" | undefined): string | null =>
  on === "admin" ? "admin" : on === false ? "person" : null;

/**
 * THE CHECKS ACROSS BOTS, READ WITHOUT MAKING ANY. The server makes the person's coordinator on any
 * read of it (`getChiefOfStaff`, its instructions, versions, connectors and closed items all set one
 * up when there is none), and opening a page must never do that ("Never auto-create a coordinator",
 * the redesign's Proactivity & reporting). So its state is read only once one is known to be there,
 * from reads that make nothing:
 *
 * - its state is already in hand (read or set up earlier in this tab);
 * - proactivity is off for the person, when the server makes none on a read;
 * - a morning brief has been sent, which only a coordinator sends;
 * - it looked this week, by the usage count.
 *
 * Until one of those says so, `known` is false and the settings page offers Set up, the person's own
 * choice. `settled` says the reads that decide it are in. With `ask` false it asks the server
 * nothing of its own (a list drawn in today's design, which has no use for it).
 */
export function useCoordinator({ ask = true }: { ask?: boolean } = {}) {
  const on = useProactivityOn({ ask });
  const brief = useQuery({
    ...morningBriefSettingsQueryOptions(),
    enabled: ask,
  });
  const usage = useQuery({ ...proactivityUsageQueryOptions(), enabled: ask });
  const held = queryClient.getQueryData<ChiefOfStaffAnswer>(
    chiefOfStaffKeys.state,
  );
  const known =
    Boolean(held?.chiefOfStaff) ||
    on === false ||
    on === "admin" ||
    Boolean(brief.data?.lastAt) ||
    Boolean(usage.data?.week.byBot.some((row) => row.chiefOfStaff));
  const state = useQuery({
    ...chiefOfStaffQueryOptions(),
    enabled: ask && known,
  });
  const settled =
    known || (on !== undefined && !brief.isPending && !usage.isPending);
  return {
    known: known || Boolean(state.data?.chiefOfStaff),
    settled,
    /** The reads that make nothing (the brief, the usage) are still on their way. */
    reading: brief.isPending || usage.isPending,
    state,
    coordinator: state.data?.chiefOfStaff ?? null,
    off: state.data ? state.data.off : offOf(on),
  };
}

/**
 * WHICH BOTS A LIST OF BOTS SHOWS: the one rule every list of the new design reads (the rail, the
 * phone's Bots list, Explore Bots in Bot settings and on Home, the Bots page).
 *
 * In the new design the Chief of Staff Bot is not a Bot the person talks to: its work is Checks
 * across Bots, a background check whose results land in the Inbox, set in Settings > Notifications.
 * So no list shows it. It is hidden, never deleted: its schedule, instructions, held-back items and
 * connections stay, and its old chat still opens for its owner (the server keeps it private to them,
 * as any private Bot). Which Bot it is comes from its state (`getChiefOfStaff`), read the way
 * `useCoordinator` reads it, so a list never makes one; a Bot of the person's own that they chose to
 * run the checks stays listed (shared/coordinator.ts). Today's design lists every Bot, as before.
 *
 * `ready` is false until that is known (the reads that say whether there is one, and its state when
 * there is): a list waits for it, so the Bot is never drawn and then taken away. A read that fails
 * counts as known, and the list shows every Bot rather than none.
 */
export function useListedBot(): {
  shows: (botId: string) => boolean;
  ready: boolean;
} {
  const redesign = useRedesign();
  const { known, reading, state, coordinator } = useCoordinator({
    ask: redesign,
  });
  // The rule itself is shared with the phone (shared/coordinator.ts); this only reads it in.
  const ids = useMemo(() => coordinatorBotIds(coordinator), [coordinator]);
  const shows = useCallback(
    (botId: string) => showsBot(botId, redesign, ids),
    [redesign, ids],
  );
  const ready = !redesign || !(reading || (known && state.isPending));
  return useMemo(() => ({ shows, ready }), [shows, ready]);
}
