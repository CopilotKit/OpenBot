import { router } from "expo-router";
import { Button } from "heroui-native/button";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import {
  AccessibilityInfo,
  Pressable,
  useColorScheme,
  View,
} from "react-native";
import { useSharedValue } from "react-native-reanimated";
import { ORGANIZATION_ID } from "../api";
import { updateConversation } from "../api/generated/conversations/conversations";
import type { ConversationSummary } from "../api/generated/model";
import { placePinnedConversation } from "../api/generated/personal-order/personal-order";
import { authClient } from "../auth";
import { finishOf, finishPaint } from "../bot-finish";
import {
  closeSweptRow,
  cn,
  EmptyState,
  Icon,
  LoadMore,
  Notice,
  Refresh,
  ScreenList,
  Text,
} from "../components";
import { searchable, searchText } from "../conversation-search";
import { FoundRow } from "../found-row";
import { IconCheck, IconMessages, IconSearch } from "../icons";
import { newSubthreadHref } from "../main-chat/new-subthread";
import { openConversationWith } from "../open-conversation";
import { KINDS, queries } from "../queries";
import { readAgain, writePinned } from "../query-client";
import type { RedesignOffer } from "../redesign";
import {
  botsFound,
  type FoundLine,
  foundDetail,
  foundLines,
  foundTitle,
  type SearchBot,
} from "../search-found";
import { deleteKindOf } from "../shared-copy/conversation-actions";
import { INBOX_WORDS } from "../shared-copy/inbox-words";
import { mentionsUnread, unseen } from "../shared-copy/unread";
import { pressSaid } from "../unsent";
import { useListedBots, useListedConversation } from "../use-listed-bots";
import { useLoad } from "../use-load";
import { useLoadPages } from "../use-load-pages";
import { useNewestPages } from "../use-newest-pages";
import { usePull } from "../use-pull";
import { confirmDelete, confirmLeave, openRename } from "./actions";
import { BotSubthreadsHeader } from "./bot-header";
import { rowPaint } from "./paint";
import {
  NoHits,
  type PinDrag,
  SectionHeading,
  SortablePin,
  UndoToast,
} from "./parts";
import { subthreadPeek } from "./peek";
import { SubthreadPeek } from "./peek-card";
import {
  narrowedSearch,
  openRequests,
  type ShowOnly,
  subthreadPages,
} from "./queries";
import { type Group, type RowPaint, SubthreadListRow } from "./row";
import {
  DRIVER_FILTER_EMPTY,
  type DriverFilter,
  type ListRow,
  listRow,
  pinMoveRequest,
  pinPositionMessage,
  reorderShown,
  requestAttention,
  subthreadSections,
  subthreadsOf,
} from "./sections";

/**
 * One line of the list: a section's heading, a row, or what a section says with nothing in it; and, in a search, a
 * group's heading (Bots, Conversations), a Bot found by name, or a Bot's main chat (../search-found.ts).
 */
type Line =
  | { kind: "heading"; group: Group }
  | { kind: "row"; group: Group; row: ListRow; index: number }
  | { kind: "none"; text: string }
  | Exclude<FoundLine<SearchBot>, { kind: "subthread" }>;

const TITLES: Record<Group, string> = {
  pinned: "Pinned",
  review: INBOX_WORDS.review,
  rest: "Subthreads",
};

/** Conversations as the list's rows, with what waits in each; a Bot's main chat left out where the server has them. */
function rowsOf(
  items: readonly ConversationSummary[] | undefined,
  waits: ReturnType<typeof requestAttention>,
  main: boolean,
  shows: ((conversation: ConversationSummary) => boolean) | undefined,
): ListRow[] {
  // Nothing until the one rule is known (never the coordinator's conversation, in the new design).
  if (!shows) return [];
  return (main ? subthreadsOf(items ?? []) : [...(items ?? [])])
    .filter(shows)
    .map((conversation) => listRow(conversation, waits.get(conversation.id)));
}

/** The subthreads Show only narrows to, in words: "shared", "archived", or "archived shared". */
function kindOf(only: ShowOnly): string {
  return [only.archived && "archived", only.shared && "shared"]
    .filter(Boolean)
    .join(" ");
}

/** What the undo toast offers back. */
type Undo = { message: string; id: string; archived: boolean };

/**
 * THE SUBTHREADS TAB, IN THE NEW DESIGN: Pinned, For review, Subthreads, each row once. Pinned and For review show
 * only with rows in them; Subthreads always shows, with the driver filter at its heading. Each folds on its own.
 *
 * Each part the server must serve shows only where it says it serves it (`offer`): the person's pin order, archive
 * and the driver filter with `personalOrder`; a Bot's main chat left out and unread as the server decides it with
 * `mainConversations`; For review with `requests`. Search covers what every search covers (../search-found.ts): the
 * Bots by name, then every conversation across every Bot, a Bot's main chat included, under Bots and Conversations.
 * Its Show only choices, as the design's search draws them: Shared (with `listFilters`) lists the shared conversations
 * and groups, and Archived (with `personalOrder`) the archived ones, where each can be unarchived. A shared
 * conversation is listed under Subthreads with the rest, as the design lists it; Shared is how to see them alone.
 */
export function SubthreadList({
  offer,
  working,
  wide,
  open,
  onOpen,
  onFirst,
  query,
  searchOpen,
  setError,
  notices,
  refreshOrganizations,
  botId = null,
}: {
  offer: RedesignOffer;
  /**
   * One Bot's subthreads only (the Bots tab's Subthreads button, or the Subthreads tab's title), or every Bot's. One
   * Bot's list starts with Chat with {Bot}, its settings and New subthread (./bot-header.tsx).
   */
  botId?: string | null;
  /** Signed in and working in an organization: the list reads. */
  working: boolean;
  /** A big screen, with the conversation open beside the list. */
  wide: boolean;
  open: string | null;
  onOpen: (id: string) => void;
  /** The first row, for the conversation a big screen opens beside the list before one is picked. */
  onFirst: (id: string | null) => void;
  query: string;
  /** The header's search is open, empty or not: Archived is offered. */
  searchOpen: boolean;
  setError: (message: string) => void;
  /** What the screen has to say above the list: a failure, a sign-in to renew, notifications off. */
  notices?: ReactNode;
  refreshOrganizations: () => Promise<unknown>;
}) {
  const scheme = useColorScheme();
  const me = authClient.useSession().data?.user.id;
  const personal = offer.personalOrder;
  const [filter, setFilter] = useState<DriverFilter>(personal ? "you" : "all");
  const shownFilter: DriverFilter = personal ? filter : "all";
  const [folded, setFolded] = useState<Record<Group, boolean>>({
    pinned: false,
    review: false,
    rest: false,
  });
  const [only, setOnly] = useState<ShowOnly>({
    shared: false,
    archived: false,
  });
  const [undo, setUndo] = useState<Undo | null>(null);
  // The pins in the order the person just gave them, shown while the server takes it.
  const [placing, setPlacing] = useState<string[] | null>(null);

  const subthreads = useNewestPages(
    subthreadPages({
      botId,
      filter: shownFilter,
      archived: false,
      personalOrder: personal,
      withSubthreads: offer.mainConversations,
    }),
    working,
  );
  const searching = query.trim().length > 0;
  // Search's Show only choices, each where the server serves it: Shared with `listFilters`, Archived with
  // `personalOrder`.
  const shown: ShowOnly = {
    shared: searchOpen && offer.listFilters && only.shared,
    archived: searchOpen && personal && only.archived,
  };
  const narrowing = shown.shared || shown.archived;
  const search = useLoadPages(
    queries.conversationSearch(query),
    working && searching && !narrowing && searchable(query),
  );
  const archived = useNewestPages(
    narrowedSearch(query.trim(), shown, personal),
    working && narrowing,
  );
  const requests = useLoad(openRequests(), working && offer.requests);
  const bots = useLoad(queries.bots(), working);
  const pull = usePull(
    narrowing
      ? archived.refresh
      : searching
        ? search.refresh
        : subthreads.refresh,
    ...(offer.requests ? [requests.refresh] : []),
    refreshOrganizations,
  );

  const byId = useMemo(
    () => new Map((bots.data ?? []).map((bot) => [bot.id, bot])),
    [bots.data],
  );
  const waits = useMemo(
    () => requestAttention(requests.data?.requests ?? []),
    [requests.data],
  );
  const main = offer.mainConversations;
  // This list is the new design's: the coordinator's own conversation is never in it.
  const { shows } = useListedConversation(true, working);
  const rows = useMemo(
    () => rowsOf(subthreads.data, waits, main, shows),
    [subthreads.data, waits, main, shows],
  );
  const sections = useMemo(() => {
    const split = subthreadSections(rows, shownFilter);
    if (!placing) return split;
    const at = new Map(placing.map((id, index) => [id, index]));
    return {
      ...split,
      pinned: [...split.pinned].sort(
        (a, b) => (at.get(a.id) ?? 0) - (at.get(b.id) ?? 0),
      ),
    };
  }, [rows, shownFilter, placing]);
  const pinIds = sections.pinned.map((row) => row.id);
  const first =
    sections.pinned[0]?.id ??
    sections.review[0]?.id ??
    sections.rest[0]?.id ??
    null;
  useEffect(() => onFirst(first), [first, onFirst]);

  /*
   * WHAT A SEARCH FINDS, by the one rule every search keeps (../search-found.ts, shared/search-covers.ts): the Bots
   * whose name holds the words, then every conversation the server found, a Bot's main chat as well as a subthread.
   * The list's own rule leaves main chats out of the Subthreads; a search never does, or a Bot's one-to-one chat could
   * be found nowhere on the phone.
   */
  const listedBots = useListedBots(bots.data, true, working);
  const searchFound = useMemo(
    () =>
      !narrowing && searching && search.data && shows
        ? foundLines(
            searchable(query) ? botsFound(listedBots ?? [], query) : [],
            search.data.filter(shows),
          )
        : undefined,
    [narrowing, searching, search.data, shows, query, listedBots],
  );
  const found = useMemo(
    () =>
      narrowing
        ? rowsOf(archived.data, waits, main, shows)
        : searchFound
          ? searchFound.flatMap((line) =>
              line.kind === "subthread"
                ? [listRow(line.conversation, waits.get(line.conversation.id))]
                : [],
            )
          : undefined,
    [narrowing, archived.data, searchFound, waits, main, shows],
  );

  const failed = (failure: unknown, fallback: string) =>
    setError(pressSaid(failure, fallback));

  /** Write a subthread's change into every list that shows it, then read them again for what the server made of it. */
  const changed = (id: string, change: Partial<ConversationSummary>) => {
    const apply = (items: readonly ConversationSummary[]) =>
      items.map((item) => (item.id === id ? { ...item, ...change } : item));
    subthreads.patch(apply);
    archived.patch(apply);
    if (change.pinned !== undefined)
      writePinned([...KINDS.conversations, "search"], id, change.pinned);
    readAgain(
      [...KINDS.conversations, "list"],
      [...KINDS.conversations, "search"],
    );
  };

  const togglePin = (row: ListRow) => {
    const pinned = !row.pinned;
    setError("");
    void (async () => {
      try {
        // The server keeps at most 50 pins; past that it refuses in its own words, which the notice shows.
        const saved = await updateConversation(ORGANIZATION_ID, row.id, {
          pinned,
        });
        changed(row.id, { pinned: saved.pinned ?? pinned });
        AccessibilityInfo.announceForAccessibility(
          pinned ? `${row.title} pinned` : `${row.title} unpinned`,
        );
      } catch (failure) {
        failed(
          failure,
          pinned
            ? "Couldn't pin that subthread. Try again."
            : "Couldn't unpin that subthread. Try again.",
        );
      }
    })();
  };

  const setArchived = (row: ListRow, to: boolean, offerUndo = true) => {
    setError("");
    void (async () => {
      try {
        const saved = await updateConversation(ORGANIZATION_ID, row.id, {
          archived: to,
        });
        changed(row.id, {
          archivedAt: saved.archived
            ? (saved.archivedAt ?? new Date().toISOString())
            : null,
        });
        if (offerUndo)
          setUndo({
            id: row.id,
            archived: to,
            message: to ? "Subthread archived" : "Subthread unarchived",
          });
      } catch (failure) {
        failed(
          failure,
          to
            ? "Couldn't archive that subthread. Try again."
            : "Couldn't unarchive that subthread. Try again.",
        );
      }
    })();
  };

  /** Put pin `id` at place `to` among the pins shown, then tell a screen reader where it went. */
  const place = (id: string, to: number) => {
    const request = pinMoveRequest(pinIds, id, to);
    if (!request) return;
    const next = reorderShown(pinIds, id, to);
    setPlacing(next);
    setError("");
    const title = sections.pinned.find((row) => row.id === id)?.title ?? "";
    AccessibilityInfo.announceForAccessibility(
      pinPositionMessage(title, to, next.length),
    );
    void (async () => {
      try {
        const order = await placePinnedConversation(
          ORGANIZATION_ID,
          id,
          request,
        );
        const ranks = new Map(
          order.pins.map((pin) => [pin.conversationId, pin.pinRank]),
        );
        const apply = (items: readonly ConversationSummary[]) =>
          items.map((item) =>
            ranks.has(item.id)
              ? { ...item, pinRank: ranks.get(item.id) }
              : item,
          );
        subthreads.patch(apply);
      } catch (failure) {
        failed(failure, "Couldn't move that pin. Try again.");
      } finally {
        setPlacing(null);
      }
    })();
  };

  const lifted = useSharedValue(-1);
  const dy = useSharedValue(0);
  const heights = useSharedValue<number[]>([]);
  const drag: PinDrag = { lifted, dy, heights };

  const actions = {
    open: (row: ListRow) => onOpen(row.id),
    togglePin,
    // All subthread options, as the design's: the subthread opens, with its whole menu over it. A group's details are
    // that menu's People in this group, as on its bar.
    options: (row: ListRow) => {
      onOpen(row.id);
      router.push({
        pathname: "/subthread-options",
        params: { channelId: row.id },
      });
    },
    ...(personal
      ? { archive: (row: ListRow) => setArchived(row, !row.archived) }
      : {}),
    shift: (row: ListRow, delta: -1 | 1) => {
      const from = pinIds.indexOf(row.id);
      if (from >= 0) place(row.id, from + delta);
    },
    rename: (row: ListRow) =>
      openRename(row.id, row.conversation.summary?.trim() ?? ""),
    remove: (row: ListRow) => {
      setError("");
      confirmDelete({
        id: row.id,
        title: row.title,
        kind: deleteKindOf({
          botCount: row.conversation.botIds.length,
          shared: row.conversation.shared,
        }),
        failed: setError,
      });
    },
    // Leave, for a conversation somebody else owns, and beside Delete for the owner of a shared one (`endingsOf`).
    ...(me
      ? {
          leave: (row: ListRow) => {
            setError("");
            confirmLeave({
              id: row.id,
              title: row.title,
              me,
              failed: setError,
            });
          },
        }
      : {}),
  };

  const paintOf = (botId: string | undefined): RowPaint | undefined => {
    const bot = botId ? byId.get(botId) : undefined;
    if (!bot) return undefined;
    return rowPaint(finishPaint(finishOf(bot)?.finish, scheme));
  };

  const drawRow = (
    row: ListRow,
    group: Group,
    index: number,
    grip?: ReactNode,
  ) => {
    const conversation = row.conversation;
    const isOpen = wide && row.id === open;
    const bot = row.botId ? byId.get(row.botId) : undefined;
    const unread =
      !isOpen &&
      (offer.mainConversations && conversation.unread !== undefined
        ? conversation.unread
        : unseen(conversation));
    return (
      <SubthreadListRow
        row={row}
        group={group}
        index={index}
        pins={pinIds.length}
        canMove={group === "pinned" && pinIds.length > 1 && personal}
        unread={unread}
        mentions={isOpen ? 0 : mentionsUnread(conversation)}
        working={Boolean(conversation.busy) || conversation.work.length > 0}
        selected={isOpen}
        botName={bot?.name}
        driverName={row.driver === "bot" ? (bot?.name ?? "A Bot") : undefined}
        paint={paintOf(row.botId)}
        actions={actions}
        grip={grip}
        peek={
          <SubthreadPeek
            peek={subthreadPeek(
              conversation,
              row.title,
              row.attention && !row.later ? row.attention : undefined,
            )}
            bot={bot}
          />
        }
      />
    );
  };

  // The lines drawn: each section's heading and rows, or the search's matches alone, in the search's groups.
  const lines: Line[] = useMemo(() => {
    if (found && searchFound) {
      const rowOf = new Map(found.map((row) => [row.id, row]));
      let index = 0;
      return searchFound.flatMap((line): Line[] => {
        if (line.kind !== "subthread") return [line];
        const row = rowOf.get(line.conversation.id);
        return row ? [{ kind: "row", group: "rest", row, index: index++ }] : [];
      });
    }
    if (found)
      return found.map((row, index) => ({
        kind: "row",
        group: "rest",
        row,
        index,
      }));
    const out: Line[] = [];
    const add = (group: Group, items: ListRow[]) => {
      out.push({ kind: "heading", group });
      if (!folded[group])
        items.forEach((row, index) => {
          out.push({ kind: "row", group, row, index });
        });
    };
    if (sections.pinned.length) add("pinned", sections.pinned);
    if (sections.review.length) add("review", sections.review);
    if (subthreads.data && (rows.length > 0 || shownFilter !== "all")) {
      add("rest", sections.rest);
      if (sections.rest.length === 0 && rows.length === 0)
        out.push({ kind: "none", text: DRIVER_FILTER_EMPTY[shownFilter] });
    }
    return out;
  }, [
    found,
    searchFound,
    sections,
    folded,
    subthreads.data,
    rows.length,
    shownFilter,
  ]);

  const sectionSize = (group: Group) =>
    group === "pinned"
      ? sections.pinned.length
      : group === "review"
        ? sections.review.length
        : sections.rest.length;

  /** One of Search's Show only choices: a checkbox the person ticks, by its name. */
  const showOnly = (choice: keyof ShowOnly, label: string) => (
    <Pressable
      key={choice}
      accessibilityRole="checkbox"
      accessibilityState={{ checked: only[choice] }}
      accessibilityLabel={label}
      onPress={() => setOnly((was) => ({ ...was, [choice]: !was[choice] }))}
      className="h-11 flex-row items-center gap-2 rounded-[3px] px-3 active:bg-fill"
    >
      <View
        className={cn(
          "size-4 items-center justify-center rounded-[3px] border border-border",
          only[choice] && "border-foreground bg-foreground",
        )}
      >
        {only[choice] ? (
          <Icon icon={IconCheck} size={12} color="accent-background" />
        ) : null}
      </View>
      <Text className="text-sm">{label}</Text>
    </Pressable>
  );
  // The design's Show only, in its order (Shared, then Archived), each where the server serves it.
  const choices = searchOpen
    ? [
        ...(offer.listFilters ? [showOnly("shared", "Shared")] : []),
        ...(personal ? [showOnly("archived", "Archived")] : []),
      ]
    : [];
  const archivedToggle =
    choices.length > 0 ? (
      <View className="mx-2 mb-1 flex-row flex-wrap self-start">{choices}</View>
    ) : null;

  // One Bot's list starts with its main chat, its settings and New subthread, as the design's phone list does.
  const scopedBot = botId ? byId.get(botId) : undefined;
  // The Bot's main chat, as the same read of its conversations lists it (`main`, where the server keeps main chats),
  // and whether it holds something new, as a row decides it: the server's own `unread`, else from its last message and
  // last read. Not while it is open beside the list.
  const mainChat = main
    ? subthreads.data?.find((conversation) => conversation.main === true)
    : undefined;
  const mainUnread =
    mainChat !== undefined &&
    !(wide && mainChat.id === open) &&
    (mainChat.unread ?? unseen(mainChat));
  const botHeader =
    scopedBot && !found ? (
      <BotSubthreadsHeader
        bot={scopedBot}
        unread={mainUnread}
        dot={paintOf(scopedBot.id)?.badge}
        onChat={() => {
          setError("");
          openConversationWith(scopedBot.id).catch((failure: unknown) =>
            failed(failure, `Couldn't open the chat with ${scopedBot.name}.`),
          );
        }}
        onSettings={() =>
          router.push({ pathname: "/bot", params: { botId: scopedBot.id } })
        }
        onNew={() => router.push(newSubthreadHref(scopedBot.id))}
      />
    ) : null;

  const searchMore = narrowing ? archived : search;
  // A read that failed, in the server's words, until one succeeds.
  const readError = narrowing
    ? archived.error
    : searching
      ? search.error
      : subthreads.error;
  const empty = narrowing ? (
    archived.data ? (
      <EmptyState
        icon={IconSearch}
        title="No matches"
        description={
          query.trim()
            ? `No ${kindOf(shown)} subthread has “${searchText(query)}” in its name or recent messages.`
            : `No ${kindOf(shown)} subthreads.`
        }
      />
    ) : undefined
  ) : searching ? (
    !searchable(query) ? (
      <EmptyState
        icon={IconSearch}
        title="Keep typing"
        description="Type at least 2 characters to search your Bots and all your chats."
      />
    ) : search.data ? (
      <EmptyState
        icon={IconSearch}
        title="No matches"
        description={`No Bot or chat has “${searchText(query)}” in its name or recent messages.`}
      />
    ) : (
      <EmptyState icon={IconSearch} title="Searching…" />
    )
  ) : subthreads.data ? (
    botHeader ? (
      // New subthread is at the top already, under the Bot's chat.
      <EmptyState
        icon={IconMessages}
        title="Subthreads you start or take over appear here."
      />
    ) : (
      <EmptyState
        icon={IconMessages}
        title="No subthreads yet."
        action={
          <Button onPress={() => router.push(newSubthreadHref(botId))}>
            New subthread
          </Button>
        }
      />
    )
  ) : undefined;

  return (
    <View className="flex-1">
      <ScreenList
        className="flex-1"
        data={lines}
        keyExtractor={(line) =>
          line.kind === "row"
            ? `${line.group}:${line.row.id}`
            : line.kind === "heading"
              ? `heading:${line.group}`
              : line.kind === "group"
                ? `group:${line.title}`
                : line.kind === "bot"
                  ? `bot:${line.bot.id}`
                  : line.kind === "main"
                    ? `main:${line.conversation.id}`
                    : "none"
        }
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName={wide ? "px-2 pt-1 pb-6" : "px-2 pt-3 pb-24"}
        keyboardDismissMode="on-drag"
        onScrollBeginDrag={closeSweptRow}
        refreshControl={
          <Refresh refreshing={pull.refreshing} onRefresh={pull.onRefresh} />
        }
        ListHeaderComponent={
          botHeader || notices || readError || archivedToggle ? (
            <View>
              {botHeader}
              {notices}
              {readError ? (
                <View className="px-2 pt-2 pb-2">
                  <Notice message={readError} />
                </View>
              ) : null}
              {archivedToggle}
            </View>
          ) : undefined
        }
        renderItem={({ item: line, index: at }) => {
          if (line.kind === "none") return <NoHits>{line.text}</NoHits>;
          // A search's groups, as the design's search draws them: Bots, then Conversations.
          if (line.kind === "group")
            return (
              <View className={at === 0 ? undefined : "mt-2.5"}>
                <SectionHeading title={line.title} />
              </View>
            );
          if (line.kind === "bot")
            return (
              <FoundRow
                title={line.bot.name}
                detail="Open chat"
                bot={line.bot}
                onPress={() => {
                  setError("");
                  openConversationWith(line.bot.id).catch((failure: unknown) =>
                    failed(
                      failure,
                      `Couldn't open the chat with ${line.bot.name}.`,
                    ),
                  );
                }}
              />
            );
          if (line.kind === "main") {
            const bot = byId.get(line.conversation.botIds[0] ?? "");
            return (
              <FoundRow
                title={foundTitle(line.conversation, bot?.name)}
                detail={foundDetail(line.conversation, bot?.name)}
                bot={bot ?? { name: "" }}
                onPress={() => onOpen(line.conversation.id)}
              />
            );
          }
          if (line.kind === "heading") {
            const size = sectionSize(line.group);
            const rest = line.group === "rest";
            return (
              <View className={line.group === "pinned" ? undefined : "mt-2.5"}>
                <SectionHeading
                  title={TITLES[line.group]}
                  folded={size > 0 ? folded[line.group] : undefined}
                  onToggle={() =>
                    setFolded((was) => ({
                      ...was,
                      [line.group]: !was[line.group],
                    }))
                  }
                  {...(rest && personal
                    ? {
                        filter: shownFilter,
                        onFilter: (chosen: DriverFilter) => {
                          setFilter(chosen);
                          setPlacing(null);
                        },
                      }
                    : {})}
                />
              </View>
            );
          }
          if (
            line.group === "pinned" &&
            pinIds.length > 1 &&
            personal &&
            !found
          )
            return (
              <SortablePin
                index={line.index}
                drag={drag}
                onDrop={(from, to) => {
                  const id = pinIds[from];
                  if (id && from !== to) place(id, to);
                }}
              >
                {(grip) => drawRow(line.row, line.group, line.index, grip)}
              </SortablePin>
            );
          return drawRow(line.row, line.group, line.index);
        }}
        onEndReached={
          found
            ? searchMore.more
              ? () => void searchMore.loadMore()
              : undefined
            : subthreads.more
              ? () => void subthreads.loadMore()
              : undefined
        }
        onEndReachedThreshold={0.5}
        ListEmptyComponent={empty}
        ListFooterComponent={
          found ? (
            <LoadMore
              more={searchMore.more}
              loading={searchMore.loadingMore}
              onPress={() => void searchMore.loadMore()}
            />
          ) : subthreads.more ? (
            <LoadMore
              more={subthreads.more}
              loading={subthreads.loadingMore}
              onPress={() => void subthreads.loadMore()}
            />
          ) : undefined
        }
      />
      {undo ? (
        <UndoToast
          key={`${undo.id}:${undo.archived}`}
          message={undo.message}
          onClose={() => setUndo(null)}
          onUndo={() => {
            const row = [...rows, ...(found ?? [])].find(
              (r) => r.id === undo.id,
            );
            setUndo(null);
            if (row) setArchived(row, !undo.archived, false);
            else
              void updateConversation(ORGANIZATION_ID, undo.id, {
                archived: !undo.archived,
              })
                .then(() =>
                  readAgain(
                    [...KINDS.conversations, "list"],
                    [...KINDS.conversations, "search"],
                  ),
                )
                .catch((failure) =>
                  failed(failure, "Couldn't undo that. Try again."),
                );
          }}
        />
      ) : null}
    </View>
  );
}
