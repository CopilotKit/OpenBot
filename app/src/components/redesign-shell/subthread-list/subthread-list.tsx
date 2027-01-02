import {
  DELETE_BY_KIND,
  deleteKindOf,
} from "@openbot/shared/conversation-actions";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useNavigate, useParams, useRouterState } from "@tanstack/react-router";
import { type Range, useVirtualizer } from "@tanstack/react-virtual";
import { segmentsToPlainText } from "prompt-area/helpers";
import {
  Fragment,
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { BotOrb } from "@/components/agents/bot-orb";
import {
  isWorking,
  NONE_DELEGATING,
  workStatus,
} from "@/components/app-sidebar/conversations-panel";
import {
  BOT_SETTINGS_PANEL,
  openBotSettings,
} from "@/components/bot-settings/open-bot-settings";
import {
  conversationDraftKey,
  readSavedDraft,
  savedDraftKey,
} from "@/components/channels/composer/saved-draft";
import { DeleteConversationDialog } from "@/components/channels/delete-conversation-dialog";
import { MoveConversationDialog } from "@/components/channels/move-conversation-dialog";
import { RenameConversationDialog } from "@/components/channels/rename-conversation-dialog";
import { askForOptions } from "@/components/main-chat/conversation-options-request";
import { useStartSubthread } from "@/components/main-chat/use-start-subthread";
import { LeaveConversationDialog } from "@/components/shared-conversation/leave-conversation";
import { Button } from "@/components/ui/button";
import { Empty, EmptyMedia } from "@/components/ui/empty";
import { toast } from "@/components/ui/toast";
import { useFocusBand } from "@/hooks/use-focus-band";
import {
  SCROLL_ROOT,
  useOffsetIn,
  useScrollParent,
} from "@/hooks/use-scroll-parent";
import { type AgentProfile, agentListQueryOptions } from "@/lib/agents/queries";
import { conversationEndingsOf } from "@/lib/channels/delete";
import { opensAsGroup } from "@/lib/channels/kind";
import { maySubthreadMove } from "@/lib/channels/move";
import { setChannelPinnedMutationOptions } from "@/lib/channels/mutations";
import { ownsConversation } from "@/lib/channels/owner";
import {
  channelKeys,
  channelQueryOptions,
  SUBTHREAD_PAGE,
} from "@/lib/channels/queries";
import { isUnread, mentionCount } from "@/lib/channels/unread";
import { useNamedBots } from "@/lib/chief-of-staff/coordinator";
import {
  useChangesConversationBots,
  useMainChats,
} from "@/lib/deployment/queries";
import {
  dismissEntriesMutationOptions,
  restoreEntriesMutationOptions,
} from "@/lib/inbox/mutations";
import { INBOX_WORDS } from "@/lib/inbox/words";
import { keepsPlace } from "@/lib/list-place";
import {
  failureToastType,
  failureWords,
  loadFailure,
} from "@/lib/load-failure";
import { useOpenMainChat } from "@/lib/main-chat/mutations";
import { relativeTimeShort } from "@/lib/relative-time";
import { movePinMutationOptions } from "@/lib/sidebar-layout/mutations";
import { ATTENTION_WORDS } from "@/lib/sidebar-layout/review-waits";
import {
  type DriverFilter,
  listEmptyState,
  pinMoveRequest,
  pinPositionMessage,
  reorderShown,
  subthreadSections,
} from "@/lib/sidebar-layout/subthread-sections";
import { useConversationView } from "@/lib/settings/conversation-view";
import { useMessageListEmphasis } from "@/lib/settings/message-list";
import { delegatingConversationsQueryOptions } from "@/lib/tasks/queries";
import { queryClient } from "@/query-client";
import { BotChatLink } from "../bot-link";
import { FROM_HOME, type ShellScope, useShell } from "../shell-state";
import { useSidePanel } from "../side-panel/side-panel";
import { BotChoices, useBotsInRailOrder } from "./bot-choices";
import { ListIcon } from "./icons";
import { lastPressWasKey } from "./modality";
import {
  type PinDrop,
  pinDragActive,
  pinRows,
  settleRows,
  startPinDrag,
  stopRow,
} from "./pin-drag";
import {
  drawsBotLine,
  type Group,
  type RowActions,
  type RowAddress,
  type RowOption,
  type RowPreview,
  rowOptions,
  SubthreadRowView,
  type WrapRow,
} from "./row";
import { type ListRow, orderOf, rowFinish, withWaits } from "./rows";
import { DriverFilterMenu, Section } from "./section";
import { useArchive, useSharedUndo, useUndoToast } from "./undo-toast";
import { useReview } from "./use-review";
import { scopeKey, useDriverFilter, useSubthreads } from "./use-subthreads";

/** A row's height, and the space between rows, as the design draws them. */
const ROW = 36;
const ROW_GAP = 2;
const OVERSCAN = 8;

/**
 * Whether the Bot's main chat is the page open: the conversation on screen is the person's main chat
 * with that Bot (`main`, from openMainConversation). Where OpenBot keeps no main chats the Bot opens
 * on `/bot`, which counts too.
 */
function useMainChatOpen(botId: string): boolean {
  const onBotPage = useRouterState({
    select: (state) =>
      state.location.pathname === "/bot" &&
      (state.location.search as { agent?: unknown }).agent === botId,
  });
  const inChannel = useRouterState({
    select: (state) => state.location.pathname.startsWith("/channel/"),
  });
  const open = useOpenSubthread();
  const channel = useQuery({
    ...channelQueryOptions(open ?? ""),
    enabled: inChannel && open !== undefined,
  }).data;
  return (
    onBotPage ||
    (inChannel &&
      channel?.id === open &&
      channel?.main === true &&
      channel.agentIds.includes(botId))
  );
}

/**
 * The Bot whose new subthread's draft is the page open (`/new-subthread`) and belongs in this list:
 * a Bot's list shows its own Bot's draft; Home's shows the draft started from it, whichever Bot it
 * is for. Undefined when no draft of this list is open.
 */
function useDraftOpen(scope: ShellScope): string | undefined {
  return useRouterState({
    select: (state) => {
      if (state.location.pathname !== "/new-subthread") return undefined;
      const agent = (state.location.search as { agent?: unknown }).agent;
      if (typeof agent !== "string") return undefined;
      if (scope.kind === "bot")
        return agent === scope.botId ? agent : undefined;
      return state.location.state.list === "home" ? agent : undefined;
    },
  });
}

/**
 * THE DRAFT'S ROW, as the design lists a new subthread while it is open: "New Subthread", selected,
 * at the top of Subthreads. It is drawn from the page alone, not from the server, which has nothing
 * until the first send: leave the draft and the row is gone. Pressing it puts the caret in the draft.
 */
function DraftRow({
  seed,
  finish,
}: {
  seed: string | undefined;
  finish: string | null | undefined;
}) {
  return (
    <div
      className="railItem"
      data-chat-key="new-subthread"
      data-draft=""
      data-group="rest"
      {...rowFinish(seed, finish)}
    >
      <button
        aria-current="page"
        data-topic=""
        onClick={() =>
          document
            .querySelector<HTMLElement>(
              "[data-slot='composer'] [contenteditable]",
            )
            ?.focus()
        }
        title="New Subthread"
        type="button"
      >
        <span className="topic-title">New Subthread</span>
      </button>
    </div>
  );
}

/** Home's New Subthread: which Bot it is with, the person's Bots in their own order. */
function HomeBotChoices({
  onOpenChange,
  pick,
}: {
  onOpenChange: (open: boolean) => void;
  pick: (botId: string | undefined) => void;
}) {
  const bots = useBotsInRailOrder();
  return (
    <BotChoices
      bots={bots}
      onOpenChange={onOpenChange}
      open
      pick={pick}
      title="New Subthread"
    />
  );
}

/** The subthread on screen, if any. */
function useOpenSubthread(): string | undefined {
  return useParams({
    strict: false,
    select: (params) => (params as { channelId?: string }).channelId,
  });
}

/** Whether a conversation has words or files waiting unsent in its box on this device. */
function hasDraft(id: string): boolean {
  const key = savedDraftKey(conversationDraftKey(id));
  return key !== undefined && readSavedDraft(key) !== undefined;
}

/**
 * What holding a row on a phone shows (the design's phoneGestures.preview): the Bot that owns it,
 * where it stands ("Draft", "Working", else when it last moved), its title, and its latest words,
 * the person's unsent draft first, else the last message. Reads nothing from the server and marks
 * nothing read.
 */
function rowPreview(
  row: ListRow,
  facts: {
    bot: AgentProfile | undefined;
    working: boolean;
    /** What the working row is on ("Waiting on Research"), or null for plain Working. */
    workStatus: string | null;
    open: () => void;
    options: RowOption[];
  },
): RowPreview {
  const key = savedDraftKey(conversationDraftKey(row.id));
  const saved = key === undefined ? undefined : readSavedDraft(key);
  const draft = saved ? segmentsToPlainText(saved.segments).trim() : "";
  const channel = row.channel;
  const at = channel.lastMessageAt ?? channel.createdAt;
  // What it waits on the person for, in the design's words, with what is asked as its text.
  const waiting = row.wait && !row.dismissed ? row.wait : undefined;
  return {
    bot: {
      name: facts.bot?.name ?? "",
      // No record of the Bot: the neutral orb, never a colour worked out from an id.
      seed: facts.bot?.avatarSeed || null,
      finish: facts.bot?.finish ?? null,
    },
    status: draft
      ? "Draft"
      : waiting
        ? ATTENTION_WORDS[waiting.attention]
        : facts.working
          ? (facts.workStatus ?? "Working")
          : at
            ? relativeTimeShort(at)
            : undefined,
    title: row.title,
    text: draft || waiting?.lead.title || channel.lastMessage || "",
    // The person's own words: no Bot, no one else, and not a notice.
    byYou:
      !draft &&
      !waiting &&
      Boolean(channel.lastMessage) &&
      !channel.lastMessageAgentId &&
      !channel.lastMessagePersonId &&
      !channel.lastMessageIsNotice,
    open: facts.open,
    options: facts.options,
  };
}

/** A failed change said where every change's failure is said. */
function said(error: Error) {
  toast.add({
    type: failureToastType(error),
    description: failureWords(error),
  });
}

/**
 * THE SECOND COLUMN: the chosen Bot's subthreads, or every subthread at Home. A Bot's list starts
 * with its main chat and Bot details, then New Subthread, then Pinned, For review and Subthreads.
 */
export function SubthreadList({ wrapRow }: { wrapRow?: WrapRow } = {}) {
  const { scope } = useShell();
  return (
    <nav aria-label="Subthreads" className="subthread-list" id="chatListRail">
      <ScopedList key={scopeKey(scope)} scope={scope} wrapRow={wrapRow} />
    </nav>
  );
}

/**
 * One scope's list: the column's, or with `phone` the phone's full-screen Subthreads, which puts the
 * Bot's tools above the sections and closes the panel when it opens a page.
 */
export function ScopedList({
  scope,
  wrapRow,
  phone = false,
}: {
  scope: ShellScope;
  wrapRow?: WrapRow;
  phone?: boolean;
}) {
  const shell = useShell();
  const panel = useSidePanel();
  const navigate = useNavigate();
  const openMain = useOpenMainChat();
  const newSubthread = useStartSubthread();
  const mainChats = useMainChats();
  // Named by the one rule every screen names a Bot by: never the coordinator's own name.
  const bots = useNamedBots(useQuery(agentListQueryOptions()).data);
  const bot =
    scope.kind === "bot"
      ? bots?.find((one) => one.id === scope.botId)
      : undefined;
  const [filter, setFilter] = useDriverFilter(scope);
  const subthreads = useSubthreads(scope, filter);
  const { personalOrder } = subthreads;
  const shownFilter: DriverFilter = personalOrder ? filter : "all";
  const openId = useOpenSubthread();
  const draftBotId = useDraftOpen(scope);
  const draftOpen = draftBotId !== undefined;
  const draftBot = bots?.find((one) => one.id === draftBotId);
  const delegating =
    useQuery(delegatingConversationsQueryOptions()).data ?? NONE_DELEGATING;
  // How the person chose the list reads (Settings > General > Conversation list).
  const [conversationView] = useConversationView();
  const emphasis = useMessageListEmphasis();
  const list = useRef<HTMLDivElement>(null);
  /*
   * The frame's one Undo, which a subthread's own options share. A phone's full-screen list keeps
   * its own inside it: outside that dialog the toast could not be reached.
   */
  const ownUndo = useUndoToast(phone ? list : undefined);
  const sharedUndo = useSharedUndo();
  const keepsOwnUndo = phone || sharedUndo === null;
  const offer = keepsOwnUndo || !sharedUndo ? ownUndo.offer : sharedUndo;
  const toaster = keepsOwnUndo ? ownUndo.toaster : null;
  const newTopic = useRef<HTMLButtonElement>(null);
  /** Away from the list to a page: the phone's panel closes, a small screen's rails close. */
  const leave = () => {
    if (phone) panel.close({ focus: false });
    else if (shell.small) shell.setRailsOpen(false);
  };

  const move = useMutation(movePinMutationOptions(queryClient));
  const setPinned = useMutation(setChannelPinnedMutationOptions(queryClient));
  const archive = useArchive({
    offer,
    announce: shell.announce,
    failed: said,
  });
  // Move to… is offered where the server carries a conversation's history to another Bot.
  const movesBots = useChangesConversationBots();

  // What each row waits on the person for, and what they dismissed: For review, live.
  const review = useReview();
  /*
   * Each row's own state (approval, input) comes with the list's read. When Inbox's list is read again
   * (the server said what waits on the person changed: asked, answered, put off), the lists of
   * subthreads are read again with it, so a row's For review and Inbox's count never disagree for
   * long. Not on the first read: the list was read with it.
   */
  const reviewRead = useRef(review.readAt);
  useEffect(() => {
    if (review.readAt === reviewRead.current) return;
    const first = reviewRead.current === 0;
    reviewRead.current = review.readAt;
    if (!first)
      void queryClient.invalidateQueries({
        queryKey: channelKeys.subthreadLists(),
      });
  }, [review.readAt]);
  const rows = useMemo(
    () => withWaits(subthreads.rows, review.waits, review.dismissed),
    [subthreads.rows, review.waits, review.dismissed],
  );
  const dismissRow = useMutation(dismissEntriesMutationOptions(queryClient));
  const restoreRow = useMutation(restoreEntriesMutationOptions(queryClient));

  const sections = useMemo(
    () => subthreadSections(rows, shownFilter),
    [rows, shownFilter],
  );
  // While a pin's move is on its way, the pins are drawn in the order it asked for.
  const pinned = useMemo(() => {
    const shown = move.isPending ? move.variables?.shown : undefined;
    if (!shown) return sections.pinned;
    const place = new Map(shown.map((id, i) => [id, i]));
    return [...sections.pinned].sort(
      (a, b) =>
        (place.get(a.id) ?? shown.length) - (place.get(b.id) ?? shown.length),
    );
  }, [sections.pinned, move.isPending, move.variables]);
  const canMove = personalOrder && pinned.length >= 2;
  const everyRow = useMemo(
    () => [...pinned, ...sections.review, ...sections.rest],
    [pinned, sections.review, sections.rest],
  );

  // Where focus goes once the list has drawn a change made from the keyboard.
  // The row keeps focus while it is drawn (it may move to another section); once it has left the
  // list, `instead` takes it, else New Subthread. Never taken from somewhere else on the page.
  const refocus = useRef<{
    id: string;
    instead?: string;
    until: number;
  } | null>(null);
  // Unpin can put a question in the middle of a long review. Draw its new button to receive focus.
  const [focusTarget, setFocusTarget] = useState<string>();
  const focusAfter = useCallback((id: string, instead?: string) => {
    refocus.current = { id, instead, until: performance.now() + 1500 };
    setFocusTarget(id);
  }, []);
  // The pager can disappear with its last page. Leave the keyboard at the first new row.
  const beforePage = useRef<Set<string> | null>(null);
  const keepPageFocus = () => {
    if (lastPressWasKey())
      beforePage.current = new Set(everyRow.map((row) => row.id));
  };
  // The next press is the person's own move: focus is theirs again.
  useEffect(() => {
    const free = () => {
      if (refocus.current) {
        refocus.current = null;
        setFocusTarget(undefined);
      }
      beforePage.current = null;
    };
    window.addEventListener("keydown", free, true);
    window.addEventListener("pointerdown", free, true);
    return () => {
      window.removeEventListener("keydown", free, true);
      window.removeEventListener("pointerdown", free, true);
    };
  }, []);
  useLayoutEffect(() => {
    const previous = beforePage.current;
    if (previous) {
      const next = everyRow.find((row) => !previous.has(row.id));
      if (next) {
        beforePage.current = null;
        focusAfter(next.id);
      }
    }
    const wanted = refocus.current;
    const root = list.current;
    if (!wanted || !root) return;
    if (performance.now() > wanted.until) {
      refocus.current = null;
      setFocusTarget(undefined);
      return;
    }
    const place = () => {
      if (refocus.current !== wanted) return;
      const active = document.activeElement;
      if (
        active &&
        active !== document.body &&
        !root.contains(active) &&
        active !== newTopic.current
      )
        return;
      const button = (id: string | undefined) =>
        id
          ? root.querySelector<HTMLElement>(
              `[data-topic][data-ref="${CSS.escape(id)}"]`,
            )
          : null;
      const target =
        button(wanted.id) ??
        (wanted.instead === undefined
          ? null
          : (button(wanted.instead) ?? newTopic.current));
      if (!target || target === active) return;
      target.focus({ preventScroll: true });
      target.scrollIntoView?.({ block: "nearest" });
    };
    // A newly mounted virtual list measures itself in its own first layout.
    if (previous) {
      const frame = requestAnimationFrame(place);
      return () => cancelAnimationFrame(frame);
    }
    place();
  });

  /** The row that takes focus when `row` leaves: the next, else the one before. */
  const neighbour = (row: ListRow) => {
    const i = everyRow.findIndex((one) => one.id === row.id);
    return everyRow[i + 1]?.id ?? everyRow[i - 1]?.id ?? "";
  };

  const shift = (row: ListRow, delta: -1 | 1) => {
    const ids = pinned.map((one) => one.id);
    const from = ids.indexOf(row.id);
    const to = from + delta;
    const request = pinMoveRequest(ids, row.id, to);
    if (from < 0 || !request) return;
    move.mutate(
      { channelId: row.id, request, shown: reorderShown(ids, row.id, to) },
      { onError: said },
    );
    focusAfter(row.id);
    shell.announce(pinPositionMessage(row.title, to, ids.length));
  };

  const [renaming, setRenaming] = useState<ListRow | null>(null);
  const [deleting, setDeleting] = useState<ListRow | null>(null);
  const [moving, setMoving] = useState<ListRow | null>(null);
  const [leaving, setLeaving] = useState<ListRow | null>(null);
  // What a row's Delete deletes: a group or a subthread, which its question and what the list says name.
  const kindOf = (row: ListRow) =>
    deleteKindOf({
      botCount: row.channel.agentIds.length,
      shared: row.channel.shared,
    });
  // Said once the server has deleted it, as the design's list says it (its `remove`).
  const deleted = (row: ListRow) =>
    shell.announce(DELETE_BY_KIND[kindOf(row)].deleted);

  const address = (row: ListRow): RowAddress => ({
    to: opensAsGroup(row.channel) ? "/group/$channelId" : "/channel/$channelId",
    params: { channelId: row.id },
    /*
     * Opened from Home's list, a subthread keeps Home's list and Home chosen in the rail, as the
     * design's `enter` keeps the global list; a Bot's main chat is its Bot's, and opens there.
     */
    ...(scope.kind === "home" && !row.channel.main ? { state: FROM_HOME } : {}),
  });
  const open = (row: ListRow) => {
    void navigate(address(row));
    leave();
  };

  const actions: RowActions = {
    address,
    open,
    followed: leave,
    // "All subthread options" opens the subthread with its own menu open there, which holds the rest.
    options: (row) => {
      askForOptions(row.id);
      open(row);
    },
    canMoveTo: (row) =>
      maySubthreadMove({
        offered: movesBots,
        botCount: row.channel.agentIds.length,
        startedByYou: ownsConversation(row.channel),
        task: row.channel.task,
        main: row.channel.main,
        shared: row.channel.shared,
        driver: row.driver ?? row.channel.driver,
        busy: row.channel.busy,
      }),
    moveTo: setMoving,
    togglePin: (row) => {
      if (lastPressWasKey()) focusAfter(row.id);
      setPinned.mutate(
        { channelId: row.id, pinned: !row.pinned },
        { onError: said },
      );
    },
    rename: setRenaming,
    archive: (row) => {
      if (lastPressWasKey()) focusAfter(row.id, neighbour(row));
      archive(row, !row.archived, true);
    },
    remove: setDeleting,
    leave: setLeaving,
    shift,
    // Dismiss from review: for the person alone, answering nothing; Undo for 6.5 seconds. The row
    // drops to Subthreads, and comes back by itself when its Bot asks anything new.
    ...(review.dismissOffered
      ? {
          dismiss: (row: ListRow) => {
            const entries = row.wait?.entries ?? [];
            if (entries.length === 0) return;
            if (lastPressWasKey())
              focusAfter(row.pinned ? row.id : neighbour(row) || row.id);
            dismissRow.mutate(entries, { onError: said });
            offer("Dismissed from review", () =>
              restoreRow.mutate(entries, { onError: said }),
            );
          },
          restore: (row: ListRow) => {
            const entries = row.dismissedEntries ?? [];
            if (entries.length === 0) return;
            if (lastPressWasKey()) focusAfter(row.id);
            restoreRow.mutate(entries, { onError: said });
            shell.announce(`${row.title} restored to review.`);
          },
        }
      : {}),
  };

  // A new choice of filter: back to the top, and say how many it shows once that is known.
  const [announcing, setAnnouncing] = useState<{ count: number | null } | null>(
    null,
  );
  const choose = (next: DriverFilter, keyboard: boolean) => {
    const known = subthreads.counts()[next];
    setFilter(next);
    if (list.current) list.current.scrollTop = 0;
    setAnnouncing({ count: known });
    if (keyboard)
      requestAnimationFrame(() =>
        list.current
          ?.querySelector<HTMLElement>(".chatFilter")
          ?.focus({ preventScroll: true }),
      );
  };
  const shown = everyRow.length;
  useEffect(() => {
    if (!announcing || subthreads.pending) return;
    const n = announcing.count ?? shown;
    shell.announce(`${n} ${n === 1 ? "subthread" : "subthreads"} shown`);
    setAnnouncing(null);
  }, [announcing, subthreads.pending, shown, shell]);

  const scopeId = scopeKey(scope);
  const home = scope.kind === "home";
  const botOf = (row: ListRow) => bots?.find((one) => one.id === row.botId);
  const botName = (row: ListRow) =>
    home ? (botOf(row)?.name ?? row.channel.name) : undefined;
  const seedOf = (row: ListRow) => botOf(row)?.avatarSeed;
  const finishOf = (row: ListRow) => botOf(row)?.finish;

  // A second line under each title: on a phone's All Bots, and at Home under Detailed
  // (`drawsBotLine`). The list measures each row once drawn.
  const botLine = drawsBotLine({ home, phone, view: conversationView });
  const estimate = phone ? (home ? 56 : 44) : botLine ? 56 : ROW;
  const rowFor = (row: ListRow, group: Group, index: number) => {
    const view = (
      <SubthreadRowView
        actions={actions}
        archive={personalOrder}
        botName={botName(row)}
        botLine={botLine}
        emphasis={emphasis}
        canMove={group === "pinned" && canMove}
        current={row.id === openId}
        draft={hasDraft(row.id)}
        group={group}
        index={index}
        pins={pinned.length}
        row={row}
        seed={seedOf(row)}
        finish={finishOf(row)}
        mentions={mentionCount(row.channel, openId)}
        unread={isUnread(row.channel, openId)}
        working={isWorking(row.channel, delegating)}
        status={workStatus(row.channel, delegating)}
      />
    );
    return (
      <Fragment key={row.id}>
        {wrapRow
          ? wrapRow(view, {
              id: row.id,
              title: row.title,
              pinned: row.pinned,
              togglePin: () => actions.togglePin(row),
              preview: () =>
                rowPreview(row, {
                  bot: botOf(row),
                  working: isWorking(row.channel, delegating),
                  workStatus: workStatus(row.channel, delegating),
                  open: () => actions.open(row),
                  options: rowOptions({
                    row,
                    group,
                    index,
                    pins: pinned.length,
                    canMove: group === "pinned" && canMove,
                    archive: personalOrder,
                    actions,
                  }),
                }),
            })
          : view}
      </Fragment>
    );
  };

  // The filter in the section heading is the one place to choose whose subthreads to see.
  const emptyState =
    subthreads.pending || subthreads.error || subthreads.hasMore
      ? ({ kind: "none" } as const)
      : listEmptyState({
          shown,
          filter: shownFilter,
          counts: subthreads.countsKnown ? subthreads.counts() : null,
        });
  const noneAtAll = emptyState.kind === "empty";
  const nothing =
    emptyState.kind === "none" ? null : (
      <Empty
        className="subthreadEmpty gap-2 px-3 py-4"
        data-empty-list={noneAtAll ? "" : undefined}
        data-filter-empty={noneAtAll ? undefined : shownFilter}
        data-scoped={scope.kind === "bot" ? "" : undefined}
      >
        <EmptyMedia className="mb-0">
          <ListIcon.chat aria-hidden="true" className="size-6" />
        </EmptyMedia>
        <p>{emptyState.words}</p>
        {noneAtAll && phone && scope.kind === "home" ? (
          <Button
            data-empty-new-subthread=""
            onClick={() => startSubthread()}
            size="sm"
            variant="outline"
          >
            New Subthread
          </Button>
        ) : null}
      </Empty>
    );

  const bucket = phone ? "phoneBucket" : "railBucket";
  const botTools =
    scope.kind === "bot"
      ? {
          botId: scope.botId,
          name: bot?.name ?? "",
          seed: bot?.avatarSeed ?? null,
          finish: bot?.finish,
          // The design's sliders: Bot settings opens in the side panel, beside what is open. On a
          // phone the list is in that panel, so Bot settings comes in over it and Back returns.
          openDetails: () => {
            openBotSettings(panel, {
              botId: scope.botId,
              chatId: openId ?? null,
            });
            if (!phone && shell.small) shell.setRailsOpen(false);
          },
          openMain: () => {
            void openMain.open(scope.botId);
            leave();
          },
        }
      : null;
  /*
   * A subthread of the Bot's main chat, where OpenBot keeps them; New chat otherwise
   * (`useStartSubthread`). In Home's list of every Bot it asks which Bot first, as the design's Home
   * does ("On Home, require the choice of a recipient"), and the draft stays in Home's list.
   */
  const [choosingBot, setChoosingBot] = useState(false);
  const startSubthread = () => {
    if (scope.kind === "home" && mainChats) {
      setChoosingBot(true);
      return;
    }
    void newSubthread.start(scope.kind === "bot" ? scope.botId : null);
    leave();
  };
  const startWith = (botId: string | undefined) => {
    setChoosingBot(false);
    if (!botId) return;
    void newSubthread.start(botId, { fromHome: true });
    leave();
  };

  const body = (
    <>
      {subthreads.error ? (
        <p className="noHits" role="alert">
          {loadFailure(subthreads.error, "Couldn't load your subthreads.")}
        </p>
      ) : null}
      {pinned.length > 0 ? (
        <PinnedSection
          bucket={bucket}
          canMove={canMove}
          move={(drop, ids) => {
            const request = pinMoveRequest(ids, drop.key, drop.to);
            if (!request) return false;
            move.mutate(
              {
                channelId: drop.key,
                request,
                shown: reorderShown(ids, drop.key, drop.to),
              },
              { onError: said },
            );
            return true;
          }}
          rows={pinned}
          scope={scopeId}
          scroller={list}
        >
          {(rows) => rows.map((row, i) => rowFor(row, "pinned", i))}
        </PinnedSection>
      ) : null}
      {sections.review.length > 0 ? (
        <Section
          count={sections.review.length}
          id={`${bucket}-${scopeId}-review`}
          scope={scopeId}
          section="review"
          title={INBOX_WORDS.review}
        >
          <VirtualRows
            rows={sections.review}
            current={openId}
            focusTarget={focusTarget}
            estimate={estimate}
            more={subthreads.hasMore}
            windowAfter={SUBTHREAD_PAGE}
          >
            {(row, i) => rowFor(row, "review", i)}
          </VirtualRows>
        </Section>
      ) : null}
      <Section
        count={sections.rest.length}
        filter={
          // With nothing in the list there is nothing to filter: the design draws no funnel.
          personalOrder && !noneAtAll ? (
            <DriverFilterMenu
              choose={choose}
              counts={subthreads.countsKnown ? subthreads.counts : noCounts}
              phone={phone}
              value={filter}
            />
          ) : null
        }
        id={`${bucket}-${scopeId}-recent`}
        scope={scopeId}
        section="recent"
        title="Subthreads"
      >
        {draftOpen ? (
          <DraftRow finish={draftBot?.finish} seed={draftBot?.avatarSeed} />
        ) : null}
        {sections.rest.length > 0 ? (
          <VirtualRows
            rows={sections.rest}
            current={openId}
            focusTarget={focusTarget}
            estimate={estimate}
            more={subthreads.hasMore}
          >
            {(row, i) => rowFor(row, "rest", i)}
          </VirtualRows>
        ) : draftOpen ? null : (
          nothing
        )}
        {subthreads.hasMore && !subthreads.pending && !subthreads.error ? (
          <OlderSubthreads
            key={shownFilter}
            keepFocus={keepPageFocus}
            loading={subthreads.loadingMore}
            more={subthreads.more}
          />
        ) : null}
      </Section>
    </>
  );

  return (
    <>
      {phone ? (
        <div
          className="phone-topics"
          id="phoneTopics"
          ref={list}
          {...SCROLL_ROOT}
          {...keepsPlace("subthreads")}
        >
          {botTools ? (
            <PhoneBotTools
              {...botTools}
              newTopic={newTopic}
              startSubthread={startSubthread}
            />
          ) : null}
          {body}
        </div>
      ) : (
        <>
          {botTools ? <BotHeader {...botTools} /> : null}
          <div id="railBody">
            <button
              id="newTopic"
              onClick={startSubthread}
              ref={newTopic}
              type="button"
            >
              <ListIcon.add aria-hidden="true" />
              <span>New Subthread</span>
            </button>
            <div id="threadStack">
              <div id="topicList" ref={list} {...SCROLL_ROOT}>
                {body}
              </div>
            </div>
          </div>
        </>
      )}
      {toaster}
      {choosingBot ? (
        <HomeBotChoices onOpenChange={setChoosingBot} pick={startWith} />
      ) : null}
      {renaming ? (
        <RenameConversationDialog
          channelId={renaming.id}
          onOpenChange={(next) => {
            if (!next) setRenaming(null);
          }}
          open
          subthread
          title={renaming.channel.summary ?? ""}
        />
      ) : null}
      {moving?.botId ? (
        <MoveConversationDialog
          botId={moving.botId}
          busy={moving.channel.busy === true}
          channelId={moving.id}
          onOpenChange={(next) => {
            if (next) return;
            const moved = moving;
            setMoving(null);
            if (lastPressWasKey()) focusAfter(moved.id, neighbour(moved));
          }}
          open
        />
      ) : null}
      {/* One Delete for every conversation: in a shared one it takes only this person out. */}
      {deleting && conversationEndingsOf(deleting.channel).delete ? (
        <DeleteConversationDialog
          channelId={deleting.id}
          onDeleted={() => deleted(deleting)}
          leave={
            deleting.id === openId
              ? () =>
                  scope.kind === "bot"
                    ? openMain.open(scope.botId)
                    : navigate({ to: "/" })
              : undefined
          }
          onOpenChange={(next) => {
            if (next) return;
            const gone = deleting;
            setDeleting(null);
            if (lastPressWasKey()) focusAfter(gone.id, neighbour(gone));
          }}
          kind={kindOf(deleting)}
          open
          title={deleting.title}
        />
      ) : null}
      {leaving ? (
        <LeaveConversationDialog
          channelId={leaving.id}
          leave={
            leaving.id === openId
              ? () =>
                  scope.kind === "bot"
                    ? openMain.open(scope.botId)
                    : navigate({ to: "/" })
              : undefined
          }
          onLeft={() => shell.announce(`You left ${leaving.title}.`)}
          onOpenChange={(next) => {
            if (next) return;
            const gone = leaving;
            setLeaving(null);
            if (lastPressWasKey()) focusAfter(gone.id, neighbour(gone));
          }}
          open
          title={leaving.title}
        />
      ) : null}
    </>
  );
}

const noCounts = (): Record<DriverFilter, number | null> => ({
  you: null,
  bot: null,
  all: null,
});

/**
 * THE NAME OF A BOT'S "CHAT WITH" TARGET, at the top of its list on a computer and a phone. On a
 * narrow column the design hides the words "Chat with" and shows the Bot's name alone (list.css,
 * `@container chatTarget`). A part hidden that way drops out of the link's name too, so a screen
 * reader and voice control heard only the Bot's name. The target carries its whole name itself,
 * as the design's does (`aria-label` and `title`, "Chat with {Bot}"), at every width.
 */
const chatWith = (name: string) => `Chat with ${name}`;

/** The Bot's main chat and its settings ("{Bot} settings"), at the top of its list. */
function BotHeader({
  botId,
  name,
  seed,
  finish,
  openMain,
  openDetails,
}: {
  botId: string;
  name: string;
  seed: string | null;
  /** The Bot's saved finish, which wins over its seed's. */
  finish: string | null | undefined;
  openMain: () => void;
  openDetails: () => void;
}) {
  const current = useMainChatOpen(botId);
  const shown = useSidePanel().current;
  // Expanded while this Bot's settings are in the panel, as the design marks its sliders.
  const settingsOpen =
    shown?.name === BOT_SETTINGS_PANEL && shown.bot === botId;
  return (
    <div className="returnRow" id="returnRow" {...rowFinish(seed, finish)}>
      <BotChatLink
        aria-current={current ? "page" : undefined}
        aria-label={chatWith(name)}
        botId={botId}
        className="botChat"
        id="botConversation"
        onOpen={openMain}
        title={chatWith(name)}
      >
        <span aria-hidden="true" className="orbSlot" id="currentOrb">
          <BotOrb finish={finish} name={name} seed={seed} size={24} />
        </span>
        <span className="botChatTitle">
          <span className="chatWith">Chat with </span>
          <bdi id="conversationName">{name}</bdi>
        </span>
        <ListIcon.chat aria-hidden="true" />
      </BotChatLink>
      <button
        aria-expanded={settingsOpen}
        aria-label={`${name} settings`}
        className="botConfig"
        id="railDetails"
        onClick={openDetails}
        title={`${name} settings`}
        type="button"
      >
        <ListIcon.details aria-hidden="true" />
      </button>
    </div>
  );
}

/**
 * A Bot's tools above its subthreads on a phone: its main chat and its settings, then New Subthread,
 * each a finger's 44px.
 */
function PhoneBotTools({
  botId,
  name,
  seed,
  finish,
  openMain,
  openDetails,
  startSubthread,
  newTopic,
}: {
  botId: string;
  name: string;
  seed: string | null;
  /** The Bot's saved finish, which wins over its seed's. */
  finish: string | null | undefined;
  openMain: () => void;
  openDetails: () => void;
  startSubthread: () => void;
  newTopic: RefObject<HTMLButtonElement | null>;
}) {
  const current = useMainChatOpen(botId);
  return (
    <div className="chatSpot" data-nav-bot={botId} {...rowFinish(seed, finish)}>
      <div className="botHeader">
        <BotChatLink
          aria-current={current ? "page" : undefined}
          aria-label={chatWith(name)}
          botId={botId}
          className="botChat"
          data-bot-chat=""
          onOpen={openMain}
          title={chatWith(name)}
        >
          <span aria-hidden="true" className="orbSlot">
            <BotOrb finish={finish} name={name} seed={seed} size={24} />
          </span>
          <span className="botChatTitle">
            <span className="chatWith">Chat with </span>
            <bdi>{name}</bdi>
          </span>
        </BotChatLink>
        <button
          aria-label={`${name} settings`}
          className="botConfig"
          data-bot-settings=""
          onClick={openDetails}
          title={`${name} settings`}
          type="button"
        >
          <ListIcon.details aria-hidden="true" />
        </button>
      </div>
      <button
        className="phoneNewThread"
        data-new-subthread=""
        onClick={startSubthread}
        ref={newTopic}
        type="button"
      >
        <ListIcon.add aria-hidden="true" />
        <span>New Subthread</span>
      </button>
    </div>
  );
}

/**
 * Pinned, in the person's own order. The organization allows 50 pins per person, so the drag can
 * measure every row (api/openapi/conversations.yaml). With two or more pins a row can be dragged or
 * moved with Alt+Up/Down. While a row is held the section keeps the rows it had, so nothing moves
 * under the pointer; once let go, the list draws the new order and the rows settle into it.
 */
function PinnedSection({
  rows,
  canMove,
  bucket,
  scope,
  scroller,
  move,
  children,
}: {
  rows: ListRow[];
  canMove: boolean;
  /** What the section's id starts with: each list's ids are its own. */
  bucket: string;
  scope: string;
  scroller: RefObject<HTMLDivElement | null>;
  /** Asks for the drop's move; false when it changes nothing. */
  move: (drop: PinDrop, ids: string[]) => boolean;
  children: (rows: ListRow[]) => ReactNode;
}) {
  const root = useRef<HTMLDivElement | null>(null);
  const held = useRef<ListRow[] | null>(null);
  const [holding, setHolding] = useState(false);
  const landing = useRef<(PinDrop & { order: string; timer: number }) | null>(
    null,
  );
  const drawn = holding && held.current ? held.current : rows;
  const order = orderOf(drawn);

  const land = useCallback(() => {
    const drop = landing.current;
    const element = root.current;
    landing.current = null;
    if (!drop) return;
    window.clearTimeout(drop.timer);
    if (element) settleRows(element, drop.prior, drop.key, drop.velocity);
  }, []);

  // The new order is drawn: the rows settle into it from where they were let go.
  useLayoutEffect(() => {
    if (landing.current && landing.current.order !== order) land();
  }, [order, land]);

  useEffect(
    () => () => {
      if (landing.current) window.clearTimeout(landing.current.timer);
    },
    [],
  );

  const down = (event: ReactPointerEvent<HTMLDivElement>) => {
    const element = root.current;
    if (!canMove || !element || pinDragActive()) return;
    startPinDrag(event.nativeEvent, element, scroller.current, {
      lifted: () => {
        held.current = rows;
        setHolding(true);
      },
      ended: () => {
        held.current = null;
        setHolding(false);
      },
      drop: (drop) => {
        const ids = rows.map((row) => row.id);
        if (!move(drop, ids)) {
          for (const el of pinRows(element)) stopRow(el);
          settleRows(element, drop.prior, drop.key, drop.velocity);
          return;
        }
        // If the new order never comes (refused), the rows still go back to rest.
        landing.current = {
          ...drop,
          order: orderOf(rows),
          timer: window.setTimeout(land, 1200),
        };
      },
    });
  };

  return (
    <Section
      count={drawn.length}
      id={`${bucket}-${scope}-pinned`}
      onRowsPointerDown={down}
      rowsRef={(element) => {
        root.current = element;
      }}
      scope={scope}
      section="pinned"
      title="Pinned"
    >
      {children(drawn)}
    </Section>
  );
}

/**
 * A page can end entirely in Pinned or For review, without any ordinary subthreads. Observe one end for
 * the list. Keep observing across reads: if a filter hides a whole page the end stays in view,
 * so the observer doesn't fire again and the button leaves the next read to the person.
 */
function OlderSubthreads({
  keepFocus,
  loading,
  more,
}: {
  keepFocus: () => void;
  loading: boolean;
  more: () => void;
}) {
  const end = useRef<HTMLButtonElement>(null);
  const read = useEffectEvent(() => {
    if (!loading) more();
  });
  useEffect(() => {
    if (!end.current || typeof IntersectionObserver === "undefined") return;
    // Include the page's own viewport. A hidden rail or one that has not yet taken on its scrolling
    // height must not read ahead. Older engines without scrollMargin load at the end itself.
    const margin = `0px 0px ${ROW * OVERSCAN}px`;
    const options = { rootMargin: margin, scrollMargin: margin };
    const watch = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) read();
    }, options);
    watch.observe(end.current);
    return () => watch.disconnect();
  }, []);
  return (
    <Button
      aria-busy={loading}
      className="my-1 h-11 w-full text-13 text-muted-foreground"
      disabled={loading}
      focusableWhenDisabled
      onFocus={keepFocus}
      onClick={() => {
        keepFocus();
        more();
      }}
      ref={end}
      variant="ghost"
    >
      {loading ? "Loading subthreads…" : "Load older subthreads"}
    </Button>
  );
}

/** For review and Subthreads share the list's scroll. A short review keeps its ordinary flow. */
function VirtualRows({
  rows,
  current,
  focusTarget,
  estimate,
  more,
  windowAfter = 0,
  children,
}: {
  rows: ListRow[];
  current: string | undefined;
  focusTarget: string | undefined;
  estimate: number;
  more: boolean;
  windowAfter?: number;
  children: (row: ListRow, index: number) => ReactNode;
}) {
  const box = useRef<HTMLOListElement>(null);
  const windowed = rows.length > windowAfter;
  /*
   * What the list scrolls in (the column's list, the phone's full-screen list), found from these
   * rows themselves: from the list's own ref it was not there yet when the list opened with its rows
   * already read, and the phone drew none (use-scroll-parent.ts).
   */
  const scroller = useScrollParent(box);
  // Where these rows start in the list's scroll, under the sections above them.
  const scrollMargin = useOffsetIn(box, windowed ? scroller : null);
  const {
    focused,
    rangeExtractor: aroundFocus,
    focusProps,
  } = useFocusBand(OVERSCAN, rows);
  const retained = useMemo(() => {
    const indexes = new Set<number>();
    for (const id of [current, focusTarget]) {
      if (!id) continue;
      const index = rows.findIndex((row) => row.id === id);
      if (index >= 0) indexes.add(index);
    }
    return indexes;
  }, [rows, current, focusTarget]);
  // Tab and Shift+Tab can enter from either end after scrolling away. Keep aria-current in the page.
  const rangeExtractor = useCallback(
    (range: Range) => {
      const indexes = new Set(aroundFocus(range));
      indexes.add(0);
      indexes.add(range.count - 1);
      for (const index of retained) indexes.add(index);
      return [...indexes].sort((a, b) => a - b);
    },
    [aroundFocus, retained],
  );
  const getItemKey = useCallback(
    (index: number) => rows[index]?.id ?? index,
    [rows],
  );

  const virtualizer = useVirtualizer({
    enabled: windowed,
    count: rows.length,
    getScrollElement: () => scroller,
    initialOffset: () => scroller?.scrollTop ?? 0,
    estimateSize: () => estimate,
    getItemKey,
    overscan: OVERSCAN,
    gap: ROW_GAP,
    scrollMargin,
    rangeExtractor,
    useAnimationFrameWithResizeObserver: true,
  });
  const drawn = windowed ? virtualizer.getVirtualItems() : [];
  const line = (index: number, top?: number) => {
    const row = rows[index];
    if (!row) return null;
    return (
      <li
        aria-posinset={index + 1}
        aria-setsize={more ? -1 : rows.length}
        className={top === undefined ? undefined : "virtual-line"}
        data-index={index}
        key={row.id}
        ref={top === undefined ? undefined : virtualizer.measureElement}
        style={
          top === undefined ? undefined : { transform: `translateY(${top}px)` }
        }
      >
        {children(row, index)}
      </li>
    );
  };
  // The first measure after a short review grows can have no visible range yet. Keep the same
  // focused button even if the new page of approvals sorts before the question it belongs to.
  const content = !windowed
    ? rows.map((_, index) => line(index))
    : drawn.length
      ? drawn.map((item) => line(item.index, item.start - scrollMargin))
      : [
          ...Array.from(retained, (index) => line(index)),
          focused !== null && !retained.has(focused) ? line(focused) : null,
        ];
  return (
    <ol
      aria-busy={windowed && !drawn.length ? true : undefined}
      className={drawn.length ? "virtual-rows" : "space-y-0.5"}
      ref={box}
      style={drawn.length ? { height: virtualizer.getTotalSize() } : undefined}
      {...focusProps}
    >
      {content}
    </ol>
  );
}
