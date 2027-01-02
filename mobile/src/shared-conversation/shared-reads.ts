/**
 * How often a shared conversation is read and heard on the phone, and when a Bot's turn is still owed an answer: the
 * web app's own timings and rule (app/src/lib/groups.ts `streamingReply`, app/src/components/channels/
 * use-shared-turn-streams.ts and use-typing.ts), kept apart from the screen's hooks (./use-shared.ts) so a test holds
 * them to the web app's without a phone (tests/shared-conversation-parity.test.ts). It imports types only.
 */
import type { ConversationMessage } from "../api/generated/model";

/** How many lines a read brings, as the web app's group reads them. */
export const SHARED_PAGE = 100;
/** How long after a Bot's turn began it is still read while it streams: the server ends a turn at five minutes. */
export const SHARED_STREAM_MS = 10 * 60_000;
/** At most this many running turns are followed live; the rest grow by the reads. */
export const MAX_LIVE_TURNS = 4;
/** How often the phone says it still has the conversation open. The server lets it go after 60 seconds. */
export const PRESENCE_MS = 20_000;
/** At most one "typing" from this box this often. */
export const TYPING_EVERY_MS = 3_000;
/** How long a name stays after its last frame. */
export const TYPING_SHOWN_MS = 6_000;

/**
 * Whether a turn is owed an answer now, so the lines are read again every second and a half: a Bot's turn queued, or
 * running and not followed live, begun within {@link SHARED_STREAM_MS}. A Bot answers in a shared conversation only
 * when named, and its line is queued with the message, so a person's last line owes nothing.
 */
export function streamingReply(
  lines: readonly ConversationMessage[] | undefined,
  streamed: ReadonlySet<string>,
  now = Date.now(),
): boolean {
  return (lines ?? []).some(
    (line) =>
      ((line.status === "running" && !streamed.has(line.id)) ||
        line.status === "queued") &&
      now - Date.parse(line.createdAt ?? "") < SHARED_STREAM_MS,
  );
}
