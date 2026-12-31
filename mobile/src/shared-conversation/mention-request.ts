/**
 * A Bot or a person picked on the People sheet to mention: the sheet closes, and the conversation starts a message to
 * them ("@Name "), as the design's "Mention in conversation" does. Held per conversation until it is taken once.
 */
export type MentionPick = { kind: "bot" | "person"; id: string; name: string };

const asked = new Map<string, MentionPick>();

export function askToMention(conversationId: string, pick: MentionPick): void {
  asked.set(conversationId, pick);
}

/** The pick waiting for this conversation, once; null when there is none. */
export function takeMention(conversationId: string): MentionPick | null {
  const pick = asked.get(conversationId) ?? null;
  asked.delete(conversationId);
  return pick;
}
