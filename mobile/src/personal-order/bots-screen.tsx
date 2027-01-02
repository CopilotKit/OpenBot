import type { MenuAction } from "@expo/ui/community/menu";
import { router, Stack } from "expo-router";
import { useCallback, useMemo, useState } from "react";
import { Alert, View } from "react-native";
import { useCSSVariable } from "uniwind";
import { ORGANIZATION_ID } from "../api";
import { openMainConversation } from "../api/generated/conversations/conversations";
import type { BotGroup, BotOrder } from "../api/generated/model";
import { authClient } from "../auth";
import { EmptyState, LoadMore, Notice, Screen } from "../components";
import { searchable, searchText } from "../conversation-search";
import { FoundRow } from "../found-row";
import { useTabRoot } from "../header";
import { IconFolderPlus, IconPlus, IconRobot, IconSearch } from "../icons";
import { openConversationWith } from "../open-conversation";
import { queries } from "../queries";
import type { RedesignOffer } from "../redesign";
import {
  botsFound,
  foundDetail,
  foundLines,
  foundTitle,
} from "../search-found";
import { SEARCH_GROUPS, SEARCH_HINTS } from "../shared-copy/search-covers";
import { SectionHeading } from "../subthreads/parts";
import { openBotSubthreads } from "../subthreads/use-scope";
import { useListedBots, useListedConversation } from "../use-listed-bots";
import { useLoad } from "../use-load";
import { useLoadPages } from "../use-load-pages";
import { usePull } from "../use-pull";
import type { RowBot } from "./bot-row";
import { BotsList } from "./bots-list";
import type { GroupChoice } from "./group-heading";
import { GroupSheet, type GroupSheetFor } from "./group-sheet";
import { HiddenBots, useHiddenBots } from "./hidden-bots";
import { asksByBot, orderQueries } from "./queries";
import {
  arranged,
  botEntry,
  dropRequest,
  groupMoveRequest,
  groupOf,
  groupStepRequest,
  groups,
  groupsSortable,
  orderFromBots,
  orderRows,
  pinRequest,
  stepRequest,
  topUnits,
} from "./rail-order";
import { useOrderActions } from "./use-order-actions";

/**
 * The Bots tab in the new design (the handoff's phone "bots" scene): the person's Bots in their own order, with their
 * groups and pins, each row opening the Bot and its chat button its chat. Where the server keeps the person's own
 * order (getDeployment `personalOrder`) the rows reorder by their grips and their menus, and groups are made from the
 * header's folder; on an older server the same rows show today's order, with nothing to move. A search in the header
 * covers what every search covers (../search-found.ts, shared/search-covers.ts): the Bots whose name holds the words,
 * in order, without groups, under Bots; then every conversation the server found, a Bot's main chat and a subthread
 * alike, under Conversations.
 */
export function RedesignedBots({ offer }: { offer: RedesignOffer }) {
  const { data: session } = authClient.useSession();
  const signedIn = Boolean(session);
  const foreground = useCSSVariable("--color-foreground") as string | undefined;
  const muted = useCSSVariable("--color-muted") as string | undefined;
  const bots = useLoad(queries.bots(), signedIn);
  const own = useLoad(orderQueries.botOrder(), signedIn && offer.personalOrder);
  const open = useLoad(orderQueries.openRequests(), signedIn && offer.requests);
  const asks = useMemo(() => asksByBot(open.data?.requests ?? []), [open.data]);
  // The Bots the person hid, folded away at the foot of the list, each with Show.
  const hidden = useHiddenBots(signedIn, offer.on);
  const [showError, setShowError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  // The conversations a search finds, under its Bots (below).
  const search = useLoadPages(
    queries.conversationSearch(query),
    signedIn && searchable(query),
  );
  const pull = usePull(
    bots.refresh,
    hidden.refresh,
    ...(offer.personalOrder ? [own.refresh] : []),
    ...(offer.requests ? [open.refresh] : []),
    ...(searchable(query) ? [search.refresh] : []),
  );
  const [sheet, setSheet] = useState<GroupSheetFor | null>(null);
  const [chatError, setChatError] = useState<string | null>(null);

  // The person's Bots less any they hid and the coordinator's (../coordinator.ts), which is Checks across Bots now.
  const shown = useListedBots(bots.data, offer.on, signedIn);
  const listed = useMemo(() => shown ?? [], [shown]);
  const byId = useMemo(
    () =>
      new Map<string, RowBot & { assignedToMe: boolean }>(
        listed.map((bot) => [bot.id, bot]),
      ),
    [listed],
  );
  // The person's own order where the server keeps one and it has been read; else today's, which nothing moves.
  const fallback = useMemo(() => orderFromBots(listed), [listed]);
  const order: BotOrder = offer.personalOrder && own.data ? own.data : fallback;
  const movable = offer.personalOrder && Boolean(own.data);
  const searching = query.trim().length > 0;
  const sortable = movable && !searching;

  const rows = useMemo(() => {
    if (!searching)
      return orderRows(
        order,
        listed.map((bot) => bot.id),
      );
    // A search lists the matching Bots in order, every one at the top level, so none hides in a folded group.
    const matches = botsFound(
      arranged(order).flatMap((id) => {
        const bot = byId.get(id);
        return bot ? [bot] : [];
      }),
      query,
    ).map((bot) => bot.id);
    const flat: BotOrder = {
      entries: matches.map((botId) => ({
        kind: "bot",
        bot: botEntry(order, botId) ?? { botId, pinned: false, placed: false },
      })),
    };
    return orderRows(flat, matches);
  }, [order, listed, searching, query, byId]);

  /*
   * AND THE CONVERSATIONS IT FINDS, under the Bots: the server's search of every conversation, a Bot's main chat as
   * well as a subthread, by the rule every search keeps (../search-found.ts). A main chat whose Bot is listed above
   * opens from that Bot's row, so it is listed once.
   */
  const { shows } = useListedConversation(offer.on, signedIn);
  const foundConversations = useMemo(() => {
    if (!searching || !search.data || !shows) return undefined;
    const matched = rows.flatMap((row) =>
      row.kind === "bot" ? (byId.get(row.botId) ?? []) : [],
    );
    return foundLines(matched, search.data.filter(shows)).flatMap((line) =>
      line.kind === "main" || line.kind === "subthread" ? [line] : [],
    );
  }, [searching, search.data, shows, rows, byId]);

  const nameOf = useCallback(
    (botId: string) => byId.get(botId)?.name ?? "Bot",
    [byId],
  );
  const actions = useOrderActions(nameOf);

  // The design's row: tapping a Bot opens its chat; the button at its end opens the Subthreads tab showing that Bot,
  // its title set to the Bot as if chosen there. The Bot's own page stays one tap away, from its name in that chat.
  const subthreadsOf = (botId: string) =>
    openBotSubthreads(botId, (href) => router.navigate(href));
  // The Bot's chat: its main chat where the server keeps one, else the chat the person already has with it.
  const chat = async (botId: string) => {
    setChatError(null);
    try {
      if (!offer.mainConversations) return await openConversationWith(botId);
      const { conversation } = await openMainConversation(
        ORGANIZATION_ID,
        botId,
      );
      router.push({
        pathname: "/conversation",
        params: { channelId: conversation.id, agentId: botId },
      });
    } catch (error) {
      setChatError(
        error instanceof Error && error.message
          ? error.message
          : `Couldn't open the chat with ${nameOf(botId)}.`,
      );
    }
  };

  const botMenu = (row: { botId: string; pinned: boolean }) => {
    if (!sortable) return undefined;
    const { botId } = row;
    const assigned = byId.get(botId)?.assignedToMe === true;
    const current = groupOf(order, botId);
    const up = stepRequest(order, botId, -1, true);
    const down = stepRequest(order, botId, 1, true);
    const pin = pinRequest(order, botId, !row.pinned, assigned);
    const menu: MenuAction[] = [
      ...(up
        ? [{ id: "up", title: "Move up", image: "arrow.up" as const }]
        : []),
      ...(down
        ? [{ id: "down", title: "Move down", image: "arrow.down" as const }]
        : []),
      ...(pin
        ? [
            {
              id: "pin",
              title: row.pinned ? "Unpin" : "Pin",
              image: row.pinned ? ("pin.slash" as const) : ("pin" as const),
            },
          ]
        : []),
      {
        id: "move",
        title: "Move to group",
        image: "folder",
        subactions: [
          ...groups(order).map(
            (group): MenuAction => ({
              id: `group:${group.id}`,
              title: group.name,
              state: group.id === current?.id ? "on" : "off",
            }),
          ),
          { id: "new-group", title: "New group", image: "folder.badge.plus" },
          ...(current ? [{ id: "ungroup", title: "Remove from group" }] : []),
        ],
      },
    ];
    const onPick = (id: string) => {
      if (id === "up") return void actions.placeBot(botId, up);
      if (id === "down") return void actions.placeBot(botId, down);
      if (id === "pin") return void actions.pinBot(botId, pin);
      if (id === "new-group") return setSheet({ kind: "new", botIds: [botId] });
      if (id === "ungroup" && current)
        return void actions.placeBot(botId, {
          groupId: null,
          after: { kind: "group", id: current.id },
        });
      if (id.startsWith("group:")) {
        const groupId = id.slice("group:".length);
        if (groupId !== current?.id) void actions.placeBot(botId, { groupId });
      }
    };
    return { actions: menu, onPick };
  };

  const groupChoice = (group: BotGroup, choice: GroupChoice) => {
    if (choice === "edit") return setSheet({ kind: "edit", group });
    if (choice === "up" || choice === "down")
      return void actions.changeGroup(
        group.id,
        groupStepRequest(order, group.id, choice === "up" ? -1 : 1),
      );
    Alert.alert(
      "Remove group?",
      // The design's words, with the phone's Bots list in place of the web app's sidebar.
      `Remove ${group.name} from your Bots? All bots and their chats will stay available.`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Remove group",
          style: "destructive",
          onPress: () => void actions.removeGroup(group),
        },
      ],
    );
  };

  const units = topUnits(order);
  const unitIndex = (groupId: string) =>
    units.findIndex((unit) => unit.kind === "group" && unit.id === groupId);
  const notice =
    bots.error ??
    own.error ??
    actions.refusal ??
    chatError ??
    showError ??
    (searching ? search.error : undefined);
  const hiddenCount = hidden.bots?.length ?? 0;
  // Home, the tab's title, New group where groups can be made, New Bot.
  const header = useTabRoot("(bots)", [
    ...(movable
      ? [
          {
            label: "New group",
            sf: "folder.badge.plus" as const,
            icon: IconFolderPlus,
            onPress: () => setSheet({ kind: "new", botIds: [] }),
          },
        ]
      : []),
    {
      label: "New Bot",
      sf: "plus",
      icon: IconPlus,
      onPress: () => router.push("/new-bot"),
    },
  ]);

  return (
    <Screen>
      <Stack.Screen
        options={{
          headerShown: true,
          // Search is the bar's own search button on iOS 26, the toolbar's search icon on Android.
          headerSearchBarOptions: {
            placeholder: SEARCH_HINTS.bots,
            headerIconColor: foreground,
            textColor: foreground,
            hintTextColor: muted,
            placement: "integratedButton",
            onChangeText: (event) => setQuery(event.nativeEvent.text),
            onCancelButtonPress: () => setQuery(""),
            onClose: () => setQuery(""),
          },
          ...header,
        }}
      />
      <BotsList
        rows={rows}
        bots={byId}
        needsYou={(botId) => (asks.get(botId) ?? 0) > 0}
        sortable={sortable}
        groupsSortable={groupsSortable(order)}
        refreshing={pull.refreshing}
        onRefresh={pull.onRefresh}
        onOpen={(botId) => void chat(botId)}
        onChat={subthreadsOf}
        botMenu={botMenu}
        onToggleGroup={(group) =>
          void actions.changeGroup(group.id, { folded: !group.folded })
        }
        onGroupChoice={groupChoice}
        canMoveGroup={(groupId, direction) => {
          const i = unitIndex(groupId);
          return i >= 0 && units[i + direction] !== undefined;
        }}
        onDropBot={(botId, drop) =>
          void actions.placeBot(botId, dropRequest(order, botId, drop))
        }
        onDropGroup={(groupId, over, before) =>
          void actions.changeGroup(
            groupId,
            groupMoveRequest(order, groupId, over, before),
          )
        }
        header={
          notice || (searching && rows.length > 0) ? (
            <View>
              {notice ? (
                <View className="px-4 pt-2 pb-2">
                  <Notice message={notice} />
                </View>
              ) : null}
              {/* A search's first group, as the design's search heads it: the Bots it found. */}
              {searching && rows.length > 0 ? (
                <View className="px-2">
                  <SectionHeading title={SEARCH_GROUPS.bots} />
                </View>
              ) : null}
            </View>
          ) : undefined
        }
        empty={
          searching ? (
            // Nothing found of either kind, once the server has answered for the conversations.
            !searchable(query) ? (
              <EmptyState
                icon={IconSearch}
                title="Keep typing"
                description="Type at least 2 characters to search your Bots and all your chats."
              />
            ) : foundConversations?.length === 0 ? (
              <EmptyState
                icon={IconSearch}
                title="No matches"
                description={`No Bot or chat has “${searchText(query)}” in its name or recent messages.`}
              />
            ) : undefined
          ) : // Waits for the hidden Bots too, so it never says "No Bots yet" to someone who hid theirs.
          shown && hidden.bots ? (
            hiddenCount ? (
              <EmptyState
                icon={IconRobot}
                title="No Bots on your list"
                description="The Bots you hid are below."
              />
            ) : (
              <EmptyState
                icon={IconRobot}
                title="No Bots yet"
                description="Make your first Bot with the + button."
              />
            )
          ) : undefined
        }
        footer={
          searching ? (
            foundConversations?.length ? (
              <View className="px-2">
                <View className={rows.length ? "mt-2.5" : undefined}>
                  <SectionHeading title={SEARCH_GROUPS.conversations} />
                </View>
                {foundConversations.map(({ conversation }) => {
                  const bot = byId.get(conversation.botIds[0] ?? "");
                  return (
                    <FoundRow
                      key={conversation.id}
                      title={foundTitle(conversation, bot?.name)}
                      detail={foundDetail(conversation, bot?.name)}
                      bot={
                        conversation.main === true
                          ? (bot ?? { name: "" })
                          : undefined
                      }
                      onPress={() =>
                        router.push({
                          pathname: "/conversation",
                          params: { channelId: conversation.id },
                        })
                      }
                    />
                  );
                })}
                <LoadMore
                  more={search.more}
                  loading={search.loadingMore}
                  onPress={() => void search.loadMore()}
                />
              </View>
            ) : undefined
          ) : (
            <HiddenBots
              bots={hidden.bots ?? []}
              onOpen={(botId) => {
                setShowError(null);
                void chat(botId);
              }}
              onError={setShowError}
            />
          )
        }
      />
      <GroupSheet
        open={sheet}
        order={order}
        bots={arranged(order).flatMap((id) => {
          const bot = byId.get(id);
          return bot ? [bot] : [];
        })}
        onClose={() => setSheet(null)}
        onCreate={actions.createGroup}
        onEdit={actions.editGroup}
      />
    </Screen>
  );
}
