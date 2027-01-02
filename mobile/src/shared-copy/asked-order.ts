/**
 * Written by scripts/generate-mobile-shared.ts from shared/asked-order.ts, word for word. Do not edit: change shared/
 * and run `bun run mobile:shared`.
 */
/**
 * THE ONE ORDER OF WHAT A PERSON'S BOTS ASK THEM, for every surface that lists it: the web app's dock and its
 * pager, Needs you and the Inbox, and OpenBot Mobile's dock and Inbox (the phone reads the copy
 * scripts/generate-mobile-shared.ts writes of this file). No surface orders requests any other way of its own:
 * app/tests/asked-order-one-rule.test.ts fails one that does.
 *
 * WHY. A Bot that asks two things in one step makes two calls in one step. The server raises a step's requests
 * at one moment (the step's) and lists them in the order the Bot made the calls. A surface that ordered them
 * itself, by time alone or by id, put the second first as often as not: the dock opened on question 2 reading
 * "1 / 2", and Needs you listed the pair reversed (staging, 2 Jan 2027).
 *
 * THE KEY, in this order:
 * 1. When it was asked (`at`, milliseconds), newest first: a step's requests share their step's moment.
 * 2. Its place in the order the server gave (`place`: its index in the list read, or the list's own rank),
 *    which among a step's requests is the order the Bot asked them.
 * 3. Its id, byte by byte, so two that say the same of both always sort the same way.
 */

/** What a request is ordered by. */
export type Asked = {
  id: string;
  /** When it was asked, in milliseconds: the server gives a step's requests their step's one moment. */
  at: number;
  /** Where the server put it: its index in the list read, or the list's rank. */
  place: number;
};

const byBytes = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Newest asked first; among those asked at one moment, in the server's order, the order the Bot asked them. */
export function askedOrder(a: Asked, b: Asked): number {
  return b.at - a.at || a.place - b.place || byBytes(a.id, b.id);
}

/**
 * A list the server already ranks (the Tasks list: Needs you, the Inbox), in that rank: its `rank` where it gave
 * one, else where it was in the list read, then its id. Never re-sorted by time on the device: the server's rank
 * already puts a step's requests in the order the Bot asked them, and what can't wait first.
 */
export function rankedOrder(
  a: { id: string; rank?: number | null; index: number },
  b: { id: string; rank?: number | null; index: number },
): number {
  const placeOf = (one: { rank?: number | null; index: number }) =>
    typeof one.rank === "number" && Number.isFinite(one.rank)
      ? one.rank
      : one.index + 1;
  return placeOf(a) - placeOf(b) || a.index - b.index || byBytes(a.id, b.id);
}
