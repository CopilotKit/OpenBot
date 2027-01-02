/**
 * Written by scripts/generate-mobile-shared.ts from shared/conversation-title.ts, word for word. Do not edit: change shared/
 * and run `bun run mobile:shared`.
 */
/**
 * What a conversation is called before it has a name: the person's first words, or its last message
 * where nobody spoke first (a routine's own conversation, say). Undefined for one nobody has used.
 *
 * Not the last message alone, which by the time anybody looks is usually the Bot's reply: a new
 * conversation used to be called by its answer, Markdown and all, until naming finished, and for
 * good when naming gave up. The server writes both lines as plain text.
 *
 * Here rather than in the app so the server's tests read a roster row the way the sidebar does.
 */
export function untitledLine(channel: {
  opening?: string | null;
  lastMessage?: string | null;
}): string | undefined {
  return channel.opening?.trim() || channel.lastMessage?.trim() || undefined;
}

/** What the new design calls a subthread nobody has named or used yet. */
export const UNTITLED_SUBTHREAD = "New subthread";

/**
 * What the new design calls a conversation wherever it lists one: its sidebar (Home's list, a Bot's,
 * For review), its search and a Bot's Activity. ONE TITLE FOR EVERY LIST. A main chat is "Chat with
 * {its Bot}", as the sidebar draws its row, never a summary it once had. Any other is its name
 * (`summary`: the server fills it with the name given, the naming sweep's, else its task's or
 * finding's title), else the person's own first words while it is being named (`opening`, or
 * `started`: the words this page started it with before the server has them), else
 * {@link UNTITLED_SUBTHREAD}. Never a message: a row the Bot waited in was titled with its question.
 *
 * FOUND ON STAGING (1.5): search listed a main chat under an old summary and called a subthread the
 * sidebar named "New subthread" "New conversation", and a Bot's Activity left every subthread out.
 * The server matches and puts first by the same rule (its `sidebarTitle`, on its one name
 * `conversationCalled`), and its tests read a row through this.
 */
export function shownTitle(
  channel: {
    main?: boolean | null;
    summary?: string | null;
    opening?: string | null;
  },
  botName: string,
  started?: string | null,
): string {
  if (channel.main === true) return `Chat with ${botName}`;
  return (
    channel.summary?.trim() ||
    channel.opening?.trim() ||
    started?.trim() ||
    UNTITLED_SUBTHREAD
  );
}
