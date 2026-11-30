/**
 * A conversation's messages as the conversation screen reads them, newest first: the newest page, read again whenever
 * the conversation moves, and the older pages the person scrolls up to, each read once.
 *
 * The older pages carry on from where the newest page ended when the first of them was read. New messages push the
 * oldest ones out of the newest page after that, so those are kept where the two pages meet (the seam), and nothing
 * between them goes missing. The server pages by place in the conversation, so an older page read once stays right.
 *
 * It imports nothing from the phone, so it can be tested without one.
 */
import type { ConversationMessage } from "./api/generated/model";

/** Where the older pages meet the newest one. `key` says whose conversation and Bot it is for. */
export type Seam = {
  key: string;
  /** The newest page as it was last read. */
  newest: readonly ConversationMessage[];
  /** What newer messages pushed out of the newest page since the older pages began, newest first. */
  carried: readonly ConversationMessage[];
};

/** The messages an earlier newest page held that a later one doesn't, newest first. */
export function pushedOut(
  before: readonly ConversationMessage[],
  now: readonly ConversationMessage[],
): ConversationMessage[] {
  if (before === now) return [];
  const held = new Set(now.map((message) => message.id));
  return before.filter((message) => !held.has(message.id));
}

/** The seam once the newest page is read again: what it no longer holds is carried, in front of what already was. */
export function moved(
  seam: Seam,
  newest: readonly ConversationMessage[],
): Seam {
  if (seam.newest === newest) return seam;
  const left = pushedOut(seam.newest, newest);
  return {
    key: seam.key,
    newest,
    carried: left.length ? [...left, ...seam.carried] : seam.carried,
  };
}

/**
 * The conversation as read, newest first, each message once: the newest page, then what was pushed out of it, then
 * the older pages in the order they were read. A message in more than one is drawn where it comes first. With no older
 * pages, it is the newest page itself.
 */
export function joined(
  newest: readonly ConversationMessage[],
  carried: readonly ConversationMessage[],
  older: readonly { messages: readonly ConversationMessage[] }[],
): readonly ConversationMessage[] {
  if (carried.length === 0 && older.length === 0) return newest;
  const seen = new Set<string>();
  const out: ConversationMessage[] = [];
  const add = (messages: readonly ConversationMessage[]) => {
    for (const message of messages) {
      if (seen.has(message.id)) continue;
      seen.add(message.id);
      out.push(message);
    }
  };
  add(newest);
  add(carried);
  for (const page of older) add(page.messages);
  return out;
}
