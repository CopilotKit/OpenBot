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
 * What the new design's sidebar calls a conversation, and so what its search matches and shows: ONE
 * TITLE FOR THE SIDEBAR AND SEARCH. A main chat is "Chat with {its Bot}", never a summary it once
 * had; any other is what it is called (`summary`), else its {@link untitledLine}, else
 * {@link UNTITLED_SUBTHREAD}.
 *
 * FOUND ON STAGING (1.5): search listed a main chat under an old summary and called a subthread the
 * sidebar named "New subthread" "New conversation". The server matches a search by the same rule
 * (its `sidebarTitle`), and its tests read a row through this.
 *
 * `untitled` is where the words before a name come from: the app passes its own, which also knows
 * the words this page started a conversation with before the server has them.
 */
export function shownTitle(
  channel: {
    main?: boolean | null;
    summary?: string | null;
    opening?: string | null;
    lastMessage?: string | null;
  },
  botName: string,
  untitled: (line: typeof channel) => string | undefined = untitledLine,
): string {
  if (channel.main === true) return `Chat with ${botName}`;
  return (
    channel.summary?.trim() || untitled(channel)?.trim() || UNTITLED_SUBTHREAD
  );
}
