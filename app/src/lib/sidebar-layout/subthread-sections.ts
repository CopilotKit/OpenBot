import type { PlacePinnedConversationRequest } from "@/lib/api/generated/model";

/**
 * A BOT'S LIST OF SUBTHREADS: Pinned, For review, Subthreads. Pure rules, no React, no server call.
 *
 * Each row appears once. Archived rows are left out. Pinned wins over For review: a pinned row stays
 * in Pinned and keeps its badge, and its request stays answerable in Inbox. Pinned rows keep the
 * person's own order (`pinRank`, one order across all their Bots), so future activity never moves a
 * pin. For review goes by what is asked (an approval first), then newest. Subthreads go newest first.
 */

/** What a row is waiting on, most pressing first. */
export const ATTENTION_ORDER = [
  "approval",
  "input",
  "error",
  "offline",
  "paused",
] as const;

export type Attention = (typeof ATTENTION_ORDER)[number];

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
  /** A shared conversation: people drive it, whatever its driver says. */
  shared?: boolean;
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

/**
 * Whether a row is one the filter's driver takes. A shared conversation is the people's in it, so it
 * is under "You're driving", as the design's group subthread is.
 */
export function matchesDriver(
  filter: DriverFilter,
  row: SubthreadRow,
): boolean {
  if (filter === "all") return true;
  const bot = row.driver === "bot" && row.shared !== true;
  return filter === "bot" ? bot : !bot;
}

/**
 * Whether the filter shows a row: its driver's, or one waiting on the person whoever drives it. "A
 * filter controls discovery. It ... cannot suppress a Bot's explicit requests", so work a Bot drives
 * that asks the person is in For review under You're driving too. Dismissed or put off for Later, it
 * waits no longer, and the driver decides again. The server's list keeps the same rows
 * (listConversations `driver` on the list of subthreads).
 *
 * FOUND ON STAGING (1.5, 258): a task a Bot handed out asked the person a question; Inbox counted it,
 * and the list showed it nowhere, For review included, because You're driving left out every row the
 * Bot drives.
 */
export function shownByFilter(
  filter: DriverFilter,
  row: SubthreadRow,
): boolean {
  return matchesDriver(filter, row) || inReview(row);
}

/**
 * Split rows into the three sections. `rows` are what the server listed for the filter already; the
 * filter is applied again so a row whose driver just changed leaves at once.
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
 * The request that moves a pin to place `to` among the pins shown: right after the shown pin it
 * follows, or right before the first. Pins of other Bots keep their places. Null when it stays.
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

/**
 * What a list with nothing under its filter says, the same on a phone and a computer:
 *
 * - `none`: the list shows something (in any section), so no empty state.
 * - `empty`: nothing in the list at all, whoever drives it: the scope's empty list (`words`).
 * - `filtered`: the filter left nothing out of subthreads that are there: the design's words for the
 *   filter, and where the others are counted, a way to them (`show`: "Show 5 driven by Bots").
 *
 * `shown` is every row the list draws under the filter, Pinned and For review included: as the
 * design's list (chatGroups.render) says nothing while any row matches.
 */
export type ListEmptyState =
  | { kind: "none" }
  | { kind: "empty"; words: string }
  | {
      kind: "filtered";
      words: string;
      show: { filter: DriverFilter; count: number; label: string } | null;
    };

export function listEmptyState({
  shown,
  filter,
  counts,
  home,
}: {
  shown: number;
  filter: DriverFilter;
  /** The filter's counts, where known for certain, else null. */
  counts: Record<DriverFilter, number | null> | null;
  /** Home's list of every Bot's subthreads, else one Bot's. */
  home: boolean;
}): ListEmptyState {
  if (shown > 0) return { kind: "none" };
  if (counts?.all === 0)
    return {
      kind: "empty",
      words: home ? DRIVER_FILTER_EMPTY.all : DRIVER_FILTER_EMPTY.you,
    };
  const other: DriverFilter | null =
    filter === "you" ? "bot" : filter === "bot" ? "you" : null;
  const count = other ? (counts?.[other] ?? null) : null;
  return {
    kind: "filtered",
    words: DRIVER_FILTER_EMPTY[filter],
    show:
      other && count
        ? {
            filter: other,
            count,
            label:
              other === "bot"
                ? `Show ${count} driven by Bots`
                : `Show ${count} you're driving`,
          }
        : null,
  };
}

/** What a keyboard move of a pin announces. */
export function pinPositionMessage(
  title: string,
  index: number,
  count: number,
): string {
  return `${title}, pinned position ${index + 1} of ${count}`;
}
