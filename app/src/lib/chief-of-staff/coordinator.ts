import {
  coordinatorBotIds,
  coordinatorConversationId,
  fromName,
  namedInAnswer,
  namedRecordInAnswer,
  shownName,
  showsBot,
  showsConversation,
} from "@openbot/shared/coordinator";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import { type AgentProfile, agentListQueryOptions } from "@/lib/agents/queries";
import {
  type ChiefOfStaffAnswer,
  chiefOfStaffKeys,
  chiefOfStaffQueryOptions,
  proactivityUsageQueryOptions,
} from "@/lib/chief-of-staff/queries";
import { useRedesign } from "@/lib/deployment/queries";
import { useProactivityOn } from "@/lib/settings/proactivity-on";
import { readSettled } from "@/lib/settled-read";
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
 *
 * A server with the new design answers the state read without making anything (`getChiefOfStaff`:
 * "Reading it makes nothing", null for a person with none), as `useListedBot` reads it. There the
 * state is read directly: a coordinator OpenBot made on its own, that hasn't looked this week and
 * sent no brief, is still shown with its schedule, never offered Set up (a paid first look) over it.
 */
export function useCoordinator() {
  const redesign = useRedesign();
  const on = useProactivityOn();
  const brief = useQuery(morningBriefSettingsQueryOptions());
  const usage = useQuery(proactivityUsageQueryOptions());
  const held = queryClient.getQueryData<ChiefOfStaffAnswer>(
    chiefOfStaffKeys.state,
  );
  const inferred =
    Boolean(held?.chiefOfStaff) ||
    on === false ||
    on === "admin" ||
    Boolean(brief.data?.lastAt) ||
    Boolean(usage.data?.week.byBot.some((row) => row.chiefOfStaff));
  const state = useQuery({
    ...chiefOfStaffQueryOptions(),
    enabled: redesign || inferred,
  });
  const known = inferred || Boolean(state.data?.chiefOfStaff);
  const settled =
    inferred ||
    (redesign
      ? state.isSuccess
      : on !== undefined && readSettled(brief) && readSettled(usage));
  return {
    known,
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
 * Answered once stays answered: a failed read has no data, so reading it again puts it back in
 * TanStack Query's `pending`, and every observer that mounts reads a failed read again
 * (`retryOnMount`). A list whose rows read the rule too hid itself on each such read, which mounted
 * its rows again, which read it again: Routines for all Bots never showed its routines while the
 * read failed. So `ready` is `readSettled` (lib/settled-read.ts: answered or failed at least once),
 * never `!isPending`.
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
  const ready = !redesign || readSettled(state);
  return useMemo(
    () => ({
      shows,
      showsConversation: showsChannel,
      from: (botId: string, name: string) =>
        fromName(botId, name, redesign, ids),
      shown: (bot: ShownInput): ShownBot => {
        const said = shownName(bot.id, bot.name, redesign, ids);
        return said.checks
          ? // No orb of its own: the checks are no Bot, so nothing draws the Bot's colour or finish.
            {
              id: bot.id,
              name: said.name,
              checks: true,
              seed: null,
              finish: null,
            }
          : {
              id: bot.id,
              name: bot.name,
              checks: false,
              seed: bot.seed ?? null,
              finish: bot.finish ?? null,
            };
      },
      ready,
    }),
    [shows, showsChannel, redesign, ids, ready],
  );
}

/** What `shown` reads of a Bot: its id and name, and its orb's seed and finish where it has them. */
export type ShownInput = {
  id: string;
  name: string;
  seed?: string | null;
  finish?: string | null;
};

/**
 * A Bot as a screen names it (`Listed.shown`): `checks` says it is the coordinator's Bot in the new
 * design, named "Checks across Bots" with no orb of its own, whose conversations go back to the Inbox.
 */
export type ShownBot = {
  id: string;
  name: string;
  seed: string | null;
  finish: string | null;
  checks: boolean;
};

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
  /**
   * THE ONE WAY A SCREEN NAMES A BOT IT HOLDS: the Bot as it is, or for the coordinator's Bot in the
   * new design "Checks across Bots", `checks` true and no orb (shared/coordinator.ts `shownName`).
   * The driver line, Back, Hand back and a conversation's heading all read it.
   */
  shown: (bot: ShownInput) => ShownBot;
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
 * Bots read from the Bot list, each named by the one rule (`Listed.from`): for a screen that looks a
 * Bot up by id to say its name (a row's Bot, the name over an answer), not to list the Bots. Every Bot
 * stays in; the coordinator's is named "Checks across Bots" in the new design. Undefined while the
 * Bots or the coordinator's state are on their way, so its own name is never drawn and then replaced.
 */
export function useNamedBots<T extends { id: string; name: string }>(
  bots: readonly T[] | undefined,
): T[] | undefined {
  const listed = useListedBot();
  return useMemo(
    () =>
      bots && listed.ready
        ? bots.map((bot) => ({ ...bot, name: listed.from(bot.id, bot.name) }))
        : undefined,
    [bots, listed],
  );
}

/**
 * One Bot a screen was handed (a panel's Bot, a server read's Bot), named by the one rule: its own
 * name, or "Checks across Bots" for the coordinator's in the new design. Everything else kept as is.
 */
export function useNamedBot<T extends { id: string; name: string }>(bot: T): T {
  const listed = useListedBot();
  const name = listed.from(bot.id, bot.name);
  return useMemo(
    () => (name === bot.name ? bot : { ...bot, name }),
    [bot, name],
  );
}

/**
 * The person's Bots list (`agentListQueryOptions`) with every Bot named by the one rule: for a card or
 * screen that looks a Bot up to say its name. `data` is undefined until both are in.
 */
export function useNamedBotList(): { data: AgentProfile[] | undefined } {
  return { data: useNamedBots(useQuery(agentListQueryOptions()).data) };
}

/**
 * A tool's answer as a card draws it: every Bot it names said by the one rule, so the coordinator's
 * Bot reads "Checks across Bots" in the new design, never the name the server wrote in the answer
 * (shared/coordinator.ts `namedInAnswer`). Every settings and Routines card is drawn through it
 * (settings-tool-card.tsx), its output, its arguments and its approval's before and after.
 */
export function useNamedAnswer(): {
  value: (value: unknown) => unknown;
  record: (record: Record<string, unknown>) => Record<string, unknown>;
} {
  const redesign = useRedesign();
  const state = useQuery({ ...chiefOfStaffQueryOptions(), enabled: redesign });
  const coordinator = state.data?.chiefOfStaff ?? null;
  const ids = useMemo(() => coordinatorBotIds(coordinator), [coordinator]);
  return useMemo(
    () => ({
      value: (value: unknown) => namedInAnswer(value, redesign, ids),
      record: (record: Record<string, unknown>) =>
        namedRecordInAnswer(record, redesign, ids),
    }),
    [redesign, ids],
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
