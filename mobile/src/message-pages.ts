/**
 * A conversation's messages as the conversation screen reads them, newest first: the newest page, brought up to date
 * whenever the conversation moves (only what was said since is asked for: {@link newestSettled}, {@link withNewer}),
 * and the older pages the person scrolls up to, each read once.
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

/** A reply in one of these stands as it will stay; any other is still being written, and changes. */
const SETTLED = new Set(["completed", "failed"]);

/**
 * What to ask for what is new after (`after`): the newest message held below the oldest one still able to change (a
 * reply queued, running, waiting or stopping), or the newest when none can, as the web app's group reads it
 * (`settledAnchor`). Every reply still being written is asked for again, with everything after it, even when people
 * went on talking under it, as they do in a group or a shared conversation while one Bot works: anchored on the newest
 * settled message, a reply still running under it was never read again. None held, the newest page is read whole.
 */
export function newestSettled(
  held: readonly ConversationMessage[],
): string | undefined {
  // Held newest first: the oldest open one is the last.
  let open = -1;
  held.forEach((message, at) => {
    if (!SETTLED.has(message.status)) open = at;
  });
  if (open === -1) return held[0]?.id;
  return held[open + 1]?.id;
}

/**
 * What a read with `after` answered, put together with what was held:
 *
 * - `newer`: only what was said after `after`, all of it: in front of what was held from `after` on. An answer's copy
 *   of a message held already replaces it, and each message is kept once.
 * - `page`: the answer holds `after` itself, so the server doesn't know `after` and answered the newest page as if it
 *   were absent. That page is the newest page, as before.
 * - `gap`: more was said than one answer holds (it has a next page), or `after` isn't held. Read the newest page whole.
 *
 * A message older than `after` that changed or went is not in any answer: it is seen once the phone has let the
 * conversation go (./query-client.ts keeps it half an hour after it was last shown) and reads its newest page whole.
 */
export function withNewer(
  held: readonly ConversationMessage[],
  after: string,
  answer: {
    messages: readonly ConversationMessage[];
    nextCursor?: string | null;
  },
):
  | { kind: "newer"; messages: readonly ConversationMessage[] }
  | { kind: "page" }
  | { kind: "gap" } {
  if (answer.messages.some((message) => message.id === after))
    return { kind: "page" };
  const from = held.findIndex((message) => message.id === after);
  if (answer.nextCursor || from < 0) return { kind: "gap" };
  // Nothing new, and nothing written above `after`: what was held, as it was.
  if (answer.messages.length === 0 && from === 0)
    return { kind: "newer", messages: held };
  const seen = new Set<string>();
  const out: ConversationMessage[] = [];
  for (const message of [...answer.messages, ...held.slice(from)]) {
    if (seen.has(message.id)) continue;
    seen.add(message.id);
    out.push(message);
  }
  return { kind: "newer", messages: out };
}
