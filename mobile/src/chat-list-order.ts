import type { ConversationSummary } from "./api/generated/model";

/** The server's roster order, applied again after the phone joins pages read at different times. */
export function orderedChats<
  T extends Pick<ConversationSummary, "pinned" | "lastMessageAt" | "createdAt">,
>(chats: readonly T[]): T[] {
  return [...chats].sort(
    (a, b) =>
      Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) ||
      Date.parse(b.lastMessageAt ?? b.createdAt) -
        Date.parse(a.lastMessageAt ?? a.createdAt),
  );
}
