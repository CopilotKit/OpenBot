import { currentOrganizationId } from "@/lib/organizations/current";

/**
 * What happens in a shared conversation as it happens, from the conversation events socket: a Bot's
 * turn changing state (`conversationTurn`), who has it open (`conversationPresence`) and who is
 * typing (`conversationTyping`) — api/asyncapi.yaml.
 *
 * The server sends them only to a socket that reads `shared-conversations`, and never with a
 * `channelId`, so an older app never reads them as conversation activity. They are hints: a turn
 * frame is a cue to read the conversation again and to follow or stop following its run.
 *
 * Whoever shows a shared conversation listens for its own frames (onSharedLive); the socket hands
 * each one over (deliverSharedLive).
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

/** One of the three frames, or null for anything else (conversation activity among it). */
export function parseSharedLive(
  data: unknown,
  organization: string | undefined = currentOrganizationId(),
): SharedLiveFrame | null {
  if (typeof data !== "string") return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || "channelId" in parsed) return null;
  const { conversationId, organizationId } = parsed;
  if (!isText(conversationId) || !isText(organizationId)) return null;
  if (organization !== undefined && organizationId !== organization)
    return null;

  if (isRecord(parsed.turn)) {
    const { messageId, botId, status, runId } = parsed.turn;
    if (!isText(messageId) || !isText(botId) || !isText(status)) return null;
    return {
      kind: "turn",
      conversationId,
      messageId,
      botId,
      status,
      runId: isText(runId) ? runId : null,
    };
  }
  if (Array.isArray(parsed.present)) {
    const present = parsed.present.map(presentOf);
    if (present.some((one) => one === null)) return null;
    return {
      kind: "presence",
      conversationId,
      present: present as SharedPresent[],
    };
  }
  if (parsed.typing !== undefined) {
    const typing = presentOf(parsed.typing);
    if (!typing) return null;
    return { kind: "typing", conversationId, ...typing };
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

/** Hand a frame to whoever listens for its conversation. */
export function deliverSharedLive(frame: SharedLiveFrame): void {
  for (const listener of [...(listeners.get(frame.conversationId) ?? [])]) {
    try {
      listener(frame);
    } catch (error) {
      console.error(error);
    }
  }
}
