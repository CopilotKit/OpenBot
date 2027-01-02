import { heldAnnouncement } from "@openbot/shared/affirmation-words";
import {
  type DockItem,
  dockPaging,
  dockReducer,
  EMPTY_DOCK,
} from "@openbot/shared/dock-order";
import {
  useInfiniteQuery,
  useMutation,
  useQueries,
  useQuery,
} from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { segmentsToPlainText } from "prompt-area/helpers";
import {
  type FocusEvent,
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import {
  forgetSavedDraft,
  readSavedDraft,
  savedDraftKey,
} from "@/components/channels/composer/saved-draft";
import {
  IconArrowLeft,
  IconArrowRight,
  IconChevronDown,
  IconChevronLeft,
  IconChevronRight,
  IconClock,
  IconCornerDownLeft,
  IconCornerDownRight,
  IconInfoCircle,
  IconMenu2,
  IconPlayerStop,
  IconStack2,
  IconX,
  WorkIcon,
} from "@/components/icons";
import { GalleryMarkdown } from "@/components/gallery/markdown";
import { useSkipTarget } from "@/components/redesign-shell/skip-links";
import { wantsFile } from "@/components/requests/file-request";
import {
  type AgentChannel,
  channelQueryOptions,
  heldRow,
  rankingConversationQueryOptions,
  waitingOnQueryOptions,
} from "@/lib/channels/queries";
import { showInChat } from "@/lib/channels/show-in-chat";
import { answerLine, serverSentence } from "@/lib/channels/unsent";
import {
  deploymentCapabilitiesQueryOptions,
  useRedesign,
} from "@/lib/deployment/queries";
import { finishAttributes } from "@/lib/finish";
import { failureSaid } from "@/lib/load-failure";
import { offersTakeOver } from "@/lib/main-chat/driver";
import { organizationSignal } from "@/lib/organizations/current";
import { leadOf, plainMarkdown } from "@/lib/plain-markdown";
import {
  answeredHere,
  noteAnsweredHere,
  requestNames,
  useAnsweredHereNotes,
} from "@/lib/requests/answered-here";
import { askerWords, handedOn, useRosterNames } from "@/lib/requests/asker";
import {
  newestCounted,
  rememberedSelection,
  rememberSelection,
  replyDraftKey,
} from "@/lib/requests/dock-memory";
import {
  isCardLive,
  liveCardKey,
  useLiveCard,
  useLiveCardsVersion,
} from "@/lib/requests/live-cards";
import {
  answerRequestMutationOptions,
  bringBackRequestMutationOptions,
  conflictOf,
  deferRequestMutationOptions,
} from "@/lib/requests/mutations";
import {
  type BotRequest,
  openRequestsQueryOptions,
  requestQueryOptions,
  useRequestsServed,
} from "@/lib/requests/queries";
import { receiptWords } from "@/lib/requests/receipt";
import { withdrawnSaid } from "@/lib/requests/which-job";
import { SEND_SPOT, useSwapPress } from "@/lib/swap-press";
import { queryClient } from "@/query-client";
import { RequestCard, RequestMark } from "./request-card";
import { RequestReceipt } from "./request-receipt";

/** The most receipts the dock holds at once: the newest, so a stop that closes many can't fill it. */
const RECEIPTS_SHOWN = 3;

/** Keep a failed earlier reply available to copy, apart from whatever is being written now. */
type EarlierReply = {
  list: string;
  visit: AbortSignal;
  subject: string;
  text: string;
  reason: string;
};

/** How long after the phone's keyboard goes down the dock opens again, so it doesn't jump mid-gesture. */
export const KEYBOARD_SETTLE_MS = 140;

/**
 * What a Bot says about a request past its heading, in its own words (never an error's), as
 * markdown: what its question says after its first paragraph (`leadOf`), then its reason.
 */
const questionAsked = (request: BotRequest) =>
  [leadOf(request.subject).rest, request.message?.trim()]
    .filter(Boolean)
    .join("\n\n");

/**
 * A request's subject in one line: the plain words of what the Bot wrote (`plainMarkdown`), for
 * every place that names it in a line (a fold's peek, the reply band, a screen reader's news).
 * A question comes as the subject whole, list and bold and all.
 */
const subjectLine = (request: { subject: string }) =>
  plainMarkdown(request.subject);
/**
 * What the phone shell marks on <html>: `data-typing` while the phone's keyboard is up.
 * `data-keyboard-open` is the keyboard's mark the app set before the phone shell
 * (lib/visible-screen.ts), read as typing too.
 */
const PAGE_MARKS = ["data-typing", "data-keyboard-open"];
const typingNow = () =>
  document.documentElement.hasAttribute("data-typing") ||
  document.documentElement.hasAttribute("data-keyboard-open");
/*
 * A window too short for the dock open: under 500px tall, the design's own query for the dock (its
 * `shortView`). Not the phone shell's `data-short`, which marks a far shorter window (under 360px)
 * for the rest of the page: read from that, a phone on its side (390px tall) never folded the dock.
 */
const SHORT_WINDOW = "(max-height: 500px)";
const shortNow = () =>
  typeof window.matchMedia === "function" &&
  window.matchMedia(SHORT_WINDOW).matches;

const countWords = (n: number) => (n === 1 ? "1 request" : `${n} requests`);

/** The words a reply begun to a request holds, as the composer kept them. */
function replyText(draftKey: string): string {
  const key = savedDraftKey(draftKey);
  const draft = key ? readSavedDraft(key) : undefined;
  return draft ? segmentsToPlainText(draft.segments).trim() : "";
}

export type RequestDockOptions = {
  conversationId: string;
  /**
   * The Bot whose conversation this is: its requests are the ones shown. Null in a conversation with
   * several Bots (a group, a shared conversation): every Bot's request in it, each in its asker's
   * colour, and only the person's own (the server lists a shared conversation's to its asker alone).
   */
  botId: string | null;
  /** Who asks, said above a request with no work of its own. */
  botName: string;
  /** With several Bots, each one's name, so a request says which of them asks. */
  nameOf?: (botId: string) => string | undefined;
  /** A Bot's avatar seed, which picks its finish until it has one of its own; else its id. */
  seedOf?: (botId: string) => string | undefined;
  /** The finish somebody chose for a Bot, which wins over its seed's; null or absent: none chosen. */
  savedFinishOf: (botId: string) => string | null | undefined;
  /** Whether the conversation can take answers: a deleted Bot's can't. */
  active: boolean;
  /**
   * List every request the Bot waits on, its handed-on work included, not only this conversation's:
   * a Bot's main chat, where its subthreads' requests are answered too.
   */
  allWork?: boolean;
  /**
   * List only what this conversation's own Bot asks, never a request a Bot it handed work to raised
   * through it (`handedOn`): a subthread, as the design has it ("keep this out of Subthreads"). Those
   * are answered in the main chat's dock and the Inbox, where they are listed with every other request
   * of the Bot's work; the subthread's own Bot's questions stay in its dock.
   */
  ownAsksOnly?: boolean;
  /**
   * A reply written to an approval, or to work that isn't a question: a message to the work's
   * conversation, never an answer. The request stays waiting.
   */
  onReplyMessage: (request: BotRequest, text: string) => Promise<void>;
  /** Stop the work a request belongs to. The dock says Stopping until the server confirms. */
  onStop?: (request: BotRequest) => void;
  /**
   * Take the work over from the Bot (the main chat's `useTakeOver` for the request's conversation).
   * What it returns settles when the server has answered: until then Take over is busy, and a press
   * of it is ignored (`SEND_SPOT`).
   */
  onTakeOver?: (request: BotRequest) => unknown;
  /**
   * Whether Take over is offered beside this request, given the conversation it was raised in as the
   * server says it now (its own read, kept live by the socket; undefined until it is read): only work a
   * Bot drives in a subthread (`offersTakeOver`).
   */
  canTakeOver?: (
    request: BotRequest,
    raisedIn: AgentChannel | undefined,
  ) => boolean;
  /** Go to a request answered in the conversation itself (`answeredIn: conversation`). */
  onShowInConversation?: (request: BotRequest) => void;
};

/** What the composer does while a reply to one request is open: its own draft, and its own Send. */
export type RequestReply = {
  /** Where the composer keeps the reply: never the conversation's own draft. */
  draftKey: string;
  placeholder: string;
  label: string;
  /** The reply band, which the composer names as its description. */
  describedBy: string;
  /** False once the request was answered elsewhere or changed: the words can be copied, not sent. */
  sendable: boolean;
  /** The request shows its own answer errors. It cannot be retried as a chat message. */
  answersHere?: boolean;
  send: (text: string) => Promise<void>;
};

export type RequestDock = {
  /**
   * Whether the dock is in charge here: the new design, on a server that serves requests. Then every
   * request is answered through it, and nothing typed in the message box answers one.
   */
  on: boolean;
  /** The dock, for the slot above the message box; null when nothing waits. */
  dock: ReactNode;
  /** The reply being written, while one is. */
  reply: RequestReply | null;
  /** What waits on the person in this conversation, as the server lists it (newest raised first). */
  requests: readonly BotRequest[];
  /**
   * Bring one request forward, as the driver bar's Review does: selected and open, its title takes the
   * focus, and it lights in the Bot's tone for a moment (the design's `spotlight`).
   */
  review: (requestId: string) => void;
  /** Open the reply to one request, as its Write a reply does (a work item's menu, `drawn-once.ts`). */
  startReply: (requestId: string) => void;
  /** Save one request for Later, as its Later does (a work item's menu). */
  later: (requestId: string) => void;
  /**
   * The person sent a message here (never a reply to a request). An approval still waiting comes
   * forward in the dock, open and lit, so a "yes" typed in the box takes them to the decision; the
   * message is only a message, and only the approval's own control gives permission (R50).
   *
   * `heldFor`: the server held the message for this request, a question as much as an approval
   * (lib/requests/held-for.ts): it comes forward instead, and a screen reader hears that it still
   * waits, again on every held message, the same words or not.
   */
  messageSent: (heldFor?: string) => void;
};

/**
 * The request a message sent in this conversation points the person to. The one the server held the
 * message for (`heldFor`), when it is listed, whatever its kind. Else an approval they can decide now
 * and didn't save for Later, raised in this conversation first, else the newest (the server lists
 * newest first). Null when none waits.
 */
export function requestToBringForward(
  requests: readonly BotRequest[],
  conversationId: string,
  heldFor?: string,
): BotRequest | null {
  const held = heldFor
    ? requests.find((request) => request.id === heldFor)
    : undefined;
  if (held) return held;
  const waiting = requests.filter(
    (request) =>
      request.kind === "approval" &&
      request.canAnswer &&
      request.later === null,
  );
  return (
    waiting.find((request) => request.conversationId === conversationId) ??
    waiting[0] ??
    null
  );
}

/** The dock's words when its list couldn't be read: known requests stay, and some may be missing. */
export function loadFailedWords(known: boolean): string {
  return known
    ? "Couldn't load all requests. Some may be missing."
    : "Couldn't load all requests.";
}

/** `botDrivenOf`'s answer while a conversation the dock orders by is still being read. */
const READING = "\u0000reading";

/**
 * The conversations its Bot drives, one id a line, from the reads of the conversations requests were
 * raised in; `READING` while one is still on its way. A string, so the dock redraws only when the
 * answer changes. The rule is the one Take over is offered by (`offersTakeOver`).
 */
function botDrivenOf(
  reads: readonly {
    data?: AgentChannel;
    isPending: boolean;
    fetchStatus: string;
  }[],
): string {
  if (reads.some((read) => read.isPending && read.fetchStatus !== "idle"))
    return READING;
  return reads
    .flatMap((read) =>
      read.data && offersTakeOver(read.data.id, read.data, [])
        ? [read.data.id]
        : [],
    )
    .join("\n");
}

type Orphan = {
  request: BotRequest;
  draftKey: string;
  why: "closed" | "changed";
  /** OpenBot's own sentence, where it refused the answer with one (`serverSentence`). */
  said?: string;
};

/**
 * What the dock says over an answer that wasn't sent because its request was answered or changed
 * elsewhere: OpenBot's sentence when it refused the answer with one, as every send says a refusal
 * (lib/channels/unsent.ts), else the dock's own, which name it an answer as every failed answer does.
 */
function orphanSaid(orphan: Orphan, withdrawn: string | null | undefined) {
  if (orphan.said) return orphan.said;
  if (orphan.why === "changed")
    return "The Bot changed this request. Your answer wasn't sent.";
  if (withdrawn === "changed")
    return `${withdrawnSaid(withdrawn)}. Your answer wasn't sent.`;
  return "This request was answered or closed. Your answer wasn't sent.";
}

/**
 * The decision dock for one conversation: what its Bot waits on the person for, one request at a
 * time, the list of them, folded to one line, or a reply being written to one. Each request is
 * answered here by its id, at the version shown. A reply is kept apart from the conversation's
 * draft, by the request and its version, and never sent anywhere else.
 */
export function useRequestDock(options: RequestDockOptions): RequestDock {
  const { conversationId } = options;
  // Where a reply's draft is kept and the colour falls back to: the conversation, with several Bots.
  const botId = options.botId ?? conversationId;
  const redesign = useRedesign();
  const served = useRequestsServed();
  const on = redesign && served;
  const open = useQuery({
    ...openRequestsQueryOptions(
      options.botId,
      options.allWork ? null : conversationId,
    ),
    enabled: on,
  });
  /*
   * A READ THAT FAILED IS NEVER AN ALL-CLEAR (R49). The query keeps the list it last read, so the dock
   * keeps the requests it knows and says some may be missing, with Retry; on a first failure, with
   * nothing known, it still stands, saying it couldn't load them, rather than vanishing as if nothing
   * waited. A read that stopped after its first page (`complete: false`) is said the same way: what it
   * read is shown, with what was known, and Retry reads every page again.
   */
  const loadFailed = on && (open.isError || open.data?.complete === false);
  /*
   * A HELPER'S QUESTION IS NOT THE SUBTHREAD'S (R72). Raised through the subthread's Bot by a Bot it
   * handed work to, it is answered in the main chat's dock and the Inbox, and left out here: of the
   * dock, of what the driver bar says waits, and of what the transcript leads to (`WorkDock`).
   */
  const ownAsksOnly = options.ownAsksOnly === true;
  /*
   * A CARD THIS TAB ANSWERED NO LONGER WAITS, whatever the list says. A card is answered in its
   * conversation, and the server hears of it only with the conversation's next run, which waits for
   * every card the step asked: until then the list still has it. Left in, people saw the dock stay on
   * the card they had just answered ("Which colour?" 1 / 2, with the next card live below) and later
   * say it closed elsewhere, "Outcome unknown". Left out, the one in its place shows.
   */
  const notes = useAnsweredHereNotes();
  // biome-ignore lint/correctness/useExhaustiveDependencies: `notes` changes whenever an answer is noted here.
  const requests = useMemo(() => {
    const listed = (open.data?.requests ?? []).filter(
      (request) => request.answeredIn === "here" || !answeredHere(request),
    );
    return ownAsksOnly
      ? listed.filter((request) => !handedOn(request))
      : listed;
  }, [open.data, ownAsksOnly, notes]);
  /*
   * A BOT ANOTHER HANDED WORK TO ASKS IN THIS DOCK TOO, through this conversation's Bot. Where the
   * conversation doesn't name its Bots itself (`nameOf`, a conversation with one Bot), each is named
   * from the person's roster, read only while such a request waits.
   */
  const rosterName = useRosterNames(
    on && !options.nameOf && requests.some(handedOn),
  );
  const nameFor = (id: string) =>
    options.nameOf?.(id) ??
    (id === options.botId ? options.botName : undefined) ??
    rosterName(id);
  const byId = useMemo(
    () => new Map(requests.map((request) => [request.id, request])),
    [requests],
  );
  const [state, dispatch] = useReducer(dockReducer, EMPTY_DOCK);
  const [orphan, setOrphan] = useState<Orphan | null>(null);

  /*
   * CLOSED SOMEWHERE ELSE, SAID HERE. A request that leaves the list without this tab answering it was
   * answered on a phone, in another tab, in Slack or by a rule, or closed by the server (its work
   * stopped, its time ran out). It never just vanishes: the dock reads it by its id and draws the
   * receipt the server wrote on it (who, where, when, what came of it) until the person puts it away.
   * Compared list to list of the same conversation only, so opening another one closes nothing.
   */
  const listKey = `${options.botId ?? ""}\u0000${options.allWork ? "" : conversationId}`;
  const [earlierReplies, setEarlierReplies] = useState<EarlierReply[]>([]);
  const earlier = earlierReplies.find(
    (one) => one.list === listKey && !one.visit.aborted,
  );
  const [closedIds, setClosedIds] = useState<string[]>([]);
  const before = useRef<{
    key: string;
    byId: ReadonlyMap<string, BotRequest>;
  } | null>(null);
  useEffect(() => {
    if (!on || !open.data) return;
    const previous = before.current;
    before.current = { key: listKey, byId };
    if (previous?.key !== listKey) {
      if (previous) {
        setClosedIds([]);
        setEarlierReplies([]);
      }
      return;
    }
    const gone = [...previous.byId.values()].flatMap((request) =>
      byId.has(request.id) || answeredHere(request) ? [] : [request.id],
    );
    if (gone.length > 0)
      setClosedIds((shown) =>
        [...gone, ...shown.filter((id) => !gone.includes(id))].slice(
          0,
          RECEIPTS_SHOWN,
        ),
      );
  }, [on, open.data, byId, listKey]);
  const closedReads = useQueries({
    queries: closedIds.map((id) => ({
      ...requestQueryOptions(id),
      enabled: on,
    })),
  });
  // Only what the server says is closed, with its receipt: one read again since is dropped.
  // Several can close between reads. The last one answered goes first, regardless of ask order
  // or a later correction to an older outcome.
  const closed = closedReads
    .flatMap((read) =>
      read.data && read.data.state !== "open" && read.data.receipt
        ? [read.data]
        : [],
    )
    .sort(
      (a, b) =>
        Date.parse(b.receipt?.closedAt ?? "") -
        Date.parse(a.receipt?.closedAt ?? ""),
    );
  const newestClosed = closed[0];
  const newestClosedSaid = newestClosed?.receipt
    ? `${subjectLine(newestClosed)}: ${receiptWords(newestClosed, newestClosed.receipt).headline}.`
    : "";
  const [news, setNews] = useState("");
  /*
   * Said again even when it is the same words: the region is emptied first and filled on the next
   * frame, so a second "yes" held for the same request is heard again, where setting the same text
   * twice changes nothing a screen reader hears.
   */
  const announcing = useRef<ReturnType<typeof setTimeout> | null>(null);
  const announce = (words: string) => {
    if (announcing.current !== null) clearTimeout(announcing.current);
    setNews("");
    announcing.current = setTimeout(() => {
      announcing.current = null;
      setNews(words);
    }, 50);
  };
  useEffect(
    () => () => {
      if (announcing.current !== null) clearTimeout(announcing.current);
    },
    [],
  );
  // Each Review lights the request again: counted, so the same one asked twice lights twice.
  const [spotlit, setSpotlit] = useState(0);
  // Every opening owns its send, including when a person returns to the same question.
  const replyRef = useRef<{
    id: string;
    version: number;
    sending: boolean;
  } | null>(null);
  const dockRef = useRef<HTMLElement>(null);
  const focusNext = useRef(false);
  /*
   * Whether the person's focus is in the dock, and the message box's column it sits in: kept as the
   * focus comes and goes, so that when a decision takes the request away (its card and the pressed
   * button with it), the focus moves on rather than falling to the page (R48).
   */
  const focusedIn = useRef(false);
  const columnRef = useRef<HTMLElement | null>(null);
  // What the request being replied to was, for when it has since gone from the list.
  const orphanSource = useRef<BotRequest | null>(null);
  if (state.replyId)
    orphanSource.current = byId.get(state.replyId) ?? orphanSource.current;
  /*
   * WHY THE REQUEST BEING REPLIED TO CLOSED, when it went from the list: read from its record. An
   * approval the person's correction replaced closes withdrawn with reason `changed`, and the band says
   * so, not only that it closed.
   */
  const orphanRead = useQuery({
    ...requestQueryOptions(orphan?.request.id ?? ""),
    enabled: on && orphan?.why === "closed",
  });
  const orphanWithdrawn =
    orphan?.why === "closed" && orphanRead.data?.state === "withdrawn"
      ? (orphanRead.data.receipt?.reason ?? null)
      : undefined;

  /*
   * In a Bot's main chat, where the dock can take work over: who drives each conversation a request
   * was raised in, read by its id (kept live by the socket), so work its Bot drives leads the dock,
   * with Take over on the first card as the design has it. The dock waits for those reads before it
   * orders what arrived, since an order once shown never jumps.
   */
  const ranks = Boolean(options.allWork && options.canTakeOver);
  /*
   * Where the server narrows lists (`listFilters`), the conversations of the Bot's where something
   * waits on the person are read in one list (`waitingOnQueryOptions`), whose rows the socket keeps
   * live: a take over in another tab moves the order here at once. Nothing is read by its id until
   * that list is in.
   */
  const capabilities = useQuery({
    ...deploymentCapabilitiesQueryOptions(),
    enabled: on && ranks,
  });
  const narrows = capabilities.data?.listFilters === true;
  const listsWaiting = on && ranks && narrows && options.botId !== null;
  const waitingOn = useInfiniteQuery({
    ...waitingOnQueryOptions(options.botId ?? ""),
    enabled: listsWaiting,
  });
  /*
   * Until the list is in. What the server serves is known by then in a main chat: Take over is
   * offered there only once the server says it serves main chats (`useDockTakeOver`).
   */
  const listing =
    listsWaiting && waitingOn.isPending && waitingOn.fetchStatus !== "idle";
  const listed = waitingOn.data;
  /*
   * A conversation a list already holds is ranked from its row there (driver and origin ride on
   * every row, kept live by the socket): only one no list holds is read by its id, a request saved
   * for Later's or one on a server that doesn't narrow lists.
   *
   * SEEN IN REAL USE (1 Jan 2027): a main chat with requests from a dozen subthreads read
   * each of them by its id in the same instant, eleven reads at once on top of the page's own, and
   * one tab went past the twelve a person may have open on a server.
   */
  const { held, unheld } = useMemo(() => {
    const ids = [
      ...new Set(
        requests.flatMap((request) =>
          request.conversationId ? [request.conversationId] : [],
        ),
      ),
    ];
    const rows = ids.flatMap((id) => {
      const row =
        listed?.find((one) => one.id === id) ?? heldRow(queryClient, id);
      return row ? [row] : [];
    });
    return {
      held: rows,
      unheld: listing
        ? []
        : ids.filter((id) => !rows.some((row) => row.id === id)),
    };
  }, [requests, listed, listing]);
  const readDriven = useQueries({
    queries: unheld.map((id) => ({
      ...rankingConversationQueryOptions(id),
      enabled: on && ranks,
    })),
    combine: botDrivenOf,
  });
  const reading = listing || readDriven === READING;
  const botDriven = useMemo(
    () =>
      [
        ...(on && ranks
          ? held.flatMap((row) =>
              offersTakeOver(row.id, row, []) ? [row.id] : [],
            )
          : []),
        ...(reading ? [] : readDriven.split("\n")),
      ].join("\n"),
    [held, readDriven, reading, on, ranks],
  );
  const liveCards = useLiveCardsVersion();
  // biome-ignore lint/correctness/useExhaustiveDependencies: `liveCards` changes whenever a card is offered or withdrawn.
  const items = useMemo<DockItem[]>(() => {
    const driven = new Set(botDriven.split("\n"));
    // What a card drawn here that can take an answer now is offered under.
    const live = requests.some(
      (request) =>
        request.conversationId === conversationId &&
        isCardLive(liveCardKey(request)),
    );
    return requests.map((request) => ({
      id: request.id,
      version: String(request.version),
      at: Date.parse(request.raisedAt),
      later: request.later !== null,
      here: request.conversationId === conversationId,
      botDriven:
        request.conversationId !== null && driven.has(request.conversationId),
      waitsItsTurn:
        live &&
        request.conversationId === conversationId &&
        request.source.kind === "card" &&
        !isCardLive(liveCardKey(request)),
    }));
  }, [requests, botDriven, conversationId, liveCards]);

  // The requests the server says wait now, every time it says so; before paint, so nothing jumps.
  const shownCount = useRef(0);
  useLayoutEffect(() => {
    if (!on || reading) return;
    const reply = replyRef.current;
    if (reply) {
      const now = byId.get(reply.id);
      if (!now || now.version !== reply.version) {
        // Answered elsewhere, or changed under the person: the words stay theirs, to copy or let go.
        const was = now ?? orphanSource.current;
        if (!reply.sending && was)
          setOrphan({
            request: was,
            draftKey: replyDraftKey(botId, reply.id, reply.version),
            why: now ? "changed" : "closed",
          });
        replyRef.current = null;
        dispatch({ type: "closeReply" });
      }
    }
    const memory = rememberedSelection(conversationId);
    dispatch({
      type: "sync",
      items,
      remembered: memory?.id ?? null,
      rememberedSeen: memory?.seen ?? null,
      rememberedOrder: memory?.order ?? null,
      short: shortNow(),
    });
  }, [on, reading, items, byId, botId, conversationId]);

  // Said once to a screen reader whenever the count changes.
  useEffect(() => {
    const count = state.order.length;
    if (count === shownCount.current) return;
    const before = shownCount.current;
    shownCount.current = count;
    if (count === 0) {
      if (before > 0) setNews("No more requests.");
      return;
    }
    const selected = state.selectedId ? byId.get(state.selectedId) : undefined;
    setNews(
      `${countWords(count)} pending.${selected ? ` ${subjectLine(selected)}` : ""}`,
    );
  }, [state.order.length, state.selectedId, byId]);

  // A request closed somewhere else is said once too, by what it was about and how it closed.
  useEffect(() => {
    if (newestClosedSaid) setNews(newestClosedSaid);
  }, [newestClosedSaid]);

  // Brought forward by Review: in view, and lit again from the start (the attribute is the page's).
  useEffect(() => {
    if (spotlit === 0) return;
    const dock = dockRef.current;
    if (!dock) return;
    dock.scrollIntoView({ block: "nearest" });
    dock.removeAttribute("data-spotlight");
    void dock.offsetWidth;
    dock.setAttribute("data-spotlight", "");
  }, [spotlit]);

  /*
   * Each conversation remembers the request it showed, and the newest it had counted then, through
   * this one path: whatever changes what is shown (paging, an answer, Later) or what is counted.
   */
  useEffect(() => {
    if (!state.selectedId) return;
    const counted = new Set(state.order);
    rememberSelection(
      conversationId,
      state.selectedId,
      newestCounted(items, counted),
      state.order,
    );
  }, [conversationId, state.selectedId, state.order, items]);

  /*
   * The person moved: the heading of what they opened takes the focus, never its first answer. The
   * design's "Skip to requests" lands the same way (`focusActive`), on what the dock shows now.
   */
  const focusShown = () => {
    const dock = dockRef.current;
    if (!dock) return;
    if (state.view === "reply") {
      dock
        .closest('[data-slot="composer-column"]')
        ?.querySelector<HTMLElement>('[contenteditable="true"]')
        ?.focus({ preventScroll: true });
    } else if (state.view === "focus" && state.selectedId) {
      dock
        .querySelector<HTMLElement>(
          `#request-title-${CSS.escape(state.selectedId)}`,
        )
        ?.focus({ preventScroll: true });
    } else if (state.view === "list") {
      dock
        .querySelector<HTMLElement>(".rd-row")
        ?.focus({ preventScroll: true });
    } else {
      dock.querySelector<HTMLElement>(".rd-top button")?.focus({
        preventScroll: true,
      });
    }
  };
  useEffect(() => {
    if (!focusNext.current) return;
    focusNext.current = false;
    focusShown();
  });
  /*
   * AFTER A DECISION, THE NEXT REQUEST TAKES ITS PLACE, AND THE FOCUS GOES WITH IT (R48, the design's
   * `bind`: a focused dock whose focused control is gone focuses what it shows now). The order already
   * puts the next request in the answered one's slot, wraps to the first at the end, prefers one
   * waiting to one saved for Later, and folds when only Later is left (`shared/dock-order.ts`); here the
   * person's focus follows: to what the dock shows now, its heading first, never an answer. With none
   * left the dock closes, and the focus goes to the message box, as the design's `decide` sends it,
   * except on a touch screen, where that would raise the keyboard unasked.
   */
  useEffect(() => {
    if (!focusedIn.current) return;
    const lost =
      document.activeElement === null ||
      document.activeElement === document.body;
    if (!lost) return;
    const dock = dockRef.current;
    if (dock) {
      focusShown();
      return;
    }
    focusedIn.current = false;
    const coarse =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(pointer: coarse)").matches;
    if (coarse) return;
    columnRef.current
      ?.querySelector<HTMLElement>('[contenteditable="true"]')
      ?.focus({ preventScroll: true });
  });
  const onFocusIn = () => {
    focusedIn.current = true;
    columnRef.current =
      dockRef.current?.closest<HTMLElement>('[data-slot="composer-column"]') ??
      columnRef.current;
  };
  const onFocusOut = (event: FocusEvent<HTMLElement>) => {
    const next = event.relatedTarget;
    if (next instanceof Node) {
      // Moved somewhere else on the page: theirs to keep.
      if (!dockRef.current?.contains(next)) focusedIn.current = false;
      return;
    }
    /*
     * Went nowhere: a control taken away under it (its card answered) or turned off while its answer
     * goes keeps the dock's claim; anything else (a press on the page, another window) lets it go.
     */
    const left = event.target;
    queueMicrotask(() => {
      if (left.isConnected && !left.matches(":disabled"))
        focusedIn.current = false;
    });
  };
  useSkipTarget(
    "requests",
    on &&
      options.active &&
      (state.order.length > 0 ||
        orphan !== null ||
        earlier !== undefined ||
        loadFailed),
    () => {
      focusShown();
      // A reply being written has none of those: its first control, then.
      const dock = dockRef.current;
      if (dock && !dock.contains(document.activeElement))
        dock
          .querySelector<HTMLElement>(
            "button, textarea, [contenteditable='true']",
          )
          ?.focus({ preventScroll: true });
    },
  );

  /*
   * The phone's keyboard folds the list, never a reply; it opens again a moment after it goes down.
   * A window under 500px tall folds the dock by itself, and opens it again when it grows: read from
   * the window's height (`SHORT_WINDOW`). The keyboard is read from the page, as the phone shell
   * marks it on <html> (`data-typing`).
   */
  useEffect(() => {
    if (!on) return;
    const root = document.documentElement;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let up = typingNow();
    let short = shortNow();
    const onHeight = () => {
      const shortened = shortNow();
      if (shortened === short) return;
      short = shortened;
      dispatch({
        type: "short",
        short,
        dockFocused: Boolean(dockRef.current?.contains(document.activeElement)),
      });
    };
    const height =
      typeof window.matchMedia === "function"
        ? window.matchMedia(SHORT_WINDOW)
        : null;
    height?.addEventListener("change", onHeight);
    const observer = new MutationObserver(() => {
      const now = typingNow();
      if (now === up) return;
      up = now;
      clearTimeout(timer);
      if (now) {
        if (dockRef.current?.contains(document.activeElement)) return;
        dispatch({ type: "keyboard", open: true });
      } else
        timer = setTimeout(
          () => dispatch({ type: "keyboard", open: false }),
          KEYBOARD_SETTLE_MS,
        );
    });
    observer.observe(root, { attributes: true, attributeFilter: PAGE_MARKS });
    return () => {
      height?.removeEventListener("change", onHeight);
      observer.disconnect();
      clearTimeout(timer);
    };
  }, [on]);

  const answer = useMutation(answerRequestMutationOptions(queryClient));
  const defer = useMutation(deferRequestMutationOptions(queryClient));
  const back = useMutation(bringBackRequestMutationOptions(queryClient));

  const selected = state.selectedId ? byId.get(state.selectedId) : undefined;
  /*
   * WHO DRIVES THE CONVERSATION THE SHOWN REQUEST WAS RAISED IN, read by its id: the one read the
   * driver bar and a work item's menu read too, which the socket keeps live (a take over in any tab
   * moves it at once). Never a page of a list, which left Take over out for work older than its page
   * or handed out since it was read. Its row in the list of what waits on the person is as good, and
   * as live (that list holds every conversation something waits in): it is read by its id only when
   * that list doesn't hold it.
   */
  const raisedIn = selected?.conversationId ?? null;
  const raisedInRow = raisedIn
    ? listed?.find((one) => one.id === raisedIn)
    : undefined;
  const raisedInRead =
    useQuery({
      ...channelQueryOptions(raisedIn ?? ""),
      enabled:
        on &&
        Boolean(options.onTakeOver) &&
        raisedIn !== null &&
        raisedInRow === undefined,
    }).data ?? raisedInRow;
  /*
   * TAKE OVER AND STOP, ONE PRESS EACH (lib/swap-press.ts, the send spot the driver bar's Take over
   * and the Send it brings share, so one take over is in flight however it was pressed). Seen in real use: a
   * second press of the dock's Take over went to the server too, named the run read before the first,
   * and was refused as "The subthread changed hands". Take over is busy from its press until the
   * server answers, and ignores a press meanwhile. Once it lands, an approval stays asked with Stop
   * beside it, and Stop slides into Take over's spot: it stands somewhere new (its action), so it
   * settles for the rest of that double click, never ending the job the person just took over.
   */
  const takeOverShown = Boolean(
    selected &&
      options.onTakeOver &&
      (options.canTakeOver?.(selected, raisedInRead) ?? true),
  );
  const stopShown = Boolean(
    selected &&
      options.onStop &&
      (selected.job?.canStop || selected.job?.state === "stopping"),
  );
  const takeOverPress = useSwapPress(takeOverShown ? "take-over" : undefined, {
    place: SEND_SPOT,
  });
  const stopPress = useSwapPress(
    stopShown ? (takeOverShown ? "stop-after-take-over" : "stop") : undefined,
    {
      place: SEND_SPOT,
      pending: takeOverPress.busy,
      disabled: selected?.job?.state === "stopping",
    },
  );
  const replying = state.replyId ? byId.get(state.replyId) : undefined;
  // A card drawn on this screen that the reply answers, in the person's own words (`live-cards.ts`).
  const replyCard = useLiveCard(
    replying && replying.answeredIn !== "here" ? liveCardKey(replying) : null,
  );
  const navigate = useNavigate();
  /*
   * Where a request answered in its conversation is answered: its card, landed on in this
   * conversation, or its conversation opened first and landed on there (`showInChat` holds the place
   * until that conversation is drawn). Never a press that does nothing.
   */
  const showInConversation =
    options.onShowInConversation ??
    ((request: BotRequest) => {
      const where = request.conversationId ?? conversationId;
      showInChat(where, {
        messageId: null,
        ...(request.toolCallId ? { toolCallId: request.toolCallId } : {}),
        ...(request.approval ? { approvalId: request.approval.id } : {}),
      });
      if (where !== conversationId)
        void navigate({
          to: "/channel/$channelId",
          params: { channelId: where },
        });
    });

  const openReply = (request: BotRequest) => {
    answer.reset();
    setOrphan(null);
    replyRef.current = {
      id: request.id,
      version: request.version,
      sending: false,
    };
    dispatch({ type: "reply", id: request.id });
  };
  const closeReply = () => {
    replyRef.current = null;
    focusNext.current = true;
    dispatch({ type: "closeReply" });
  };
  /*
   * Escape in the message box while it holds a reply closes the reply and keeps its draft, as Close
   * does (the design's reply: "Escape returns to the card"): the conversation's own draft comes back
   * to the box, and the reply's stays with its request, at its version. Only an Escape nothing else
   * took (an open menu in the box closes first), and never a reply to a request that closed, whose
   * words stay to copy.
   */
  const replyOpen = on && state.view === "reply" && orphan === null;
  useEffect(() => {
    if (!replyOpen) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing)
        return;
      const target = event.target;
      if (
        !(target instanceof Element) ||
        !target.closest('[data-slot="composer-column"]') ||
        dockRef.current?.contains(target)
      )
        return;
      event.preventDefault();
      replyRef.current = null;
      focusNext.current = true;
      dispatch({ type: "closeReply" });
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [replyOpen]);

  const reply: RequestReply | null = !on
    ? null
    : orphan
      ? {
          draftKey: orphan.draftKey,
          placeholder: "This request is closed",
          label: `Reply to ${subjectLine(orphan.request)}`,
          describedBy: "request-reply-context",
          sendable: false,
          send: async () => undefined,
        }
      : replying
        ? {
            draftKey: replyDraftKey(botId, replying.id, replying.version),
            // A request for a file takes words too: the part of the file the Bot needs, pasted.
            placeholder: wantsFile(replying)
              ? "Paste the part it needs"
              : replying.kind === "question" || replyCard
                ? "Write your answer"
                : "Write a reply",
            label: `Reply to ${subjectLine(replying)}`,
            describedBy: "request-reply-context",
            sendable: true,
            answersHere:
              replying.answeredIn === "here" && replying.kind === "question",
            send: async (text: string) => {
              const owner = replyRef.current;
              if (
                owner?.id !== replying.id ||
                owner.version !== replying.version ||
                owner.sending
              )
                return;
              const visit = organizationSignal();
              owner.sending = true;
              try {
                if (replying.answeredIn !== "here") {
                  // Answered from this tab, the card's way or by the conversation's next message.
                  noteAnsweredHere(...requestNames(replying));
                  // A card drawn here takes the words as its own answer, the card's way.
                  if (replyCard?.takesWords) replyCard.submit({ words: text });
                  // A Bot that paused its own run: the conversation's next message is its answer.
                  else await options.onReplyMessage(replying, text);
                } else if (replying.kind === "question")
                  // A question's own answer, by its id: the person's words.
                  await answer.mutateAsync({
                    request: replying,
                    answer: { response: text },
                  });
                // Anything else: a message to its work's conversation, which decides nothing.
                else await options.onReplyMessage(replying, text);
                // The person may have opened another reply while the first was in flight.
                if (visit.aborted || replyRef.current !== owner) return;
                forgetSavedDraft(
                  replyDraftKey(botId, replying.id, replying.version),
                );
                replyRef.current = null;
                dispatch({ type: "closeReply" });
              } catch (error) {
                if (visit.aborted) return;
                const conflict = conflictOf(error);
                if (replyRef.current !== owner) {
                  setEarlierReplies((current) => [
                    ...current,
                    {
                      list: listKey,
                      visit,
                      subject: subjectLine(replying),
                      text,
                      reason: conflict
                        ? conflict.code === "REQUEST_CHANGED"
                          ? "The Bot changed this request."
                          : "This request is closed."
                        : "Check the request before trying again.",
                    },
                  ]);
                  return;
                }
                if (conflict)
                  setOrphan({
                    request: conflict.request ?? replying,
                    draftKey: replyDraftKey(
                      botId,
                      replying.id,
                      replying.version,
                    ),
                    why:
                      conflict.code === "REQUEST_CHANGED"
                        ? "changed"
                        : "closed",
                    ...(serverSentence(error)
                      ? { said: serverSentence(error) }
                      : {}),
                  });
                throw error;
              } finally {
                owner.sending = false;
              }
            },
          }
        : null;

  const review = (requestId: string) => {
    if (!byId.has(requestId)) return;
    focusNext.current = true;
    dispatch({ type: "select", id: requestId });
    setSpotlit((count) => count + 1);
  };

  /*
   * "YES" IN THE MESSAGE BOX TAKES THE PERSON TO THE DECISION, NEVER MAKES IT (R50; the design: "If the
   * user says 'yes' while an approval is open, take them to the decision. Never interpret that alone as
   * a grant"). No reading of the words: whatever was sent, it is a message to the Bot, and an approval
   * still waiting comes forward, open, selected and lit in the Bot's tone, with its own Allow. The
   * keyboard stays in the message box, where the person was writing: the box is never taken from
   * them for a decision (the design's "a decision never disables unrelated communication").
   */
  const messageSent = (heldFor?: string) => {
    if (!on || state.view === "reply") return;
    const waiting = requestToBringForward(requests, conversationId, heldFor);
    if (!waiting || !state.order.includes(waiting.id)) return;
    if (state.view !== "focus" || state.selectedId !== waiting.id)
      dispatch({ type: "select", id: waiting.id });
    setSpotlit((count) => count + 1);
    announce(heldAnnouncement(subjectLine(waiting), waiting.kind));
  };

  const startReply = (requestId: string) => {
    const request = byId.get(requestId);
    if (request) openReply(request);
  };
  const saveForLater = (requestId: string) => {
    const request = byId.get(requestId);
    if (!request || request.later !== null) return;
    defer.mutate({ request });
    focusNext.current = true;
    dispatch({ type: "later", id: request.id });
  };

  // The receipts the dock shows on their own: the one a reply band shows is said there instead.
  const receipts = closed.filter(
    (request) => request.id !== orphan?.request.id,
  );
  const orphanClosed =
    orphan?.why === "closed"
      ? (closed.find((request) => request.id === orphan.request.id) ??
        (orphan.request.receipt ? orphan.request : undefined))
      : undefined;

  if (
    !on ||
    !options.active ||
    (state.order.length === 0 &&
      !orphan &&
      !earlier &&
      receipts.length === 0 &&
      !loadFailed)
  )
    return {
      on,
      dock: null,
      reply,
      requests,
      review,
      startReply,
      later: saveForLater,
      messageSent,
    };

  const later = new Set(state.later);
  const paging = dockPaging(state);
  const onlyLater = state.order.every((id) => later.has(id));
  const activeCount = state.order.filter((id) => !later.has(id)).length;
  const label =
    state.view === "list" && !onlyLater
      ? countWords(activeCount)
      : countWords(paging?.total ?? state.order.length);
  /*
   * Where it comes from: its work's title, else the Bot asking. A Bot another handed work to is
   * named with the Bot it came through ("Designer via General Assistant"), beside the title too.
   */
  const sourceOf = (request: BotRequest) => {
    const asker = askerWords(request, nameFor);
    const title = request.job?.title;
    if (!handedOn(request)) return title ?? asker ?? options.botName;
    const who =
      asker ?? `A Bot via ${nameFor(request.botId) ?? options.botName}`;
    return title ? `${title} · ${who}` : who;
  };
  const subjects = state.order.map((id) => byId.get(id)?.subject);
  const rowTitle = (request: BotRequest) =>
    subjects.filter((one) => one === request.subject).length > 1 &&
    request.job?.title
      ? `${subjectLine(request)} · ${request.job.title}`
      : subjectLine(request);
  const draftBegun = (request: BotRequest) =>
    replyText(replyDraftKey(botId, request.id, request.version)).length > 0;

  const go = (action: Parameters<typeof dispatch>[0]) => {
    focusNext.current = true;
    dispatch(action);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const target = event.target as HTMLElement;
    if (event.key === "Escape") {
      if (state.view === "reply") closeReply();
      else if (state.view === "list") go({ type: "show", view: "focus" });
      else if (state.view === "focus") go({ type: "fold" });
      else return;
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (
      (event.key === "ArrowLeft" || event.key === "ArrowRight") &&
      !event.altKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.shiftKey &&
      target.closest(".rd-pages")
    ) {
      event.preventDefault();
      dispatch({ type: "page", step: event.key === "ArrowLeft" ? -1 : 1 });
    }
  };

  const foldButton = (content: ReactNode, name?: string) => (
    <button
      aria-controls="request-contents"
      aria-expanded={state.view !== "folded"}
      aria-label={name}
      className="rd-fold"
      onClick={(event) => {
        // Opened from the keyboard, the focus goes into it; from a pointer, it stays put.
        focusNext.current = event.detail === 0;
        dispatch({ type: state.view === "folded" ? "unfold" : "fold" });
      }}
      type="button"
    >
      {content}
      <IconChevronDown aria-hidden />
    </button>
  );

  let top: ReactNode = null;
  if (state.view === "folded" && selected) {
    const inLater = later.has(selected.id);
    top = foldButton(
      <>
        {inLater ? (
          <IconClock aria-hidden />
        ) : state.order.length > 1 ? (
          <IconStack2 aria-hidden />
        ) : (
          <RequestMark request={selected} />
        )}
        <span className="rd-count">
          {label}
          {inLater ? " for later" : ""}
        </span>{" "}
        <span className="rd-peek">{subjectLine(selected)}</span>
      </>,
    );
  } else if (state.view === "list") {
    top = (
      <>
        <button
          aria-label={`${label}${onlyLater ? " for later" : ""}, back to the current request`}
          className="rd-back"
          onClick={() => go({ type: "show", view: "focus" })}
          type="button"
        >
          <IconArrowLeft aria-hidden />
          <span className="rd-count">{label}</span>
        </button>
        {foldButton(null, `Minimize ${label}`)}
      </>
    );
  } else if (state.view === "focus" && selected) {
    const inLater = later.has(selected.id);
    const stopping = selected.job?.state === "stopping";
    const fraction = paging
      ? paging.total > 1
        ? `${paging.position} / ${paging.total}`
        : `${paging.others}${paging.inLater ? " active" : " later"}`
      : "";
    const described =
      paging && paging.total > 1 && paging.others
        ? `${fraction}, ${paging.others}${paging.inLater ? " active" : " later"}`
        : fraction;
    top = (
      <>
        <div className="rd-manage">
          <button
            className="rd-later"
            disabled={defer.isPending || back.isPending}
            onClick={() => {
              if (inLater) {
                back.mutate({ request: selected });
                go({ type: "bringBack", id: selected.id });
              } else {
                defer.mutate({ request: selected });
                go({ type: "later", id: selected.id });
              }
            }}
            title={inLater ? "Bring back now" : "Save for later"}
            type="button"
          >
            {inLater ? (
              <IconCornerDownLeft aria-hidden />
            ) : (
              <IconClock aria-hidden />
            )}
            <span>{inLater ? "Bring back" : "Later"}</span>
          </button>
          {takeOverShown ? (
            <button
              // Busy until the server answers, keeping its look and focus; a press meanwhile is ignored.
              aria-busy={takeOverPress.busy || undefined}
              aria-disabled={takeOverPress.inert || undefined}
              aria-label="Take over"
              className="rd-take-over"
              onClick={() =>
                takeOverPress.press(() => options.onTakeOver?.(selected))
              }
              title="Take over"
              type="button"
            >
              <WorkIcon.takeOver aria-hidden />
              <span>Take over</span>
            </button>
          ) : null}
          {stopShown ? (
            <button
              aria-busy={stopping || undefined}
              aria-disabled={(!stopping && stopPress.inert) || undefined}
              aria-label={stopping ? "Stopping…" : "Stop"}
              className="rd-stop"
              disabled={stopping}
              onClick={() => stopPress.press(() => options.onStop?.(selected))}
              title={stopping ? "Stopping…" : "Stop"}
              type="button"
            >
              <IconPlayerStop aria-hidden />
              <span>{stopping ? "Stopping…" : "Stop"}</span>
            </button>
          ) : null}
        </div>
        {state.order.length > 1 && paging ? (
          <div className="rd-pages">
            {paging.total > 1 ? (
              <button
                aria-label="Previous request"
                onClick={() => go({ type: "page", step: -1 })}
                title="Previous request"
                type="button"
              >
                <IconChevronLeft aria-hidden />
              </button>
            ) : null}
            <button
              aria-controls="request-rows"
              aria-expanded={false}
              aria-label={`${described}, show all requests`}
              className="rd-all"
              onClick={() => go({ type: "show", view: "list" })}
              title="Show all requests"
              type="button"
            >
              <IconMenu2 aria-hidden />
              <span>{fraction}</span>
            </button>
            {paging.total > 1 ? (
              <button
                aria-label="Next request"
                onClick={() => go({ type: "page", step: 1 })}
                title="Next request"
                type="button"
              >
                <IconChevronRight aria-hidden />
              </button>
            ) : null}
          </div>
        ) : null}
        {foldButton(null, `Minimize ${label}`)}
      </>
    );
  }

  /** The finish of the Bot that asks (else the conversation's Bot): its colour on what it asks. */
  const finishOf = (request: BotRequest | null | undefined) => {
    const asker = request?.askingBotId ?? request?.botId ?? botId;
    const seed = options.seedOf?.(asker);
    // A Bot with no record here takes no colour of its own: never one worked out from its id.
    return seed ? finishAttributes(seed, options.savedFinishOf(asker)) : {};
  };

  const row = (id: string) => {
    const request = byId.get(id);
    if (!request) return null;
    return (
      <button
        aria-controls={`pending-${id}`}
        className="rd-row"
        data-select-request={id}
        key={id}
        {...finishOf(request)}
        onClick={() => go({ type: "select", id })}
        type="button"
      >
        <RequestMark request={request} />
        <span>{rowTitle(request)}</span>
        {draftBegun(request) ? <small>Draft</small> : null}
        <IconArrowRight aria-hidden />
      </button>
    );
  };

  const replyTarget = orphan?.request ?? replying;
  const heldHere = state.heldHere ? byId.get(state.heldHere) : undefined;
  const replyBand = replyTarget ? (
    <div className="rd-reply" id="request-reply-context">
      <div className="rd-reply-address">
        <div className="rd-reply-to">
          {orphan ? (
            <IconInfoCircle aria-hidden />
          ) : replyTarget.job?.state === "working" ? (
            <IconCornerDownRight aria-hidden />
          ) : (
            <IconCornerDownLeft aria-hidden />
          )}
          <span title={subjectLine(replyTarget)}>
            {orphan
              ? orphan.why === "changed"
                ? "Changed ·"
                : orphanWithdrawn !== undefined
                  ? "Withdrawn ·"
                  : "Closed ·"
              : replyTarget.job?.state === "working"
                ? "Redirecting"
                : "Replying to"}{" "}
            <bdi>{subjectLine(replyTarget)}</bdi>
          </span>
          {orphan ? null : (
            <button
              aria-label="Close and keep draft"
              onClick={closeReply}
              title="Close and keep draft"
              type="button"
            >
              <IconX aria-hidden />
            </button>
          )}
        </div>
        {!orphan && heldHere ? (
          // What the chat asked while this reply was being written: never hidden, and one press away.
          // Opening it keeps this reply's draft, as closing it does.
          <button
            aria-label={`New ${heldHere.kind === "question" ? "question" : "request"}: ${subjectLine(heldHere)}. Show it`}
            className="rd-others rd-held"
            onClick={closeReply}
            title={subjectLine(heldHere)}
            type="button"
          >
            <span>
              New {heldHere.kind === "question" ? "question" : "request"}
            </span>
          </button>
        ) : null}
        {!orphan && state.order.length > 1 ? (
          <button
            aria-label={`${state.order.length - 1} more, show all requests`}
            className="rd-others"
            onClick={() => {
              closeReply();
              go({ type: "show", view: "list" });
            }}
            title="View pending requests"
            type="button"
          >
            <IconMenu2 aria-hidden />
            <span>{state.order.length - 1} more</span>
          </button>
        ) : null}
      </div>
      {orphan ? (
        <>
          <p className="rd-context-prompt">
            {orphanSaid(orphan, orphanWithdrawn)}
          </p>
          {orphanClosed ? (
            <RequestReceipt className="rd-receipt" request={orphanClosed} />
          ) : null}
          <div className="rd-orphan">
            <button
              onClick={() => {
                void navigator.clipboard
                  ?.writeText(replyText(orphan.draftKey))
                  .then(() => setNews("Reply copied."))
                  .catch(() => setNews("Couldn't copy your reply."));
              }}
              type="button"
            >
              Copy reply
            </button>
            <button
              onClick={() => {
                forgetSavedDraft(orphan.draftKey);
                setOrphan(null);
                focusNext.current = true;
              }}
              type="button"
            >
              Discard
            </button>
          </div>
        </>
      ) : replyTarget.kind === "question" && questionAsked(replyTarget) ? (
        // The question in full, in the Bot's own words, drawn as the chat draws them; the band
        // above names it by its subject.
        <GalleryMarkdown className="card-words rd-context-prompt">
          {questionAsked(replyTarget)}
        </GalleryMarkdown>
      ) : null}
      {answer.error && !conflictOf(answer.error) ? (
        <p className="rd-alert" role="alert">
          {failureSaid(answerLine(answer.error))}
        </p>
      ) : null}
    </div>
  ) : null;

  const writing = Boolean(orphan || state.view === "reply");
  // The list couldn't be read: said where the dock's own problems are said, with Retry (R49).
  const loadProblem = loadFailed ? (
    <div className="rd-alert rd-load" role="alert">
      <p>{loadFailedWords(state.order.length > 0)}</p>
      <div className="rd-choices">
        <button
          aria-busy={open.isFetching || undefined}
          disabled={open.isFetching}
          onClick={() => void open.refetch()}
          type="button"
        >
          {open.isFetching ? "Retrying…" : "Retry"}
        </button>
      </div>
    </div>
  ) : null;
  const dock = (
    <div className="rd-slot">
      <section
        aria-label="Pending requests"
        // The design's dock corners and shadow, drawn by its glass (`::before`), in the finish of
        // the Bot whose request is shown.
        className="request-dock before:rounded-t-dock before:shadow-dock @max-[570px]:before:rounded-t-dock-narrow"
        {...finishOf(selected ?? replyTarget)}
        data-count={state.order.length}
        data-editing={writing || undefined}
        data-folded={(!writing && state.view === "folded") || undefined}
        data-slot="request-dock"
        onBlur={onFocusOut}
        onFocus={onFocusIn}
        onKeyDown={onKeyDown}
        ref={dockRef}
      >
        {loadProblem}
        {earlier ? (
          <div className="rd-receipts">
            <div className="rd-receipts-list">
              <p role="alert" className="rd-earlier">
                Your reply to “<bdi>{subjectLine(earlier)}</bdi>” wasn't sent.{" "}
                {earlier.reason}
              </p>
              <div className="rd-orphan">
                <button
                  type="button"
                  onClick={async () => {
                    if (earlier.visit.aborted) return;
                    try {
                      await navigator.clipboard.writeText(earlier.text);
                      if (!earlier.visit.aborted) setNews("Reply copied.");
                    } catch {
                      if (!earlier.visit.aborted)
                        setNews("Couldn't copy your reply.");
                    }
                  }}
                >
                  Copy reply
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setEarlierReplies((current) =>
                      current.filter((one) => one !== earlier),
                    );
                    focusNext.current = true;
                  }}
                >
                  Discard
                </button>
              </div>
            </div>
          </div>
        ) : null}
        {!writing && receipts.length > 0 ? (
          // What closed somewhere else while it waited here: how it closed, until put away.
          <div className="rd-receipts" data-slot="request-receipts">
            <div className="rd-receipts-list">
              {receipts.map((request) => (
                <RequestReceipt
                  className="rd-receipt"
                  key={request.id}
                  request={request}
                  subject={subjectLine(request)}
                />
              ))}
            </div>
            <button
              aria-label={
                receipts.length === 1 ? "Dismiss receipt" : "Dismiss receipts"
              }
              className="rd-receipts-dismiss"
              onClick={() => {
                setClosedIds([]);
                focusNext.current = true;
              }}
              title="Dismiss"
              type="button"
            >
              <IconX aria-hidden />
            </button>
          </div>
        ) : null}
        <div
          className="rd-contents"
          hidden={!writing && state.view === "folded"}
          id="request-contents"
        >
          {writing ? (
            replyBand
          ) : state.view === "list" ? (
            <fieldset
              aria-label="All requests"
              className="rd-rows"
              id="request-rows"
            >
              {state.order.filter((id) => !later.has(id)).map(row)}
              {state.later.length > 0 && activeCount > 0 ? (
                <div className="rd-later-heading">Later</div>
              ) : null}
              {state.later.map(row)}
            </fieldset>
          ) : selected ? (
            <RequestCard
              canMessageTask={Boolean(options.allWork && selected.job?.taskId)}
              key={`${selected.id}@${selected.version}`}
              inThisConversation={
                (selected.conversationId ?? conversationId) === conversationId
              }
              onReply={() => openReply(selected)}
              onShowInConversation={showInConversation}
              finish={finishOf(selected)}
              replyBegun={draftBegun(selected)}
              request={selected}
              source={sourceOf(selected)}
            />
          ) : null}
        </div>
        {writing || state.order.length === 0 || top === null ? null : (
          <div className="rd-top">{top}</div>
        )}
      </section>
      <span aria-atomic="true" className="sr-only" role="status">
        {news}
      </span>
    </div>
  );
  return {
    on,
    dock,
    reply,
    requests,
    review,
    startReply,
    later: saveForLater,
    messageSent,
  };
}
