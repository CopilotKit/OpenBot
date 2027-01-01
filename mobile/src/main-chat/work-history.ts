/**
 * EVERY MESSAGE'S WORK TAG IN A MAIN CHAT OR SUBTHREAD, BY MESSAGE ID: the phone's copy of the web app's live-work.
 *
 * Two sources, one answer: the server's `work` on each message as the messages are read (what was said with no phone
 * attached, work the Bot reports back in the main chat included), and the AG-UI custom event `openbot.message-work` as
 * a run says it on the conversation's socket, for a built-in Bot and a Bot connected over plain AG-UI the same. Where
 * both name a message, the live event wins: it is newer.
 */
import type { ConversationMessage } from "../api";
import { type WorkTag, workFromEvent, workTagOf } from "./work-tags";

const NONE: ReadonlyMap<string, WorkTag> = new Map();

/** The tags the read messages carry. */
export function readTags(
  messages: readonly ConversationMessage[],
): ReadonlyMap<string, WorkTag> {
  let tags: Map<string, WorkTag> | null = null;
  for (const message of messages) {
    const tag = workTagOf(message);
    if (!tag) continue;
    tags ??= new Map();
    tags.set(message.id, tag);
  }
  return tags ?? NONE;
}

/** The read tags with the live ones over them. The same map when there is nothing live. */
export function mergedTags(
  read: ReadonlyMap<string, WorkTag>,
  live: ReadonlyMap<string, WorkTag>,
): ReadonlyMap<string, WorkTag> {
  if (live.size === 0) return read;
  if (read.size === 0) return live;
  return new Map([...read, ...live]);
}

/**
 * The tags `live` holds with what one socket event adds: the same map for any event that tags nothing, so a run's
 * every other event changes nothing here.
 */
export function heardTag(
  live: ReadonlyMap<string, WorkTag>,
  event: unknown,
): ReadonlyMap<string, WorkTag> {
  if (typeof event !== "object" || event === null) return live;
  const { type, name, value } = event as {
    type?: unknown;
    name?: unknown;
    value?: unknown;
  };
  if (type !== "CUSTOM") return live;
  const tagged = workFromEvent(name, value);
  if (!tagged) return live;
  const next = new Map(live);
  next.set(tagged.messageId, tagged.tag);
  return next;
}
