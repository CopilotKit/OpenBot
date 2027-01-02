/**
 * A SHORT DROP NO LONGER RELOADS EVERY LIST. The conversation events socket puts a `cursor` on each
 * message it could miss, and this keeps the last one read. When the socket opens again it names that
 * cursor (`resumeFrom`), and OpenBot sends again what was said while it was down, then
 * `conversationCursor`: with `resumed: true` nothing needs reading afresh; with `resumed: false`, or
 * from an OpenBot that sends no answer at all, everything on screen is read afresh as before
 * (api/asyncapi.yaml, `conversationEvents`).
 *
 * As the leaders do it (read 1 Jan 2027): Socket.IO's connection state recovery sends the last offset
 * on reconnecting and says `socket.recovered`, and an app that wasn't recovered syncs itself
 * (socket.io/docs/v4/connection-state-recovery); Ably resumes within about two minutes and otherwise
 * attaches with `resumed: false`, for the app to catch up (ably.com/docs/connect/states); server-sent
 * events keep the last event's id and send it back on reconnecting (WHATWG HTML, "Server-sent
 * events").
 *
 * A message can come twice: sent again on resuming and live as the socket opened. The cursor says
 * which, so it is acted on once.
 */
import { RESUME_FROM_QUERY } from "@openbot/shared/client-capabilities";

/** The answer to opening the socket, or where it stands now on a quiet one. */
export type ConversationCursor = { cursor: string; resumed?: boolean };

/** How many cursors are remembered, to know a message already acted on. */
const REMEMBERED = 1_000;

/** `conversationCursor`, or null for anything else. */
export function parseConversationCursor(
  data: unknown,
): ConversationCursor | null {
  if (typeof data !== "string" || !data.includes('"conversationCursor"'))
    return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const frame = parsed as Record<string, unknown>;
  if (frame.type !== "conversationCursor" || typeof frame.cursor !== "string")
    return null;
  return {
    cursor: frame.cursor,
    ...(typeof frame.resumed === "boolean" ? { resumed: frame.resumed } : {}),
  };
}

/** The cursor a message carries, or undefined: read without parsing a message that has none. */
function cursorOf(data: unknown): string | undefined {
  if (typeof data !== "string" || !data.includes('"cursor"')) return undefined;
  try {
    const parsed: unknown = JSON.parse(data);
    if (typeof parsed !== "object" || parsed === null) return undefined;
    const cursor = (parsed as { cursor?: unknown }).cursor;
    return typeof cursor === "string" && cursor !== "" ? cursor : undefined;
  } catch {
    return undefined;
  }
}

export type ResumeCursor = {
  /** The query the socket opens with: `resumeFrom` once a cursor was read, nothing before. */
  query(): Record<string, string>;
  /**
   * One message as it arrives: `"again"` for one already acted on, to drop; `"answer"` for
   * `conversationCursor`, with what it says; `"new"` for anything else, its cursor kept.
   */
  take(
    data: unknown,
  ):
    | { kind: "again" }
    | { kind: "answer"; answer: ConversationCursor }
    | { kind: "new" };
};

/** What one tab keeps of where its socket stands, across its reconnects. */
export function createResumeCursor(): ResumeCursor {
  let kept: string | undefined;
  /** The cursors acted on, oldest first, at most {@link REMEMBERED}. */
  const seen = new Set<string>();

  return {
    query() {
      const query: Record<string, string> = {};
      if (kept !== undefined) query[RESUME_FROM_QUERY] = kept;
      return query;
    },

    take(data) {
      const answer = parseConversationCursor(data);
      if (answer) {
        kept = answer.cursor;
        return { kind: "answer", answer };
      }
      const cursor = cursorOf(data);
      if (cursor === undefined) return { kind: "new" };
      if (seen.has(cursor)) return { kind: "again" };
      seen.add(cursor);
      if (seen.size > REMEMBERED) {
        const oldest = seen.values().next().value;
        if (oldest !== undefined) seen.delete(oldest);
      }
      kept = cursor;
      return { kind: "new" };
    },
  };
}
