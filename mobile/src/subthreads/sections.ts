/**
 * THE SUBTHREADS TAB'S LIST: Pinned, For review, Subthreads. Pure rules, no React, no server call.
 *
 * The same rules as the web app's list (app/src/lib/sidebar-layout/subthread-sections.ts), so a subthread sits in the
 * same section, in the same place, on every device; tests/subthread-sections.test.ts holds the two to the same answers.
 *
 * Each row appears once. Archived rows are left out. Pinned wins over For review: a pinned row stays in Pinned and
 * keeps its badge, and its request stays answerable in Inbox. Pinned rows keep the person's own order (`pinRank`, one
 * order across all their Bots), so future activity never moves a pin. For review goes by what is asked (an approval
 * first), then newest. Subthreads go newest first.
 */
import type {
  BotRequest,
  ConversationSummary,
  PlacePinnedConversationRequest,
} from "../api/generated/model";
import {
  conversationState,
  waitsOnPerson,
} from "../shared-copy/conversation-state";
import { shownTitle } from "../shared-copy/conversation-title";

/** What a row is waiting on, most pressing first. */
export const ATTENTION_ORDER = [
  "approval",
  "input",
  "error",
  "offline",
  "paused",
] as const;

export type Attention = (typeof ATTENTION_ORDER)[number];

/** What a row waiting on the person says beside its Bot's name, at Home. */
export const ATTENTION_LABEL: Record<Attention, string> = {
  approval: "Needs approval",
  input: "Needs a reply",
  error: "Error",
  offline: "Offline",
  paused: "Paused",
};

/** The driver filter: subthreads the person drives (the default), Bots drive, or every one. */
export type DriverFilter = "you" | "bot" | "all";

export const DRIVER_FILTERS: readonly DriverFilter[] = ["you", "bot", "all"];

export const DRIVER_FILTER_LABEL: Record<DriverFilter, string> = {
  you: "You're driving",
  bot: "Bots are driving",
  all: "All subthreads",
};

/** What a list says when the filter leaves nothing. */
export const DRIVER_FILTER_EMPTY: Record<DriverFilter, string> = {
  you: "Subthreads you start or take over appear here.",
  bot: "No Bot is driving a subthread here.",
  all: "No subthreads yet.",
};

/** The server's `driver` value a filter asks for, or none for every subthread. */
export function driverParam(
  filter: DriverFilter,
): "person" | "bot" | undefined {
  return filter === "you" ? "person" : filter === "bot" ? "bot" : undefined;
}

/** What the list needs of a subthread. */
export type SubthreadRow = {
  id: string;
  /** Milliseconds since the epoch of its latest activity. */
  updatedAt: number;
  pinned: boolean;
  /** Its place among the person's pins, compared as bytes; null for a pin given no place yet. */
  pinRank?: string | null;
  archived: boolean;
  /** Who drives it, as the server says: "person" or "bot" (others may come). Absent reads as person. */
  driver?: string;
  /** What it waits on, if anything. */
  attention?: Attention;
  /** The person dismissed this request from review. */
  dismissed?: boolean;
  /** The person put this request off for later. */
  later?: boolean;
};

export type SubthreadSections<T extends SubthreadRow> = {
  pinned: T[];
  review: T[];
  rest: T[];
};

/** Whether a row belongs in For review. */
export function inReview(row: SubthreadRow): boolean {
  return row.attention !== undefined && !row.dismissed && !row.later;
}

const byteOrder = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Pins in the person's order: by place, then pins with no place yet, newest first. */
export function sortPins<T extends SubthreadRow>(rows: readonly T[]): T[] {
  return [...rows].sort((a, b) => {
    const ra = a.pinRank ?? null;
    const rb = b.pinRank ?? null;
    if (ra !== null && rb !== null) return byteOrder(ra, rb);
    if (ra !== null) return -1;
    if (rb !== null) return 1;
    return b.updatedAt - a.updatedAt;
  });
}

/** Whether a row is one the filter's driver takes. */
export function matchesDriver(
  filter: DriverFilter,
  row: SubthreadRow,
): boolean {
  if (filter === "all") return true;
  const bot = row.driver === "bot";
  return filter === "bot" ? bot : !bot;
}

/**
 * Whether the filter shows a row: its driver's, or one waiting on the person whoever drives it. A filter never hides
 * what a Bot asks the person, so work a Bot drives that asks is in For review under You're driving too; dismissed or
 * put off for Later, the driver decides again. The server's list keeps the same rows. SEEN IN REAL USE: a
 * task a Bot handed out asked a question, and You're driving showed it nowhere.
 */
export function shownByFilter(
  filter: DriverFilter,
  row: SubthreadRow,
): boolean {
  return matchesDriver(filter, row) || inReview(row);
}

/**
 * Split rows into the three sections. `rows` are what the server listed for the filter already; the filter is applied
 * again so a row whose driver just changed leaves at once.
 */
export function subthreadSections<T extends SubthreadRow>(
  rows: readonly T[],
  filter: DriverFilter,
): SubthreadSections<T> {
  const shown = rows.filter(
    (row) => !row.archived && shownByFilter(filter, row),
  );
  const pinned = sortPins(shown.filter((row) => row.pinned));
  const review = shown
    .filter((row) => !row.pinned && inReview(row))
    .sort(
      (a, b) =>
        ATTENTION_ORDER.indexOf(a.attention as Attention) -
          ATTENTION_ORDER.indexOf(b.attention as Attention) ||
        b.updatedAt - a.updatedAt,
    );
  const rest = shown
    .filter((row) => !row.pinned && !inReview(row))
    .sort((a, b) => b.updatedAt - a.updatedAt);
  return { pinned, review, rest };
}

/** The shown pins with one moved to a new place: what the list draws while the server answers. */
export function reorderShown(
  shown: readonly string[],
  id: string,
  to: number,
): string[] {
  const from = shown.indexOf(id);
  if (from < 0 || to < 0 || to >= shown.length) return [...shown];
  const next = shown.filter((pin) => pin !== id);
  next.splice(to, 0, id);
  return next;
}

/**
 * The request that moves a pin to place `to` among the pins shown: right after the shown pin it follows, or right
 * before the first. Pins of other Bots keep their places. Null when it stays.
 */
export function pinMoveRequest(
  shown: readonly string[],
  id: string,
  to: number,
): PlacePinnedConversationRequest | null {
  const from = shown.indexOf(id);
  if (from < 0 || to < 0 || to >= shown.length || from === to) return null;
  const rest = shown.filter((pin) => pin !== id);
  return to === 0
    ? { before: rest[0] ?? null }
    : { after: rest[to - 1] as string };
}

/** What a move of a pin announces. */
export function pinPositionMessage(
  title: string,
  index: number,
  count: number,
): string {
  return `${title}, pinned position ${index + 1} of ${count}`;
}

/* ---- The phone's own: from what the server sends to the rules' rows. ---- */

/** What an open request's kind puts a row in For review for. A kind this app doesn't know still waits: a reply. */
export function attentionOfRequest(kind: string): Attention {
  return kind === "approval"
    ? "approval"
    : kind === "run_limit"
      ? "paused"
      : "input";
}

/** What waits in each conversation, from the person's open requests: the most pressing, and whether all are put off. */
export function requestAttention(
  requests: readonly Pick<BotRequest, "kind" | "conversationId" | "later">[],
): Map<string, { attention: Attention; later: boolean }> {
  const byConversation = new Map<
    string,
    { attention: Attention; later: boolean }
  >();
  for (const request of requests) {
    if (!request.conversationId) continue;
    const attention = attentionOfRequest(request.kind);
    const later = request.later != null;
    const held = byConversation.get(request.conversationId);
    if (!held) {
      byConversation.set(request.conversationId, { attention, later });
      continue;
    }
    // A request not put off keeps the row in review; the most pressing one names it.
    const pressing =
      ATTENTION_ORDER.indexOf(attention) <
      ATTENTION_ORDER.indexOf(held.attention);
    byConversation.set(request.conversationId, {
      attention: pressing ? attention : held.attention,
      later: held.later && later,
    });
  }
  return byConversation;
}

/** A subthread as the list draws it: the rules' row, with the conversation it came from. */
export type ListRow = SubthreadRow & {
  conversation: ConversationSummary;
  /** What the row says: the conversation's name, its people's, or "New subthread" for one nobody has named. */
  title: string;
  /** The Bot it belongs to (its first), for its finish and, at Home, its name. */
  botId: string | undefined;
};

/**
 * A conversation as a row of the list, with what waits in it, where the server says: the person's
 * requests, else the row's own state (listConversations `state`: approval, or a question or a paused
 * run), read with the list, so a subthread a Bot asked in is in For review whatever the requests read
 * (FOUND ON STAGING, 1.5: such a subthread listed as an ordinary row on the web).
 */
export function listRow(
  conversation: ConversationSummary,
  waits?: { attention: Attention; later: boolean },
): ListRow {
  const at = Date.parse(conversation.lastMessageAt ?? conversation.createdAt);
  const state = conversationState(conversation.state);
  const said =
    waits ??
    (waitsOnPerson(state)
      ? {
          attention: (state === "approval" ? "approval" : "input") as Attention,
          later: false,
        }
      : undefined);
  return {
    id: conversation.id,
    updatedAt: Number.isNaN(at) ? 0 : at,
    pinned: conversation.pinned,
    pinRank: conversation.pinRank ?? null,
    archived: Boolean(conversation.archivedAt),
    driver: conversation.driver,
    ...(said ? { attention: said.attention, later: said.later } : {}),
    conversation,
    /*
     * The web app's row title, by the one rule both read (shared/conversation-title.ts `shownTitle`):
     * its name (the server fills `summary` with the name given, the sweep's, else its task's or
     * finding's title), else the person's first words, else, for a shared conversation, who else is
     * in it, else "New subthread". Never its last message: a row the Bot waited in was titled with
     * its question.
     */
    title: shownTitle({ ...conversation, main: false }, ""),
    botId: conversation.botIds[0],
  };
}

/** Every subthread the person's list holds: a Bot's main chat never is one. */
export function subthreadsOf(
  conversations: readonly ConversationSummary[],
): ConversationSummary[] {
  return conversations.filter((conversation) => conversation.main !== true);
}
