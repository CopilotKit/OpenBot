/**
 * What happens in a shared conversation as it happens, from the conversation events socket (../conversation-events.ts):
 * a Bot's turn changing state (`conversationTurn`), who has it open (`conversationPresence`) and who is typing
 * (`conversationTyping`), as api/asyncapi.yaml says them and the web app reads them (app/src/lib/live/shared-live.ts).
 *
 * The server sends them only to a socket that reads `shared-conversations`, and never with a `channelId`, so a release
 * from before them never reads one as a conversation's activity. They are hints: a turn frame is a cue to read the
 * conversation again and to follow or stop following its run.
 *
 * Whoever shows a shared conversation listens for its own frames (`onSharedLive`); the socket hands each one over
 * (`deliverSharedLive`, from ../live-updates.ts). Nothing here imports the phone, so it is tested without one.
 */

export type SharedPresent = { personId: string; name: string };

export type SharedLiveFrame =
  | {
      kind: "turn";
      conversationId: string;
      messageId: string;
      botId: string;
      status: string;
      runId: string | null;
    }
  | { kind: "presence"; conversationId: string; present: SharedPresent[] }
  | { kind: "typing"; conversationId: string; personId: string; name: string };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string =>
  typeof value === "string" && value !== "";
const presentOf = (value: unknown): SharedPresent | null =>
  isRecord(value) && isText(value.personId) && typeof value.name === "string"
    ? { personId: value.personId, name: value.name }
    : null;

/**
 * One of the three frames, read from a socket message already parsed, with the organization it is in; null for
 * anything else (a conversation's activity among it, which carries a `channelId`).
 */
export function readSharedFrame(
  message: Record<string, unknown>,
): { frame: SharedLiveFrame; organizationId: string } | null {
  if ("channelId" in message) return null;
  const { conversationId, organizationId } = message;
  if (!isText(conversationId) || !isText(organizationId)) return null;
  const said = (frame: SharedLiveFrame) => ({ frame, organizationId });
  if (isRecord(message.turn)) {
    const { messageId, botId, status, runId } = message.turn;
    if (!isText(messageId) || !isText(botId) || !isText(status)) return null;
    return said({
      kind: "turn",
      conversationId,
      messageId,
      botId,
      status,
      runId: isText(runId) ? runId : null,
    });
  }
  if (Array.isArray(message.present)) {
    const present = message.present.map(presentOf);
    if (present.some((one) => one === null)) return null;
    return said({
      kind: "presence",
      conversationId,
      present: present as SharedPresent[],
    });
  }
  if (message.typing !== undefined) {
    const typing = presentOf(message.typing);
    if (!typing) return null;
    return said({ kind: "typing", conversationId, ...typing });
  }
  return null;
}

type Listener = (frame: SharedLiveFrame) => void;
const listeners = new Map<string, Set<Listener>>();

/** Hear one conversation's frames. Returns how to stop. */
export function onSharedLive(
  conversationId: string,
  listener: Listener,
): () => void {
  const set = listeners.get(conversationId) ?? new Set<Listener>();
  set.add(listener);
  listeners.set(conversationId, set);
  return () => {
    set.delete(listener);
    if (set.size === 0) listeners.delete(conversationId);
  };
}

/** Hand a frame to whoever listens for its conversation. One listener that throws doesn't keep it from the others. */
export function deliverSharedLive(frame: SharedLiveFrame): void {
  for (const listener of [...(listeners.get(frame.conversationId) ?? [])]) {
    try {
      listener(frame);
    } catch (error) {
      console.error(error);
    }
  }
}
