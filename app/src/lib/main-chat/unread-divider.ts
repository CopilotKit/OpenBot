import type { WorkEntry } from "./shown-work";

/**
 * THE UNREAD DIVIDER IN A BOT'S MAIN CHAT: one line above the first message the person hasn't read.
 *
 * "New since you left" when they come back to the chat with something waiting; "New messages" when
 * something arrives while they are here but reading further up. It stays where it was put, through
 * reading to the end and through more arrivals, until the person sends: what they missed is still
 * marked while they catch up, and gone once they reply (the handoff's main-chat updates).
 *
 * Only what needs reading counts, by the server's rule for unread (`ConversationSummary.unread`): an
 * acknowledgement ("I'll check the PRs") and progress never do, nor anything a person sent. A question
 * whose request is waiting in the dock doesn't either: the dock already shows it.
 */

export type DividerLabel = "since-you-left" | "new-messages";

export type Divider = {
  /** The message the line sits above. */
  at: string;
  label: DividerLabel;
};

/** The words on the line. */
export const DIVIDER_WORDS: Record<DividerLabel, string> = {
  "since-you-left": "New since you left",
  "new-messages": "New messages",
};

/**
 * Whether a message is something the person needs to read: a Bot's, and not an acknowledgement or
 * progress. `inDock(requestId)` says whether a question's request shows in the dock.
 */
export function countsAsUnread(
  entry: WorkEntry,
  inDock: (requestId: string) => boolean = () => false,
): boolean {
  if (entry.from !== "bot") return false;
  const kind = entry.tag?.kind;
  if (kind === "ack" || kind === "progress") return false;
  if (
    kind === "question" &&
    entry.tag?.requestId &&
    inDock(entry.tag.requestId)
  )
    return false;
  return true;
}

export type DividerEvent =
  /** The chat opened. `readThrough` is the last message the person had read, from the server. */
  | {
      type: "opened";
      entries: readonly WorkEntry[];
      readThrough: string | null;
      inDock?: (requestId: string) => boolean;
    }
  /** Messages arrived while the chat is open. `atEnd`: the person was at the end and saw them. */
  | {
      type: "arrived";
      entries: readonly WorkEntry[];
      arrived: readonly string[];
      atEnd: boolean;
      inDock?: (requestId: string) => boolean;
    }
  /** The person sent something. */
  | { type: "sent" };

/** The first message after `from` (exclusive; from the start when null) that counts as unread. */
function firstCounting(
  entries: readonly WorkEntry[],
  from: number,
  inDock?: (requestId: string) => boolean,
): string | null {
  for (let index = from; index < entries.length; index += 1) {
    const entry = entries[index];
    if (entry && countsAsUnread(entry, inDock)) return entry.id;
  }
  return null;
}

/** Where the divider is after `event`, given where it was. */
export function nextDivider(
  divider: Divider | null,
  event: DividerEvent,
): Divider | null {
  switch (event.type) {
    case "sent":
      return null;
    case "opened": {
      if (event.readThrough === null) return null;
      const read = event.entries.findIndex(
        (entry) => entry.id === event.readThrough,
      );
      // A read position not among the messages says nothing about where the new ones start.
      if (read === -1) return null;
      const at = firstCounting(event.entries, read + 1, event.inDock);
      return at ? { at, label: "since-you-left" } : null;
    }
    case "arrived": {
      // Held where it is until the person sends.
      if (divider !== null) return divider;
      if (event.atEnd) return null;
      const arrived = new Set(event.arrived);
      const first = event.entries.find(
        (entry) => arrived.has(entry.id) && countsAsUnread(entry, event.inDock),
      );
      return first ? { at: first.id, label: "new-messages" } : null;
    }
  }
}

/**
 * Which shown message the divider is drawn above. Its own message may be hidden by `shownWork` (a
 * progress line a newer one replaced): the line then sits above the next message that is shown.
 * Null when nothing after it is shown.
 */
export function dividerRow(
  divider: Divider | null,
  order: readonly string[],
  isShown: (id: string) => boolean,
): string | null {
  if (divider === null) return null;
  const at = order.indexOf(divider.at);
  if (at === -1) return null;
  for (let index = at; index < order.length; index += 1) {
    const id = order[index];
    if (id !== undefined && isShown(id)) return id;
  }
  return null;
}
