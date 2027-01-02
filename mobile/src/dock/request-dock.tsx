import { pressSaid } from "../unsent";
/**
 * The decision dock, above the message box in a Bot's conversation on the phone, in the new design: what the Bot waits
 * on the person for, one request at a time (focus), all of them (list), folded to one line (folded), or a reply being
 * written to one (reply). The phone's copy of the web app's dock (app/src/components/channels/requests/request-dock.tsx),
 * with the order and the views from ../shared-copy/dock-order.ts, the web app's own rules (shared/dock-order.ts).
 *
 * Shown only where the new design is on and the server serves requests (`useRedesign().requests`); otherwise nothing
 * is drawn here and the conversation's own question and approval cards answer, as before. In a Bot's main chat it
 * lists the requests of all the Bot's work, its handed-on work included; elsewhere only that conversation's.
 *
 * The phone's keyboard folds it, unless a reply is open; it opens again 140 ms after the keyboard goes down. A short
 * window (landscape, 500 points or less) starts it folded. A change in how many wait is said to a screen reader once.
 */

import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import * as Clipboard from "expo-clipboard";
import { router } from "expo-router";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import {
  AccessibilityInfo,
  Pressable,
  ScrollView,
  useWindowDimensions,
  View,
} from "react-native";
import { KeyboardEvents } from "react-native-keyboard-controller";
import { useUniwind } from "uniwind";
import { ApiError, ORGANIZATION_ID } from "../api";
import {
  getConversation,
  stopConversationRun,
} from "../api/generated/conversations/conversations";
import type { BotRequest, ConversationResponse } from "../api/generated/model";
import { stopTask } from "../api/generated/tasks/tasks";
import { finishOf, finishPaint } from "../bot-finish";
import { BotMarkdown } from "../components/bot-markdown";
import { cn } from "../components/cn";
import { Icon } from "../components/icon";
import { Text } from "../components/text";
import type { FinishPaint } from "../finishes";
import {
  IconArrowBackUp,
  IconArrowLeft,
  IconArrowRight,
  IconArrowsExchange,
  IconChevronDown,
  IconChevronLeft,
  IconChevronRight,
  IconChevronUp,
  IconClock,
  IconCornerDownLeft,
  IconInfoCircle,
  IconMenu2,
  IconPlayerStop,
  IconStack2,
  IconX,
} from "../icons";
import { takeOver as takeOverSubthread } from "../main-chat/api";
import { offersTakeOver } from "../main-chat/driver";
import { SEND_SPOT, useSwapPress } from "../swap-press";
import { KINDS, openReadFailed, queries } from "../queries";
import { readAgain } from "../query-client";
import { heldAnnouncement } from "../shared-copy/affirmation-words";
import {
  type DockAction,
  type DockItem,
  dockPaging,
  dockReducer,
  EMPTY_DOCK,
} from "../shared-copy/dock-order";
import { INBOX_WORDS } from "../shared-copy/inbox-words";
import { useLoad } from "../use-load";
import { useRedesign } from "../use-redesign";
import { useRedesignColors } from "../use-redesign-colors";
import { replyDraftKey } from "./dock-memory";
import { type DockReply, dockMemory, showDockReply } from "./dock-reply";
import { dockRoom } from "./dock-room";
import {
  askedUnder,
  countNews,
  countWords,
  loadFailedWords,
  rowTitle,
  subjectLine,
} from "./dock-words";
import { onHeldHere } from "./held-for";
import {
  AccentIcon,
  ChoiceButton,
  RequestCard,
  requestMark,
} from "./request-card";
import { answer, bringBack, later } from "./request-writes";

/** `botDrivenOf`'s answer while a conversation the dock orders by is still being read. */
const READING = "\u0000reading";

/**
 * The conversations their Bot drives, one id a line, from the reads of the conversations requests were raised in;
 * `READING` while one is still on its way. A string, so the dock redraws only when the answer changes. The rule is the
 * one Take over is offered by (`offersTakeOver`).
 */
function botDrivenOf(
  reads: readonly {
    data?: ConversationResponse;
    isPending: boolean;
    fetchStatus: string;
  }[],
): string {
  if (reads.some((read) => read.isPending && read.fetchStatus !== "idle"))
    return READING;
  return reads
    .flatMap((read) => {
      const conversation = read.data?.conversation;
      return conversation && offersTakeOver(conversation.id, conversation, [])
        ? [conversation.id]
        : [];
    })
    .join("\n");
}

/** How long after the phone's keyboard goes down the dock opens again, so it doesn't jump mid-gesture. */
export const KEYBOARD_SETTLE_MS = 140;

/** A window this short or shorter starts the dock folded (a phone on its side). */
export const SHORT_HEIGHT = 500;

/** A window this short or shorter keeps the dock open but tighter (the design's `max-height: 590px`). */
const LOW_HEIGHT = 590;

/** Under this the container is too narrow for the Later icon beside its word, when more than one waits. */
const NARROW_WIDTH = 369;

const HIT = "min-h-11 min-w-11 items-center justify-center";

export type RequestDockProps = {
  /** The Bot whose conversation this is: its requests are the ones shown. */
  botId: string;
  conversationId: string;
  /**
   * The Bot's main chat: every request of its work is listed and answered here, its handed-on work's included, and
   * that work can be taken over from here.
   */
  isMain: boolean;
  /** Open the conversation a request is answered in. By default, the conversation screen on the app's stack. */
  onOpenConversation?: (request: BotRequest) => void;
};

/**
 * The dock for one conversation, for the slot above its message box. Draws nothing where the new design is off or the
 * server doesn't serve requests, and nothing while nothing waits.
 */
export function RequestDock(props: RequestDockProps) {
  const redesign = useRedesign();
  const on = redesign.on && redesign.requests;
  // Off, the message box has no reply to show either.
  useEffect(() => {
    if (!on) showDockReply(props.conversationId, null);
  }, [on, props.conversationId]);
  if (!on) return null;
  return <RequestDockShown {...props} />;
}

/** What happened to a reply whose request went or changed before it was sent. */
type Orphan = {
  request: BotRequest;
  draftKey: string;
  why: "closed" | "changed";
  /** OpenBot's own sentence for the refusal, said in place of the dock's (as the web app's dock). */
  said?: string;
};

const openConversation = (request: BotRequest) => {
  if (!request.conversationId) return;
  router.push({
    pathname: "/conversation",
    params: {
      channelId: request.conversationId,
      agentId: request.askingBotId || request.botId,
    },
  });
};

/** The dock itself, whatever the design: the gallery draws it on an OpenBot without requests too. */
export function RequestDockShown({
  botId,
  conversationId,
  isMain,
  onOpenConversation = openConversation,
}: RequestDockProps) {
  const client = useQueryClient();
  const { theme } = useUniwind();
  const colors = useRedesignColors();
  const window = useWindowDimensions();
  const short = window.height <= SHORT_HEIGHT;
  const low = window.height <= LOW_HEIGHT;
  const open = useQuery(
    queries.openRequests(botId, isMain ? null : conversationId),
  );
  const bots = useLoad(queries.bots()).data;
  const requests = useMemo(() => open.data?.requests ?? [], [open.data]);
  const byId = useMemo(
    () => new Map(requests.map((request) => [request.id, request])),
    [requests],
  );
  const [state, dispatch] = useReducer(dockReducer, EMPTY_DOCK);
  const [orphan, setOrphan] = useState<Orphan | null>(null);
  const [opened, setOpened] = useState(0);
  const [stopping, setStopping] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const replyRef = useRef<{ id: string; version: number } | null>(null);
  const sentRef = useRef<string | null>(null);
  /** A field inside the dock has the keyboard: typing there never folds it. */
  const typingInDock = useRef(false);
  const orphanSource = useRef<BotRequest | null>(null);
  if (state.replyId)
    orphanSource.current = byId.get(state.replyId) ?? orphanSource.current;

  // In a Bot's main chat, who drives each conversation a request was raised in, read by its id, so work its Bot drives
  // leads the dock, with Take over on the first card as the design has it. What arrived is ordered once they are read,
  // since an order once shown never jumps.
  const raisedIns = useMemo(
    () => [
      ...new Set(
        requests.flatMap((request) =>
          request.conversationId ? [request.conversationId] : [],
        ),
      ),
    ],
    [requests],
  );
  const botDriven = useQueries({
    queries: raisedIns.map((id) => ({
      ...queries.conversation(id),
      enabled: isMain,
    })),
    combine: botDrivenOf,
  });
  const reading = botDriven === READING;
  const items = useMemo<DockItem[]>(() => {
    const driven = new Set(botDriven.split("\n"));
    return requests.map((request) => ({
      id: request.id,
      version: String(request.version),
      at: Date.parse(request.raisedAt),
      later: request.later !== null,
      here: request.conversationId === conversationId,
      botDriven:
        request.conversationId !== null && driven.has(request.conversationId),
    }));
  }, [requests, botDriven, conversationId]);

  // The requests the server says wait now, every time it says so; before paint, so nothing jumps.
  const shortNow = useRef(short);
  shortNow.current = short;
  useLayoutEffect(() => {
    if (reading) return;
    const reply = replyRef.current;
    if (reply) {
      const now = byId.get(reply.id);
      if (!now || now.version !== reply.version) {
        // Answered elsewhere, or changed under the person: the words stay theirs, to copy or let go.
        const was = now ?? orphanSource.current;
        if (sentRef.current !== reply.id && was)
          setOrphan({
            request: was,
            draftKey: replyDraftKey(botId, reply.id, reply.version),
            why: now ? "changed" : "closed",
          });
        replyRef.current = null;
        dispatch({ type: "closeReply" });
      }
    }
    const memory = dockMemory.rememberedSelection(conversationId);
    dispatch({
      type: "sync",
      items,
      remembered: memory?.id ?? null,
      rememberedSeen: memory?.seen ?? null,
      short: shortNow.current,
    });
  }, [reading, items, byId, botId, conversationId]);

  // A window grown tall enough opens a dock it folded for being short; one made short folds it.
  const firstShort = useRef(true);
  useEffect(() => {
    if (firstShort.current) {
      firstShort.current = false;
      return;
    }
    dispatch({ type: "short", short, dockFocused: typingInDock.current });
  }, [short]);

  // Said once to a screen reader whenever the count changes.
  const shownCount = useRef(0);
  useEffect(() => {
    const count = state.order.length;
    const selected = state.selectedId ? byId.get(state.selectedId) : undefined;
    const news = countNews(
      shownCount.current,
      count,
      selected ? subjectLine(selected) : undefined,
    );
    shownCount.current = count;
    if (news) AccessibilityInfo.announceForAccessibility(news);
  }, [state.order.length, state.selectedId, byId]);

  /*
   * Each conversation remembers the request it showed, and the newest it had counted then, through this one path:
   * whatever changes what is shown (paging, an answer, Later) or what is counted.
   */
  useEffect(() => {
    if (!state.selectedId) return;
    const counted = new Set(state.order);
    let seen: number | null = null;
    for (const item of items)
      if (counted.has(item.id) && (seen === null || item.at > seen))
        seen = item.at;
    dockMemory.rememberSelection(conversationId, state.selectedId, seen);
  }, [conversationId, state.selectedId, state.order, items]);

  /*
   * A MESSAGE HELD FOR A REQUEST HERE (./held-for.ts): that request comes forward, selected and open, and a screen
   * reader hears that it still waits, on every held message. The keyboard stays in the message box, whose words stay.
   */
  const byIdNow = useRef(byId);
  byIdNow.current = byId;
  useEffect(
    () =>
      onHeldHere(conversationId, (held) => {
        const request = byIdNow.current.get(held.requestId);
        if (request) dispatch({ type: "select", id: request.id });
        AccessibilityInfo.announceForAccessibility(
          heldAnnouncement(
            request ? subjectLine(request) : "",
            request?.kind ?? held.kind,
          ),
        );
      }),
    [conversationId],
  );

  // The keyboard folds the dock, never a reply; it opens again a moment after the keyboard goes down.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const shown = KeyboardEvents.addListener("keyboardWillShow", () => {
      clearTimeout(timer);
      if (typingInDock.current) return;
      dispatch({ type: "keyboard", open: true });
    });
    const hidden = KeyboardEvents.addListener("keyboardDidHide", () => {
      clearTimeout(timer);
      timer = setTimeout(
        () => dispatch({ type: "keyboard", open: false }),
        KEYBOARD_SETTLE_MS,
      );
    });
    return () => {
      shown.remove();
      hidden.remove();
      clearTimeout(timer);
    };
  }, []);

  const scheme = theme === "dark" ? "dark" : "light";
  const paintOf = useCallback(
    (request: BotRequest | null | undefined): FinishPaint => {
      const asker = request?.askingBotId || request?.botId || botId;
      const bot = bots?.find((one) => one.id === asker);
      // A Bot the list doesn't have is painted as no Bot (finishOf), never from its id.
      const finish = finishOf(bot ?? { id: asker });
      return finishPaint(finish?.finish, scheme);
    },
    [bots, botId, scheme],
  );
  const nameOf = (request: BotRequest) =>
    bots?.find((one) => one.id === (request.askingBotId || request.botId))
      ?.name ?? "Your Bot";
  const sourceOf = (request: BotRequest) =>
    request.job?.title ?? nameOf(request);
  const draftBegun = (request: BotRequest) =>
    dockMemory.replyText(replyDraftKey(botId, request.id, request.version))
      .length > 0;

  const selected = state.selectedId ? byId.get(state.selectedId) : undefined;
  const replying = state.replyId ? byId.get(state.replyId) : undefined;
  /*
   * Who drives the conversation the shown request was raised in, read by its id (the read its own screen and its driver
   * bar share through the cache): Take over is offered only beside a request raised in a subthread its Bot drives
   * (offersTakeOver, the web app's rule). Never a page of a main chat's subthreads, which left it out for work older
   * than the page or handed out since the page was read.
   */
  const raisedIn = selected?.conversationId ?? null;
  const raisedInRead = useQuery({
    ...queries.conversation(raisedIn ?? ""),
    enabled: raisedIn !== null,
  }).data?.conversation;
  /*
   * TAKE OVER AND STOP, ONE TAP EACH (../swap-press.ts, the send spot the driver bar's Take over shares), as the web
   * app's dock holds them. A second
   * tap of Take over went to the server too, named the run read before the first, and was refused as changed hands.
   * Take over is busy from its tap until the server answers; an approval stays asked after it, and its Stop slides into
   * Take over's spot, so it settles for the rest of that double tap.
   */
  const takeOverShown = Boolean(
    selected &&
      raisedInRead &&
      offersTakeOver(selected.conversationId, raisedInRead, []),
  );
  const stopShown = Boolean(
    selected?.job &&
      (selected.job.canStop ||
        selected.job.state === "stopping" ||
        stopping === selected.id),
  );
  const takeOverTap = useSwapPress(takeOverShown ? "take-over" : undefined, {
    place: SEND_SPOT,
  });
  const stopTap = useSwapPress(
    stopShown ? (takeOverShown ? "stop-after-take-over" : "stop") : undefined,
    { place: SEND_SPOT, pending: takeOverTap.busy },
  );

  const openReply = (request: BotRequest) => {
    setOrphan(null);
    replyRef.current = { id: request.id, version: request.version };
    setOpened((count) => count + 1);
    dispatch({ type: "reply", id: request.id });
  };
  const closeReply = useCallback(() => {
    replyRef.current = null;
    dispatch({ type: "closeReply" });
  }, []);

  // The reply the message box writes, while one is open: a question's answer, by its id, in the person's words.
  const replyingRef = useRef(replying);
  replyingRef.current = replying;
  const reply = useMemo<DockReply | null>(() => {
    if (orphan)
      return {
        requestId: orphan.request.id,
        draftKey: orphan.draftKey,
        label: `Reply to ${subjectLine(orphan.request)}`,
        placeholder: "This request is closed",
        sendable: false,
        send: async () => undefined,
        close: () => setOrphan(null),
        opened,
      };
    if (!replying) return null;
    const draftKey = replyDraftKey(botId, replying.id, replying.version);
    return {
      requestId: replying.id,
      draftKey,
      label: `Reply to ${subjectLine(replying)}`,
      placeholder: "Write your answer",
      sendable: true,
      opened,
      close: closeReply,
      send: async (text: string) => {
        const request = replyingRef.current;
        if (!request || !text.trim()) return;
        sentRef.current = request.id;
        try {
          const outcome = await answer(client, request, {
            response: text.trim(),
          });
          if (outcome.kind === "done") {
            dockMemory.forgetReply(draftKey);
            replyRef.current = null;
            dispatch({ type: "closeReply" });
            return;
          }
          if (outcome.kind === "conflict")
            setOrphan({
              request: outcome.request ?? request,
              draftKey,
              why: outcome.code === "REQUEST_CHANGED" ? "changed" : "closed",
              ...(outcome.said ? { said: outcome.said } : {}),
            });
          else if (outcome.kind === "lost")
            setProblem(
              "Your answer may not have arrived. Check before you answer again.",
            );
          else setProblem(outcome.message);
          throw new Error(
            outcome.kind === "failed" ? outcome.message : "Not sent.",
          );
        } finally {
          sentRef.current = null;
        }
      },
    };
  }, [orphan, replying, botId, client, opened, closeReply]);

  useEffect(() => {
    showDockReply(conversationId, reply);
  }, [conversationId, reply]);
  useEffect(() => () => showDockReply(conversationId, null), [conversationId]);

  /*
   * The list couldn't be read (R49): what was read before stays (the query keeps it), the dock says some may be
   * missing and offers Retry. A failed read is never an all-clear, so with nothing known the dock stands to say so. A
   * read that stopped after its first page (`complete: false`) is said the same way: what it read is shown, with what
   * was known, and Retry reads every page again.
   */
  const loadFailed = openReadFailed(open);
  const loadLine = loadFailed ? (
    <View
      accessibilityRole="alert"
      className="flex-row flex-wrap items-center gap-x-2.5 px-1 pt-1"
    >
      <Text tone="danger" className="text-[13px] leading-[18px]">
        {loadFailedWords(state.order.length > 0)}
      </Text>
      <ChoiceButton
        label={open.isFetching ? "Retrying…" : "Retry"}
        paint={paintOf(null)}
        disabled={open.isFetching}
        onPress={() => void open.refetch()}
      />
    </View>
  ) : null;

  if (state.order.length === 0 && !orphan) {
    if (!loadLine) return null;
    return (
      <View
        accessibilityLabel="Pending requests"
        style={
          colors
            ? {
                backgroundColor: colors["dock-fill"],
                borderColor: colors["dock-edge"],
              }
            : undefined
        }
        className={cn(
          "mx-3 rounded-t-[21px] border border-b-0 px-4 pt-2.5 pb-2",
          !colors && "border-border bg-surface",
        )}
      >
        {loadLine}
      </View>
    );
  }

  const laterIds = new Set(state.later);
  const paging = dockPaging(state);
  const onlyLater = state.order.every((id) => laterIds.has(id));
  const activeCount = state.order.filter((id) => !laterIds.has(id)).length;
  const label =
    state.view === "list" && !onlyLater
      ? countWords(activeCount)
      : countWords(paging?.total ?? state.order.length);
  const subjects = state.order.map((id) => byId.get(id)?.subject);
  const narrow = window.width - 24 <= NARROW_WIDTH;
  const several = state.order.length > 1;
  const go = (action: DockAction) => {
    setProblem(null);
    dispatch(action);
  };

  const fold = (name: string) => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Minimize ${name}`}
      accessibilityState={{ expanded: true }}
      onPress={() => go({ type: "fold" })}
      className={cn(HIT, "rounded-[3px] active:bg-fill")}
    >
      <Icon icon={IconChevronDown} size={18} color="accent-muted" />
    </Pressable>
  );

  /**
   * Take the subthread the request was raised in over from its Bot, as its locked message box's Take over does (the
   * same write, ../main-chat/api.ts), naming the run the server has now. From the main chat it then opens the
   * subthread; inside it, the box unlocks where the person already is.
   */
  const takeOver = async (request: BotRequest) => {
    const subthreadId = request.conversationId;
    if (!subthreadId) return;
    setProblem(null);
    try {
      const { conversation: sub } = await getConversation(
        ORGANIZATION_ID,
        subthreadId,
      );
      await takeOverSubthread(subthreadId, sub.run ?? 0);
      readAgain([...KINDS.conversations, "subthreads", conversationId]);
      if (subthreadId !== conversationId) onOpenConversation(request);
    } catch (error) {
      setProblem(
        error instanceof ApiError && error.code === "DRIVER_CHANGED"
          ? "Someone else changed who drives this work. Look again."
          : pressSaid(error, "Couldn't take it over. Try again."),
      );
    }
  };
  const stop = async (request: BotRequest) => {
    const job = request.job;
    if (!job) return;
    setStopping(request.id);
    setProblem(null);
    try {
      if (job.taskId) await stopTask(ORGANIZATION_ID, job.taskId);
      else if (job.runId && request.conversationId)
        await stopConversationRun(
          ORGANIZATION_ID,
          request.conversationId,
          job.runId,
        );
      void client.invalidateQueries({ queryKey: ["requests", "open"] });
    } catch (error) {
      setStopping(null);
      setProblem(pressSaid(error, "Couldn't stop it."));
    }
  };
  const putOff = async (request: BotRequest, back: boolean) => {
    go(
      back
        ? { type: "bringBack", id: request.id }
        : { type: "later", id: request.id },
    );
    const outcome = await (back ? bringBack : later)(client, request);
    if (outcome.kind === "failed") setProblem(outcome.message);
    else if (outcome.kind === "lost")
      setProblem(
        back
          ? "Couldn't bring it back. Try again."
          : "Couldn't save it for later. Try again.",
      );
    if (outcome.kind !== "done")
      void client.invalidateQueries({ queryKey: ["requests", "open"] });
  };

  // The one line a folded dock is.
  const folded = (request: BotRequest) => {
    const inLater = laterIds.has(request.id);
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${label}${inLater ? " for later" : ""}, ${subjectLine(request)}`}
        accessibilityHint="Opens the requests"
        accessibilityState={{ expanded: false }}
        onPress={() => go({ type: "unfold" })}
        className="h-12 flex-row items-center gap-2 px-4 active:opacity-70"
      >
        {inLater ? (
          <Icon icon={IconClock} size={16} color="accent-muted" />
        ) : several ? (
          <Icon icon={IconStack2} size={16} color="accent-muted" />
        ) : (
          <AccentIcon
            icon={requestMark(request)}
            color={paintOf(request).accent}
            size={16}
          />
        )}
        <Text className="font-semibold text-[13.5px]">
          {label}
          {inLater ? " for later" : ""}
        </Text>
        <Text tone="muted" numberOfLines={1} className="flex-1 text-[12px]">
          {subjectLine(request)}
        </Text>
        <Icon icon={IconChevronUp} size={16} color="accent-muted" />
      </Pressable>
    );
  };

  const row = (id: string) => {
    const request = byId.get(id);
    if (!request) return null;
    return (
      <Pressable
        key={id}
        accessibilityRole="button"
        accessibilityLabel={`${rowTitle(request, subjects)}${draftBegun(request) ? ", draft" : ""}`}
        onPress={() => go({ type: "select", id })}
        className="min-h-11 flex-row items-center gap-2 rounded-[3px] px-2 py-1 active:bg-fill"
      >
        <AccentIcon
          icon={requestMark(request)}
          color={paintOf(request).accent}
        />
        <Text numberOfLines={1} className="flex-1 text-[13px] leading-[17.5px]">
          {rowTitle(request, subjects)}
        </Text>
        {draftBegun(request) ? (
          <Text tone="muted" className="text-[12px]">
            Draft
          </Text>
        ) : null}
        <Icon icon={IconArrowRight} size={13} color="accent-muted" />
      </Pressable>
    );
  };

  const replyTarget = orphan?.request ?? replying;
  const heldHere = state.heldHere ? byId.get(state.heldHere) : undefined;
  const writing = Boolean(orphan || state.view === "reply");
  const contentsHeight = dockRoom(window.height, low);

  let contents: ReactNode = null;
  let cardShown = false;
  if (writing && replyTarget) {
    const paint = paintOf(replyTarget);
    contents = (
      <View className="gap-2">
        <View className="flex-row items-center gap-2">
          <View
            className="h-10 flex-1 flex-row items-center gap-[7px] rounded-full pl-[11px]"
            style={{ backgroundColor: paint.message }}
          >
            {orphan ? (
              <Icon icon={IconInfoCircle} size={15} color="accent-muted" />
            ) : (
              <AccentIcon icon={IconArrowBackUp} color={paint.accent} />
            )}
            <Text numberOfLines={1} tone="muted" className="flex-1 text-[13px]">
              {orphan
                ? orphan.why === "changed"
                  ? "Changed · "
                  : "Closed · "
                : "Replying to "}
              <Text className="font-semibold text-[13px]">
                {subjectLine(replyTarget)}
              </Text>
            </Text>
            {orphan ? null : (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Close and keep draft"
                onPress={closeReply}
                className="size-10 items-center justify-center rounded-full active:bg-fill"
              >
                <Icon icon={IconX} size={14} color="accent-muted" />
              </Pressable>
            )}
          </View>
          {!orphan && heldHere ? (
            // What the chat asked while this reply was being written: never hidden, one press away; the draft stays.
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`New ${heldHere.kind === "question" ? "question" : "request"}: ${subjectLine(heldHere)}. Show it`}
              onPress={closeReply}
              className={cn(HIT, "px-1.5 active:opacity-70")}
            >
              <Text
                className="font-medium text-[12.5px]"
                style={{ color: paint.accent }}
              >
                New {heldHere.kind === "question" ? "question" : "request"}
              </Text>
            </Pressable>
          ) : null}
          {!orphan && several ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${state.order.length - 1} more, show all requests`}
              onPress={() => {
                closeReply();
                go({ type: "show", view: "list" });
              }}
              className={cn(HIT, "flex-row gap-1 px-1.5 active:opacity-70")}
            >
              <Icon icon={IconMenu2} size={14} color="accent-muted" />
              <Text tone="muted" className="font-medium text-[12.5px]">
                {state.order.length - 1} more
              </Text>
            </Pressable>
          ) : null}
        </View>
        {orphan ? (
          <>
            <Text className="mt-2 mb-px text-[14px] leading-5">
              {orphan.said ??
                (orphan.why === "changed"
                  ? "The Bot changed this request. Your answer wasn't sent."
                  : "This request was answered or closed. Your answer wasn't sent.")}
            </Text>
            <View className="flex-row gap-[7px]">
              <ChoiceButton
                label="Copy reply"
                paint={paint}
                onPress={() => {
                  void Clipboard.setStringAsync(
                    dockMemory.replyText(orphan.draftKey),
                  ).then(() =>
                    AccessibilityInfo.announceForAccessibility("Reply copied."),
                  );
                }}
              />
              <ChoiceButton
                label="Discard"
                paint={paint}
                onPress={() => {
                  dockMemory.forgetReply(orphan.draftKey);
                  setOrphan(null);
                }}
              />
            </View>
          </>
        ) : askedUnder(replyTarget) ? (
          // What the question says past its first line (a list of its choices, say) and why it asks, drawn
          // as the chat draws a reply, as the web app's reply band draws it.
          <View className="mt-2 mb-px">
            <BotMarkdown size="card" text={askedUnder(replyTarget)} />
          </View>
        ) : null}
      </View>
    );
  } else if (state.view === "list") {
    contents = (
      <View accessibilityLabel="All requests" className="gap-0.5">
        {state.order.filter((id) => !laterIds.has(id)).map(row)}
        {state.later.length > 0 && activeCount > 0 ? (
          <Text
            {...(colors
              ? { style: { color: colors.soft } }
              : { tone: "muted" })}
            className="px-2 pt-2 pb-1 font-medium text-[12px]"
          >
            Later
          </Text>
        ) : null}
        {state.later.map(row)}
      </View>
    );
  } else if (state.view === "focus" && selected) {
    cardShown = true;
    contents = (
      <RequestCard
        key={`${selected.id}@${selected.version}`}
        request={selected}
        source={sourceOf(selected)}
        paint={paintOf(selected)}
        replyBegun={draftBegun(selected)}
        room={contentsHeight}
        windowHeight={window.height}
        onReply={() => openReply(selected)}
        onOpenConversation={onOpenConversation}
        onTyping={(typing) => {
          typingInDock.current = typing;
        }}
      />
    );
  }

  let top: ReactNode = null;
  if (state.view === "list") {
    top = (
      <>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${label}${onlyLater ? " for later" : ""}, back to the current request`}
          onPress={() => go({ type: "show", view: "focus" })}
          className="min-h-11 flex-1 flex-row items-center gap-2 active:opacity-70"
        >
          <Icon icon={IconArrowLeft} size={16} color="accent-muted" />
          <Text tone="muted" className="font-medium text-[13px]">
            {label}
          </Text>
        </Pressable>
        {fold(label)}
      </>
    );
  } else if (state.view === "focus" && selected) {
    const inLater = laterIds.has(selected.id);
    const isStopping =
      selected.job?.state === "stopping" || stopping === selected.id;
    const canTakeOver = takeOverShown;
    const fraction = paging
      ? paging.total > 1
        ? `${paging.position} / ${paging.total}`
        : `${paging.others}${paging.inLater ? " active" : " later"}`
      : "";
    top = (
      <>
        <View className="flex-1 flex-row items-center gap-2">
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={inLater ? "Bring back now" : "Save for later"}
            onPress={() => void putOff(selected, inLater)}
            className="min-h-11 flex-row items-center gap-1.5 px-1 active:opacity-70"
          >
            {narrow && state.order.length !== 1 ? null : (
              <Icon
                icon={inLater ? IconCornerDownLeft : IconClock}
                size={16}
                color="accent-muted"
              />
            )}
            <Text tone="muted" className="font-medium text-[13px]">
              {inLater ? "Bring back" : INBOX_WORDS.later}
            </Text>
          </Pressable>
          {canTakeOver ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Take over"
              accessibilityState={{
                disabled: takeOverTap.inert,
                busy: takeOverTap.busy,
              }}
              onPress={() => takeOverTap.press(() => takeOver(selected))}
              className={cn(HIT, "flex-row gap-1.5 px-1 active:opacity-70")}
            >
              <Icon icon={IconArrowsExchange} size={16} color="accent-muted" />
              {several ? null : (
                <Text tone="muted" className="font-medium text-[13px]">
                  Take over
                </Text>
              )}
            </Pressable>
          ) : null}
          {selected.job && (selected.job.canStop || isStopping) ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={isStopping ? "Stopping" : "Stop"}
              accessibilityState={{
                disabled: isStopping || stopTap.inert,
                busy: isStopping,
              }}
              disabled={isStopping}
              onPress={() => stopTap.press(() => stop(selected))}
              className={cn(HIT, "flex-row gap-1.5 px-1 active:opacity-70")}
            >
              <Icon icon={IconPlayerStop} size={16} color="accent-muted" />
              {several && !isStopping ? null : (
                <Text tone="muted" className="font-medium text-[13px]">
                  {isStopping ? "Stopping…" : "Stop"}
                </Text>
              )}
            </Pressable>
          ) : null}
        </View>
        {several && paging ? (
          <View className="flex-row items-center">
            {paging.total > 1 ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Previous request"
                onPress={() => go({ type: "page", step: -1 })}
                className={cn(HIT, "rounded-[3px] active:bg-fill")}
              >
                <Icon icon={IconChevronLeft} size={16} color="accent-muted" />
              </Pressable>
            ) : null}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${fraction}, show all requests`}
              onPress={() => go({ type: "show", view: "list" })}
              className={cn(HIT, "flex-row gap-1 px-1 active:opacity-70")}
            >
              <Icon icon={IconMenu2} size={14} color="accent-muted" />
              <Text
                tone="muted"
                className="font-medium text-[12.5px]"
                style={{ fontVariant: ["tabular-nums"] }}
              >
                {fraction}
              </Text>
            </Pressable>
            {paging.total > 1 ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Next request"
                onPress={() => go({ type: "page", step: 1 })}
                className={cn(HIT, "rounded-[3px] active:bg-fill")}
              >
                <Icon icon={IconChevronRight} size={16} color="accent-muted" />
              </Pressable>
            ) : null}
            <View className="mx-1 h-[13px] w-px bg-border" />
          </View>
        ) : null}
        {fold(label)}
      </>
    );
  }

  const foldedNow = !writing && state.view === "folded";
  return (
    <View
      accessibilityLabel="Pending requests"
      // The dock's own fill and edge in the new design; the scheme's card and border only where it's drawn without it.
      style={
        colors
          ? {
              backgroundColor: colors["dock-fill"],
              borderColor: colors["dock-edge"],
            }
          : undefined
      }
      className={cn(
        "mx-3 rounded-t-[21px] border border-b-0",
        !colors && "border-border bg-surface",
        foldedNow
          ? "py-0.5"
          : writing
            ? "px-4 pt-[9px] pb-[11px]"
            : low
              ? "px-4 pt-[7px] pb-px"
              : "px-4 pt-2.5 pb-1",
      )}
    >
      {foldedNow && selected ? (
        folded(selected)
      ) : (
        <>
          {cardShown ? (
            // A card scrolls what it says inside this room and keeps its controls whole below it; it sizes
            // itself by the room (dock-room.ts), which grows where its controls need more.
            <View className="-mx-2.5 px-2.5">{contents}</View>
          ) : (
            <ScrollView
              style={{ maxHeight: contentsHeight }}
              className="-mx-2.5"
              contentContainerClassName="px-2.5"
              keyboardShouldPersistTaps="handled"
            >
              {contents}
            </ScrollView>
          )}
          {loadLine}
          {problem ? (
            <Text
              accessibilityRole="alert"
              tone="danger"
              className="px-1 pt-1 text-[13px] leading-[18px]"
            >
              {problem}
            </Text>
          ) : null}
          {writing ? null : (
            <View className="h-11 flex-row items-center gap-2">{top}</View>
          )}
        </>
      )}
    </View>
  );
}
