import {
  coordinatorBotIds,
  coordinatorConversationId,
  fromName,
  showsBot,
  showsConversation,
} from "@openbot/shared/coordinator";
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
 * choice. `settled` says the reads that decide it are in.
 */
export function useCoordinator() {
  const on = useProactivityOn();
  const brief = useQuery(morningBriefSettingsQueryOptions());
  const usage = useQuery(proactivityUsageQueryOptions());
  const held = queryClient.getQueryData<ChiefOfStaffAnswer>(
    chiefOfStaffKeys.state,
  );
  const known =
    Boolean(held?.chiefOfStaff) ||
    on === false ||
    on === "admin" ||
    Boolean(brief.data?.lastAt) ||
    Boolean(usage.data?.week.byBot.some((row) => row.chiefOfStaff));
  const state = useQuery({ ...chiefOfStaffQueryOptions(), enabled: known });
  const settled =
    known || (on !== undefined && !brief.isPending && !usage.isPending);
  return {
    known: known || Boolean(state.data?.chiefOfStaff),
    settled,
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
 * as any private Bot). Which Bot it is comes from its state (`getChiefOfStaff`), read directly: a
 * server that offers the new design answers that read without making anything (the backend's
 * "Reading the Chief of Staff makes nothing"), so the Bot is hidden whether or not it looked this
 * week, paused or not. A Bot of the person's own that they chose to run the checks stays listed
 * (shared/coordinator.ts). Today's design lists every Bot, as before, and reads nothing for this.
 *
 * `ready` is false until that answer is in: a list waits for it, so the Bot is never drawn and then
 * taken away. A read that fails counts as answered, and the list shows every Bot rather than none.
 */
export function useListedBot(): Listed {
  const redesign = useRedesign();
  const state = useQuery({ ...chiefOfStaffQueryOptions(), enabled: redesign });
  const coordinator = state.data?.chiefOfStaff ?? null;
  // The rule itself is shared with the phone (shared/coordinator.ts); this only reads it in.
  const ids = useMemo(() => coordinatorBotIds(coordinator), [coordinator]);
  const conversationId = coordinatorConversationId(coordinator);
  const shows = useCallback(
    (botId: string) => showsBot(botId, redesign, ids),
    [redesign, ids],
  );
  const showsChannel = useCallback(
    (channel: ListedChannel) =>
      showsConversation(
        {
          id: channel.id,
          botIds: channel.agentIds ?? channel.botIds,
          people: channel.shared === true,
        },
        redesign,
        ids,
        conversationId,
      ),
    [redesign, ids, conversationId],
  );
  const ready = !redesign || !state.isPending;
  return useMemo(
    () => ({
      shows,
      showsConversation: showsChannel,
      from: (botId: string, name: string) =>
        fromName(botId, name, redesign, ids),
      ready,
    }),
    [shows, showsChannel, redesign, ids, ready],
  );
}

/** A conversation as a list holds it: a summary (`agentIds`) or the API's conversation (`botIds`). */
export type ListedChannel = {
  id: string;
  agentIds?: readonly string[] | null;
  botIds?: readonly string[] | null;
  shared?: boolean | null;
};

/**
 * WHICH BOTS AND CONVERSATIONS A LIST SHOWS. `shows` takes a Bot; `showsConversation` a
 * conversation, less the coordinator's own in the new design (shared/coordinator.ts). `ready` is
 * false until the coordinator's state is in.
 */
export type Listed = {
  shows: (botId: string) => boolean;
  showsConversation: (channel: ListedChannel) => boolean;
  /** Who a row is from: the Bot's name, or "Checks across Bots" for the coordinator's. */
  from: (botId: string, name: string) => string;
  ready: boolean;
};

/**
 * A list of Bots as a list or picker draws it: the ones it shows, or undefined while the Bots or the
 * coordinator's state are still on its way.
 */
export function useListedBots<T extends { id: string }>(
  bots: readonly T[] | undefined,
): T[] | undefined {
  const listed = useListedBot();
  return useMemo(
    () =>
      bots && listed.ready
        ? bots.filter((bot) => listed.shows(bot.id))
        : undefined,
    [bots, listed],
  );
}

/**
 * The same rule for a list of conversations: the ones it draws, or undefined while the list or the
 * coordinator's state is still on its way, so its conversation is never drawn and then taken away.
 */
export function useListedConversations<T extends ListedChannel>(
  channels: readonly T[] | undefined,
): T[] | undefined {
  const listed = useListedBot();
  return useMemo(
    () =>
      channels && listed.ready
        ? channels.filter(listed.showsConversation)
        : undefined,
    [channels, listed],
  );
}
